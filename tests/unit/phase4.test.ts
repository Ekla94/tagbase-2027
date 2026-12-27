import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  verifyCheckoutSignature,
  verifyWebhookSignature,
} from "@/lib/razorpay";
import {
  generateTicketToken,
  signTicketToken,
  verifySignedTicketPayload,
} from "@/lib/tickets";

describe("Phase 4 signatures and QR token helpers", () => {
  it("verifies Razorpay checkout HMAC-SHA256 signatures strictly", () => {
    const secret = "test_key_secret_12345";
    const orderId = "order_Test123";
    const paymentId = "pay_Test456";
    const validSig = crypto
      .createHmac("sha256", secret)
      .update(`${orderId}|${paymentId}`)
      .digest("hex");

    expect(
      verifyCheckoutSignature({ orderId, paymentId, signature: validSig, keySecret: secret })
    ).toBe(true);
    expect(
      verifyCheckoutSignature({
        orderId,
        paymentId: "pay_Tampered",
        signature: validSig,
        keySecret: secret,
      })
    ).toBe(false);
    expect(
      verifyCheckoutSignature({
        orderId,
        paymentId,
        signature: validSig,
        keySecret: "wrong_secret",
      })
    ).toBe(false);
  });

  it("verifies Razorpay raw-body webhook signatures strictly (whitespace-sensitive)", () => {
    const webhookSecret = "whsec_test_987654";
    const rawBody = '{"event":"payment.captured","payload":{"a":1}}';
    const validSig = crypto
      .createHmac("sha256", webhookSecret)
      .update(rawBody, "utf8")
      .digest("hex");

    expect(
      verifyWebhookSignature({ rawBody, signature: validSig, webhookSecret })
    ).toBe(true);
    // Changing whitespace must fail signature verification
    expect(
      verifyWebhookSignature({
        rawBody: '{ "event": "payment.captured", "payload": { "a": 1 } }',
        signature: validSig,
        webhookSecret,
      })
    ).toBe(false);
    expect(
      verifyWebhookSignature({
        rawBody,
        signature: "deadbeef",
        webhookSecret,
      })
    ).toBe(false);
  });

  it("signs and verifies random QR ticket payloads without personal data", () => {
    const prev = process.env.QR_SIGNING_SECRET;
    process.env.QR_SIGNING_SECRET = "0123456789abcdef0123456789abcdef";
    try {
      const token = generateTicketToken();
      const qr = signTicketToken(token);

      expect(qr.startsWith("tb1.")).toBe(true);
      expect(qr).not.toContain("@"); // no email/personal data
      const verified = verifySignedTicketPayload(qr);
      expect(verified).toEqual({ ok: true, token });

      // Tampering signature or token fails
      expect(verifySignedTicketPayload(`${qr}x`).ok).toBe(false);
      expect(verifySignedTicketPayload(qr.replace(token, generateTicketToken())).ok).toBe(false);
      expect(verifySignedTicketPayload("bad-payload").ok).toBe(false);
    } finally {
      process.env.QR_SIGNING_SECRET = prev;
    }
  });
});
