import { Role } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiAuth } from "@/lib/auth";
import { verifySameOrigin } from "@/lib/csrf";
import { prisma } from "@/lib/db";
import { confirmPayment } from "@/lib/payments";
import { RATE_LIMIT_RULES, checkRateLimit } from "@/lib/rate-limit";
import {
  liveRazorpayGateway,
  verifyCheckoutSignature,
} from "@/lib/razorpay";
import { parseJsonBody, SAFE_ID_REGEX } from "@/lib/validation";

const verifySchema = z.object({
  bookingId: z.string().regex(SAFE_ID_REGEX, "Invalid booking ID."),
  razorpay_order_id: z.string().regex(SAFE_ID_REGEX, "Invalid order ID."),
  razorpay_payment_id: z.string().regex(SAFE_ID_REGEX, "Invalid payment ID."),
  razorpay_signature: z.string().regex(/^[a-fA-F0-9]{16,256}$/, "Invalid signature format."),
});

export async function POST(req: Request) {
  const originCheck = verifySameOrigin(req);
  if (!originCheck.ok) return originCheck.response;

  const auth = await requireApiAuth();
  if (!auth.ok) return auth.response;

  if (auth.user.role === Role.DEMO_ORGANIZER) {
    return NextResponse.json(
      { error: "Forbidden: view-only demo organizer cannot verify payments." },
      { status: 403 }
    );
  }

  const rate = await checkRateLimit(RATE_LIMIT_RULES.PAYMENT_USER, auth.user.id);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many verification attempts. Please wait a moment." },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSeconds) },
      }
    );
  }

  const parsed = await parseJsonBody(req, verifySchema);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error, details: parsed.details },
      { status: parsed.status }
    );
  }

  const {
    bookingId,
    razorpay_order_id: orderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: signature,
  } = parsed.data;

  // Verify booking ownership and order match before confirming
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: { id: true, userId: true, razorpayOrderId: true },
  });

  if (!booking) {
    return NextResponse.json({ error: "Booking not found." }, { status: 404 });
  }
  if (booking.userId !== auth.user.id) {
    return NextResponse.json({ error: "Forbidden." }, { status: 403 });
  }
  if (!booking.razorpayOrderId || booking.razorpayOrderId !== orderId) {
    return NextResponse.json(
      { error: "Order ID does not match this booking." },
      { status: 400 }
    );
  }

  // 1. Verify HMAC-SHA256 checkout signature
  const signatureOk = verifyCheckoutSignature({
    orderId,
    paymentId,
    signature,
  });
  if (!signatureOk) {
    return NextResponse.json(
      { error: "Invalid payment signature." },
      { status: 400 }
    );
  }

  // 2. Fetch authoritative payment record from Razorpay (never trust client status or amount!)
  let gatewayPayment;
  try {
    gatewayPayment = await liveRazorpayGateway.fetchPayment(paymentId);
  } catch (err) {
    console.error("Razorpay payment fetch error:", err instanceof Error ? err.message : err);
    return NextResponse.json(
      {
        error:
          "Could not verify payment status with Razorpay yet. Our webhook/reconciliation will finish confirming it automatically.",
      },
      { status: 502 }
    );
  }

  if (gatewayPayment.order_id !== orderId) {
    return NextResponse.json(
      { error: "Payment does not belong to this order." },
      { status: 400 }
    );
  }

  const result = await confirmPayment({
    orderId: gatewayPayment.order_id,
    paymentId: gatewayPayment.id,
    amountPaise: gatewayPayment.amount,
    currency: gatewayPayment.currency,
    status: gatewayPayment.status,
    source: "CALLBACK",
    rawPayload: {
      id: gatewayPayment.id,
      order_id: gatewayPayment.order_id,
      amount: gatewayPayment.amount,
      currency: gatewayPayment.currency,
      status: gatewayPayment.status,
      method: gatewayPayment.method ?? null,
    },
  });

  const isSuccessOutcome =
    result.outcome === "CONFIRMED" ||
    result.outcome === "LATE_PAYMENT_CONFIRMED" ||
    result.outcome === "ALREADY_CONFIRMED";

  const statusCode =
    isSuccessOutcome
      ? 200
      : result.outcome === "NOT_CAPTURED"
        ? 202
        : result.outcome === "AMOUNT_MISMATCH" || result.outcome === "ORDER_MISMATCH"
          ? 400
          : 409;

  return NextResponse.json(result, { status: statusCode });
}
