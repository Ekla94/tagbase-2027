import { Role } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { passwordFingerprint } from "@/lib/auth";
import { verifySameOrigin } from "@/lib/csrf";
import { escapeCsvCell } from "@/lib/csv";
import { canPerformOrganizerWriteAction, canScanCheckIn, formatNameForViewer } from "@/lib/permissions";
import { extractClientIpFromHeaders } from "@/lib/rate-limit";
import {
  isSafeResourceId,
  maskName,
  parseJsonBody,
  sanitizeCallbackUrl,
  signupPasswordSchema,
} from "@/lib/validation";
import { z } from "zod";

describe("Security hardening", () => {
  it("extracts client IP safely and resists spoofed X-Forwarded-For prefixes", () => {
    // Vercel edge header takes precedence over attacker-supplied X-Forwarded-For
    expect(
      extractClientIpFromHeaders({
        "x-forwarded-for": "1.2.3.4, 5.6.7.8",
        "x-vercel-forwarded-for": "203.0.113.10",
      })
    ).toBe("203.0.113.10");

    // Uses x-real-ip over spoofable x-forwarded-for
    expect(
      extractClientIpFromHeaders({
        "x-forwarded-for": "198.51.100.1",
        "x-real-ip": "203.0.113.42",
      })
    ).toBe("203.0.113.42");

    // Falls back to RIGHTMOST valid entry in x-forwarded-for (appended by trusted proxy)
    expect(
      extractClientIpFromHeaders({
        "x-forwarded-for": "spoofed-garbage, 10.0.0.1, 203.0.113.77",
      })
    ).toBe("203.0.113.77");

    // Invalid IP tokens return "unknown"
    expect(
      extractClientIpFromHeaders({
        "x-forwarded-for": "not-an-ip-at-all!!",
      })
    ).toBe("unknown");
  });

  it("enforces strong password rules for new signups", () => {
    expect(signupPasswordSchema.safeParse("1234567890").success).toBe(false);
    expect(signupPasswordSchema.safeParse("abcdefghij").success).toBe(false);
    expect(signupPasswordSchema.safeParse("Abcdefghij").success).toBe(false);
    expect(signupPasswordSchema.safeParse("Short1A").success).toBe(false);
    expect(signupPasswordSchema.safeParse("Password123").success).toBe(false);
    expect(signupPasswordSchema.safeParse("Tagbase2027").success).toBe(false);
    expect(signupPasswordSchema.safeParse("CampusFest#2027").success).toBe(true);
    expect(signupPasswordSchema.safeParse("StrongPass99").success).toBe(true);
  });

  it("masks personal names for DEMO_ORGANIZER and ATTENDEE, leaves full for ORGANIZER", () => {
    expect(maskName("Aarav Menon")).toBe("A*** M***");
    expect(maskName("Kabir")).toBe("K***");
    expect(maskName("   ")).toBe("***");
    expect(formatNameForViewer("Aarav Menon", Role.ORGANIZER)).toBe("Aarav Menon");
    expect(formatNameForViewer("Aarav Menon", Role.DEMO_ORGANIZER)).toBe("A*** M***");
    expect(formatNameForViewer("Aarav Menon", Role.ATTENDEE)).toBe("A*** M***");
  });

  it("keeps DEMO_ORGANIZER strictly view-only (no check-in, no general writes)", () => {
    expect(canScanCheckIn(Role.ORGANIZER)).toBe(true);
    expect(canScanCheckIn(Role.DEMO_ORGANIZER)).toBe(false);
    expect(canScanCheckIn(Role.ATTENDEE)).toBe(false);
    expect(canPerformOrganizerWriteAction(Role.ORGANIZER)).toBe(true);
    expect(canPerformOrganizerWriteAction(Role.DEMO_ORGANIZER)).toBe(false);
    expect(canPerformOrganizerWriteAction(Role.ATTENDEE)).toBe(false);
  });

  it("changes passwordFingerprint when a user's password hash changes", () => {
    const h1 = "$2b$12$aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const h2 = "$2b$12$bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    expect(passwordFingerprint(h1)).toHaveLength(16);
    expect(passwordFingerprint(h1)).not.toBe(passwordFingerprint(h2));
  });

  it("blocks open redirect bypasses in callbackUrl", () => {
    expect(sanitizeCallbackUrl("/organizer")).toBe("/organizer");
    expect(sanitizeCallbackUrl("/checkout/abc?tab=1")).toBe("/checkout/abc?tab=1");
    expect(sanitizeCallbackUrl("//evil.com")).toBe("/");
    expect(sanitizeCallbackUrl("/\\evil.com")).toBe("/");
    expect(sanitizeCallbackUrl("https://evil.com/phish")).toBe("/");
    expect(sanitizeCallbackUrl("javascript:alert(1)")).toBe("/");
    expect(sanitizeCallbackUrl("/\t/evil.com")).toBe("/");
    expect(sanitizeCallbackUrl("")).toBe("/");
    expect(sanitizeCallbackUrl(undefined)).toBe("/");
  });

  it("blocks cross-site CSRF / Origin mismatch requests", () => {
    const crossFetch = new Request("https://tagbase-2027.vercel.app/api/bookings", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(verifySameOrigin(crossFetch).ok).toBe(false);

    const badOrigin = new Request("https://tagbase-2027.vercel.app/api/bookings", {
      method: "POST",
      headers: {
        host: "tagbase-2027.vercel.app",
        "x-forwarded-proto": "https",
        origin: "https://attacker.example",
      },
    });
    expect(verifySameOrigin(badOrigin).ok).toBe(false);

    const goodOrigin = new Request("https://tagbase-2027.vercel.app/api/bookings", {
      method: "POST",
      headers: {
        host: "tagbase-2027.vercel.app",
        "x-forwarded-proto": "https",
        origin: "https://tagbase-2027.vercel.app",
        "sec-fetch-site": "same-origin",
      },
    });
    expect(verifySameOrigin(goodOrigin).ok).toBe(true);

    // Non-browser caller without Origin/cross-site metadata passes through to auth checks
    const cliCall = new Request("https://tagbase-2027.vercel.app/api/bookings", {
      method: "POST",
    });
    expect(verifySameOrigin(cliCall).ok).toBe(true);
  });

  it("rejects oversized JSON bodies with 413", async () => {
    const big = JSON.stringify({ text: "a".repeat(70_000) });
    const req = new Request("http://localhost/api/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: big,
    });
    const res = await parseJsonBody(req, z.object({ text: z.string() }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(413);
  });

  it("neutralizes spreadsheet formula injection prefixes", () => {
    expect(escapeCsvCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(escapeCsvCell("+1+2")).toBe("'+1+2");
    expect(escapeCsvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(escapeCsvCell("-42")).toBe("'-42");
  });

  it("rejects malformed resource IDs, null bytes, SQL chars, and oversized IDs", () => {
    expect(isSafeResourceId("cmy5mngpu00006gace2z85zis")).toBe(true);
    expect(isSafeResourceId("order_UH8UFB08uLxTdV")).toBe(true);
    expect(isSafeResourceId("id-with_ok123")).toBe(true);
    expect(isSafeResourceId("abc\u0000def")).toBe(false);
    expect(isSafeResourceId("' OR 1=1--")).toBe(false);
    expect(isSafeResourceId("../etc/passwd")).toBe(false);
    expect(isSafeResourceId("a".repeat(101))).toBe(false);
    expect(isSafeResourceId("")).toBe(false);
    expect(isSafeResourceId(undefined)).toBe(false);
  });
});
