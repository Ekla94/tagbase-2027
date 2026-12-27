import crypto from "node:crypto";
import { prisma } from "./db";

export interface RateLimitRule {
  /** Logical scope name, e.g. "login:ip" */
  scope: string;
  /** Maximum requests allowed within windowSeconds */
  limit: number;
  /** Fixed window duration in seconds (no permanent lockouts) */
  windowSeconds: number;
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  retryAfterSeconds: number;
  windowStart: Date;
}

export const RATE_LIMIT_RULES = {
  LOGIN_IP: { scope: "login:ip", limit: 20, windowSeconds: 300 },
  LOGIN_IP_EMAIL: { scope: "login:ip-email", limit: 10, windowSeconds: 300 },
  SIGNUP_IP: { scope: "signup:ip", limit: 10, windowSeconds: 600 },
  RESERVE_USER: { scope: "reserve:user", limit: 15, windowSeconds: 60 },
  RESERVE_IP: { scope: "reserve:ip", limit: 40, windowSeconds: 60 },
  PAYMENT_USER: { scope: "payment:user", limit: 20, windowSeconds: 60 },
} as const satisfies Record<string, RateLimitRule>;

export function hashRateLimitSubject(value: string): string {
  return crypto
    .createHash("sha256")
    .update(value.trim().toLowerCase())
    .digest("hex")
    .slice(0, 24);
}

export function extractClientIpFromHeaders(
  headers: Headers | Record<string, string | string[] | undefined>
): string {
  const getHeader = (name: string): string | undefined => {
    if (headers instanceof Headers) {
      return headers.get(name) ?? undefined;
    }
    const val = headers[name] ?? headers[name.toLowerCase()];
    return Array.isArray(val) ? val[0] : val;
  };

  const forwarded = getHeader("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first && first.length <= 64) return first;
  }

  const realIp = getHeader("x-real-ip")?.trim();
  if (realIp && realIp.length <= 64) return realIp;

  return "unknown";
}

/**
 * Atomic PostgreSQL-backed rate limiter (safe across stateless Vercel serverless instances).
 * Windows expire automatically, so failed attempts never cause permanent or account-wide lockouts.
 */
export async function checkRateLimit(
  rule: RateLimitRule,
  subject: string
): Promise<RateLimitResult> {
  const nowMs = Date.now();
  const windowMs = rule.windowSeconds * 1000;
  const windowStartMs = Math.floor(nowMs / windowMs) * windowMs;
  const expiresAtMs = windowStartMs + windowMs;

  const windowStart = new Date(windowStartMs);
  const expiresAt = new Date(expiresAtMs);
  const key = `${rule.scope}:${hashRateLimitSubject(subject)}`;

  const rows = await prisma.$queryRaw<Array<{ count: number }>>`
    INSERT INTO "rate_limit_buckets" ("key", "window_start", "count", "expires_at")
    VALUES (${key}, ${windowStart}, 1, ${expiresAt})
    ON CONFLICT ("key", "window_start")
    DO UPDATE SET "count" = "rate_limit_buckets"."count" + 1
    RETURNING "count"
  `;

  const count = Number(rows[0]?.count ?? 1);
  const retryAfterSeconds = Math.max(1, Math.ceil((expiresAtMs - nowMs) / 1000));

  return {
    allowed: count <= rule.limit,
    count,
    limit: rule.limit,
    retryAfterSeconds,
    windowStart,
  };
}

export async function cleanupExpiredRateLimits(
  db: typeof prisma = prisma
): Promise<number> {
  const result = await db.$executeRaw`
    DELETE FROM "rate_limit_buckets" WHERE "expires_at" <= NOW()
  `;
  return Number(result);
}
