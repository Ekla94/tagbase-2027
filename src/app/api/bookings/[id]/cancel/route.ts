import { Role } from "@prisma/client";
import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/auth";
import { verifySameOrigin } from "@/lib/csrf";
import {
  RATE_LIMIT_RULES,
  checkRateLimit,
} from "@/lib/rate-limit";
import { cancelBooking } from "@/lib/reservations";
import { isSafeResourceId } from "@/lib/validation";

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
      { error: "Forbidden: view-only demo organizer cannot cancel bookings." },
      { status: 403 }
    );
  }

  const rate = await checkRateLimit(RATE_LIMIT_RULES.RESERVE_USER, auth.user.id);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please wait a moment." },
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

  const result = await cancelBooking(id, auth.user.id);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.message, code: result.code },
      { status: result.status }
    );
  }

  return NextResponse.json(result);
}
