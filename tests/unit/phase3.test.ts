import { describe, expect, it } from "vitest";
import { verifyCronAuthorization } from "@/lib/cron-auth";
import { generateBookingCode } from "@/lib/reservations";
import { isSameDatabase, parseDbIdentity } from "../../scripts/test-db-guard";

describe("Phase 3 reservation helpers and safety guards", () => {
  it("generates unambiguous TB27 booking codes", () => {
    const codes = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const code = generateBookingCode();
      expect(code).toMatch(/^TB27-[A-HJ-NP-Z2-9]{6}$/);
      codes.add(code);
    }
    expect(codes.size).toBe(50);
  });

  it("enforces CRON_SECRET Bearer auth with constant-time check", () => {
    const prev = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "0123456789abcdef0123456789abcdef";
    try {
      expect(verifyCronAuthorization(new Request("http://localhost/api/internal/cleanup")).ok).toBe(false);
      expect(
        verifyCronAuthorization(
          new Request("http://localhost/api/internal/cleanup", {
            headers: { authorization: "Bearer wrong-secret" },
          })
        ).ok
      ).toBe(false);
      expect(
        verifyCronAuthorization(
          new Request("http://localhost/api/internal/cleanup", {
            headers: { authorization: "Basic 0123456789abcdef0123456789abcdef" },
          })
        ).ok
      ).toBe(false);
      expect(
        verifyCronAuthorization(
          new Request("http://localhost/api/internal/cleanup", {
            headers: {
              authorization: "Bearer 0123456789abcdef0123456789abcdef",
            },
          })
        ).ok
      ).toBe(true);
    } finally {
      process.env.CRON_SECRET = prev;
    }
  });

  it("detects Neon pooled vs direct URLs pointing to the SAME database", () => {
    const pooled = parseDbIdentity(
      "postgresql://u:p@ep-abc-123-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require"
    );
    const direct = parseDbIdentity(
      "postgresql://u:p@ep-abc-123.ap-southeast-1.aws.neon.tech/neondb?sslmode=require"
    );
    const otherProject = parseDbIdentity(
      "postgresql://u:p@ep-xyz-999-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require"
    );
    const otherDb = parseDbIdentity(
      "postgresql://u:p@ep-abc-123.ap-southeast-1.aws.neon.tech/tagbase_test?sslmode=require"
    );

    expect(isSameDatabase(pooled, direct)).toBe(true);
    expect(isSameDatabase(pooled, otherProject)).toBe(false);
    expect(isSameDatabase(pooled, otherDb)).toBe(false);
  });
});
