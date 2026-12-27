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

export const signupSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Name must be at least 2 characters.")
    .max(80, "Name must be 80 characters or fewer."),
  email: emailSchema,
  password: z
    .string()
    .min(8, "Password must be at least 8 characters.")
    .max(128, "Password must be 128 characters or fewer."),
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

export async function parseJsonBody<T extends z.ZodTypeAny>(
  req: Request,
  schema: T
): Promise<
  | { ok: true; data: z.infer<T> }
  | { ok: false; status: number; error: string; details?: string[] }
> {
  let raw: unknown;
  try {
    raw = await req.json();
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
