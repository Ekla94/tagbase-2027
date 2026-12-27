import { z } from "zod";

/**
 * Normalize emails with Unicode NFKC before validation, lookup, or storage.
 * Mitigates Unicode homoglyph / normalization bypass issues (e.g. CVE-2026-73420).
 */
export function normalizeEmail(raw: string): string {
  return raw.trim().normalize("NFKC").toLowerCase();
}

export const emailSchema = z
  .string()
  .transform((val) => normalizeEmail(val))
  .pipe(z.email("Please enter a valid email address.").max(254));

const COMMON_WEAK_PASSWORDS = new Set([
  "password123",
  "password1234",
  "qwerty1234",
  "1234567890",
  "admin12345",
  "welcome123",
  "tagbase2027",
  "letmein123",
]);

export const signupPasswordSchema = z
  .string()
  .min(10, "Password must be at least 10 characters.")
  .max(128, "Password must be 128 characters or fewer.")
  .refine((val) => /[a-z]/.test(val), {
    message: "Password must include a lowercase letter.",
  })
  .refine((val) => /[A-Z]/.test(val), {
    message: "Password must include an uppercase letter.",
  })
  .refine((val) => /\d/.test(val), {
    message: "Password must include a number.",
  })
  .refine((val) => !COMMON_WEAK_PASSWORDS.has(val.toLowerCase()), {
    message: "Please choose a less common password.",
  });

export const signupSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Name must be at least 2 characters.")
    .max(80, "Name must be 80 characters or fewer."),
  email: emailSchema,
  password: signupPasswordSchema,
  // Intentionally NO `role` field — Zod strips unknown keys and the server always assigns ATTENDEE.
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, "Password is required.").max(128),
});

export function maskEmail(email: string): string {
  const normalized = normalizeEmail(email);
  const atIndex = normalized.indexOf("@");
  if (atIndex <= 0) return "***";

  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);

  const maskedLocal =
    local.length <= 2 ? `${local[0]}***` : `${local.slice(0, 2)}***`;

  const dotIndex = domain.indexOf(".");
  if (dotIndex <= 0) {
    return `${maskedLocal}@***`;
  }

  const domainName = domain.slice(0, dotIndex);
  const tld = domain.slice(dotIndex); // keeps .com, .ac.in, etc.
  const maskedDomain =
    domainName.length <= 1 ? `${domainName[0]}***` : `${domainName[0]}***`;

  return `${maskedLocal}@${maskedDomain}${tld}`;
}

/**
 * Masks personal names for the public view-only DEMO_ORGANIZER role.
 * Example: "Aarav Menon" -> "A*** M***", "Kabir" -> "K***"
 */
export function maskName(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) return "***";
  return cleaned
    .split(/\s+/)
    .map((part) => (part.length <= 1 ? "*" : `${part[0]}***`))
    .join(" ");
}

/**
 * Strictly restricts post-login redirect targets to same-origin relative paths.
 * Blocks protocol-relative (`//evil.com`), backslash tricks (`/\evil.com`),
 * control characters, and absolute external URLs.
 */
export function sanitizeCallbackUrl(raw: string | undefined | null): string {
  if (!raw) return "/";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return "/";
  if (trimmed.includes("\\") || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return "/";
  }
  try {
    const parsed = new URL(trimmed, "https://tagbase.local");
    if (parsed.origin !== "https://tagbase.local") return "/";
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return "/";
  }
}

/**
 * Strict allowlist check for database/gateway resource IDs (blocks null bytes,
 * slashes, quotes, control chars, and oversized strings before hitting Prisma).
 */
export const SAFE_ID_REGEX = /^[A-Za-z0-9_-]{1,100}$/;

export function isSafeResourceId(id: string | undefined | null): id is string {
  return typeof id === "string" && SAFE_ID_REGEX.test(id);
}

const DEFAULT_MAX_JSON_BYTES = 64 * 1024; // 64 KB

export async function parseJsonBody<T extends z.ZodTypeAny>(
  req: Request,
  schema: T,
  maxBytes: number = DEFAULT_MAX_JSON_BYTES
): Promise<
  | { ok: true; data: z.infer<T> }
  | { ok: false; status: number; error: string; details?: string[] }
> {
  const contentLength = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return { ok: false, status: 413, error: "Request body is too large." };
  }

  let rawText: string;
  try {
    rawText = await req.text();
  } catch {
    return { ok: false, status: 400, error: "Could not read request body." };
  }

  if (Buffer.byteLength(rawText, "utf8") > maxBytes) {
    return { ok: false, status: 413, error: "Request body is too large." };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON request body." };
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => {
      const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return `${path}${issue.message}`;
    });
    return {
      ok: false,
      status: 400,
      error: details[0] ?? "Validation failed.",
      details,
    };
  }

  return { ok: true, data: parsed.data };
}
