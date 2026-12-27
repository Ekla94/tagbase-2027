import { Role } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  canReserveSeat,
  formatEmailForViewer,
  getOrganizerPermissions,
} from "@/lib/permissions";
import { maskEmail, normalizeEmail, signupSchema } from "@/lib/validation";

describe("Phase 2 validation, masking, and permissions", () => {
  it("normalizes emails with trim, NFKC, and lowercase", () => {
    expect(normalizeEmail("  Ａdmin@VIT.AC.IN  ")).toBe("admin@vit.ac.in");
  });

  it("strips client-supplied role on signup validation", () => {
    const parsed = signupSchema.safeParse({
      name: "Test Student",
      email: "  Student@Example.COM ",
      password: "SecurePassword123",
      role: "ORGANIZER",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.email).toBe("student@example.com");
      expect("role" in parsed.data).toBe(false);
    }
  });

  it("rejects invalid emails and weak passwords", () => {
    expect(
      signupSchema.safeParse({
        name: "A",
        email: "not-an-email",
        password: "short",
      }).success
    ).toBe(false);
    expect(
      signupSchema.safeParse({
        name: "Test Student",
        email: "ok@example.com",
        password: "password123",
      }).success
    ).toBe(false);
  });

  it("masks emails for DEMO_ORGANIZER and ATTENDEE, shows full only to ORGANIZER", () => {
    const raw = "rahul.sharma@vitstudent.ac.in";
    expect(maskEmail(raw)).toBe("ra***@v***.ac.in");
    expect(formatEmailForViewer(raw, Role.ORGANIZER)).toBe(raw);
    expect(formatEmailForViewer(raw, Role.DEMO_ORGANIZER)).toBe("ra***@v***.ac.in");
    expect(formatEmailForViewer(raw, Role.ATTENDEE)).toBe("ra***@v***.ac.in");
  });

  it("grants write/export/unmasked permissions ONLY to full ORGANIZER, and scanner access to both organizer roles", () => {
    expect(getOrganizerPermissions(Role.ORGANIZER)).toEqual({
      canView: true,
      canScan: true,
      canWrite: true,
      canExport: true,
      canSeeUnmaskedEmails: true,
      isDemoOrganizer: false,
    });
    expect(getOrganizerPermissions(Role.DEMO_ORGANIZER)).toEqual({
      canView: true,
      canScan: true,
      canWrite: false,
      canExport: false,
      canSeeUnmaskedEmails: false,
      isDemoOrganizer: true,
    });
    expect(getOrganizerPermissions(Role.ATTENDEE)).toEqual({
      canView: false,
      canScan: false,
      canWrite: false,
      canExport: false,
      canSeeUnmaskedEmails: false,
      isDemoOrganizer: false,
    });
  });

  it("restricts seat reservations strictly to ATTENDEE", () => {
    expect(canReserveSeat(Role.ATTENDEE)).toBe(true);
    expect(canReserveSeat(Role.ORGANIZER)).toBe(false);
    expect(canReserveSeat(Role.DEMO_ORGANIZER)).toBe(false);
  });
});
