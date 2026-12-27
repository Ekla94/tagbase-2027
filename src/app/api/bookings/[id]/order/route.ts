import { Role } from "@prisma/client";
import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/auth";
import { verifySameOrigin } from "@/lib/csrf";
import { getPublicRazorpayKeyId } from "@/lib/env";
import { ensureOrderForBooking } from "@/lib/payments";
import { RATE_LIMIT_RULES, checkRateLimit } from "@/lib/rate-limit";
import { isSafeResourceId } from "@/lib/validation";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const originCheck = verifySameOrigin(req);
  if (!originCheck.ok) return originCheck.response;

  const auth = await requireApiAuth();
  if (!auth.ok) return auth.response;

  if (auth.user.role === Role.DEMO_ORGANIZER) {
    return NextResponse.json(
      { error: "Forbidden: view-only demo organizer cannot create orders." },
      { status: 403 }
    );
  }

  const rate = await checkRateLimit(RATE_LIMIT_RULES.PAYMENT_USER, auth.user.id);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many payment requests. Please wait a moment." },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSeconds) },
      }
    );
  }

  const { id } = await context.params;
  if (!isSafeResourceId(id)) {
    return NextResponse.json({ error: "Invalid booking ID." }, { status: 400 });
  }

  try {
    // Intentionally ignores any request body so the client can never supply an amount.
    const result = await ensureOrderForBooking({
      bookingId: id,
      userId: auth.user.id,
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.message, code: result.code },
        { status: result.status }
      );
    }

    return NextResponse.json({
      orderId: result.orderId,
      reused: result.reused,
      amountPaise: result.amountPaise,
      currency: result.currency,
      bookingCode: result.bookingCode,
      holdExpiresAt: result.holdExpiresAt,
      keyId: getPublicRazorpayKeyId(),
    });
  } catch (err) {
    console.error("Order creation error:", err instanceof Error ? err.message : err);
    return NextResponse.json(
      {
        error:
          "Could not create the payment order right now. Your seat hold is still safe — please retry.",
      },
      { status: 502 }
    );
  }
}
