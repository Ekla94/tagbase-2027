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
  // Generous per-IP limits accommodate many students sharing campus Wi-Fi NAT,
  // while IP+email prevents brute force against one account from one network.
  LOGIN_IP: { scope: "login:ip", limit: 60, windowSeconds: 300 },
  LOGIN_IP_EMAIL: { scope: "login:ip-email", limit: 10, windowSeconds: 300 },
  SIGNUP_IP: { scope: "signup:ip", limit: 30, windowSeconds: 600 },
  RESERVE_USER: { scope: "reserve:user", limit: 15, windowSeconds: 60 },
  RESERVE_IP: { scope: "reserve:ip", limit: 80, windowSeconds: 60 },
  PAYMENT_USER: { scope: "payment:user", limit: 20, windowSeconds: 60 },
  SCAN_USER: { scope: "scan:user", limit: 60, windowSeconds: 60 },
} as const satisfies Record<string, RateLimitRule>;

export function hashRateLimitSubject(value: string): string {
  return crypto
    .createHash("sha256")
    .update(value.trim().toLowerCase())
    .digest("hex")
    .slice(0, 24);
}

const IP_TOKEN_REGEX = /^[0-9a-fA-F:.]{3,45}$/;

function sanitizeIpToken(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!IP_TOKEN_REGEX.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

/**
 * Extracts client IP safely so client-spoofed `X-Forwarded-For` prefixes cannot
 * bypass rate limiting:
 * 1. Prefer `x-vercel-forwarded-for` (set directly by Vercel edge, overwrites client value).
 * 2. Next prefer `x-real-ip` (single IP set by trusted reverse proxy).
 * 3. Fall back to the RIGHTMOST entry in `x-forwarded-for` (appended by nearest proxy).
 */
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

  const vercelIp = sanitizeIpToken(
    getHeader("x-vercel-forwarded-for")?.split(",")[0]
  );
  if (vercelIp) return vercelIp;

  const realIp = sanitizeIpToken(getHeader("x-real-ip"));
  if (realIp) return realIp;

  const forwarded = getHeader("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded.split(",").map((p) => p.trim()).filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i--) {
      const candidate = sanitizeIpToken(parts[i]);
      if (candidate) return candidate;
    }
  }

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
