import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/auth";
import { EVENT_SLUG } from "@/lib/constants";
import { verifySameOrigin } from "@/lib/csrf";
import { canReserveSeat } from "@/lib/permissions";
import {
  RATE_LIMIT_RULES,
  checkRateLimit,
  extractClientIpFromHeaders,
} from "@/lib/rate-limit";
import { listUserBookings, reserveSeat } from "@/lib/reservations";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireApiAuth();
  if (!auth.ok) return auth.response;

  const data = await listUserBookings(auth.user.id);
  return NextResponse.json(data, {
    headers: { "Cache-Control": "private, no-store, max-age=0" },
  });
}

export async function POST(req: Request) {
  const originCheck = verifySameOrigin(req);
  if (!originCheck.ok) return originCheck.response;

  const auth = await requireApiAuth();
  if (!auth.ok) return auth.response;

  // Strictly restrict seat reservations to ATTENDEE accounts (block ORGANIZER & DEMO_ORGANIZER).
  if (!canReserveSeat(auth.user.role)) {
    return NextResponse.json(
      { error: "Forbidden: only attendee accounts can reserve seats." },
      { status: 403 }
    );
  }

  const ip = extractClientIpFromHeaders(req.headers);
  const [userRate, ipRate] = await Promise.all([
    checkRateLimit(RATE_LIMIT_RULES.RESERVE_USER, auth.user.id),
    checkRateLimit(RATE_LIMIT_RULES.RESERVE_IP, ip),
  ]);

  if (!userRate.allowed || !ipRate.allowed) {
    const retryAfter = Math.max(
      userRate.retryAfterSeconds,
      ipRate.retryAfterSeconds
    );
    return NextResponse.json(
      { error: "Too many reservation requests. Please wait a moment." },
      {
        status: 429,
        headers: { "Retry-After": String(retryAfter) },
      }
    );
  }

  const result = await reserveSeat(auth.user.id, EVENT_SLUG);
  if (!result.ok) {
    return NextResponse.json(
      {
        error: result.message,
        code: result.code,
        counts: result.counts,
      },
      { status: result.status }
    );
  }

  return NextResponse.json(
    {
      reused: result.reused,
      expiredPrevious: result.expiredPrevious,
      booking: result.booking,
    },
    { status: result.reused ? 200 : 201 }
  );
}
