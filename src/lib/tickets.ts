import crypto from "node:crypto";
import { getQrSigningSecret } from "./env";

const TOKEN_PREFIX = "tb1";

export function generateTicketToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

function computeTicketSignature(token: string): string {
  return crypto
    .createHmac("sha256", getQrSigningSecret())
    .update(`${TOKEN_PREFIX}.${token}`)
    .digest("base64url");
}

/**
 * Produces a QR payload with ZERO personal data: `tb1.<randomToken>.<hmacSignature>`.
 */
export function signTicketToken(token: string): string {
  const sig = computeTicketSignature(token);
  return `${TOKEN_PREFIX}.${token}.${sig}`;
}

/**
 * Verifies the format and HMAC signature of a scanned QR payload using constant-time compare.
 * Caller MUST still verify `token` exists in the database with status = 'CONFIRMED'.
 */
export function verifySignedTicketPayload(raw: string):
  | { ok: true; token: string }
  | { ok: false; reason: "MALFORMED" | "INVALID_SIGNATURE" } {
  const trimmed = raw.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) {
    return { ok: false, reason: "MALFORMED" };
  }

  const [, token, providedSig] = parts;
  if (!token || !providedSig || token.length < 32 || token.length > 128) {
    return { ok: false, reason: "MALFORMED" };
  }

  const expectedSig = computeTicketSignature(token);
  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");

  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { ok: false, reason: "INVALID_SIGNATURE" };
  }

  return { ok: true, token };
}
