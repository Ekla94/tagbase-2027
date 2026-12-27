import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOrganizerWrite } from "@/lib/auth";
import { checkInByQrPayload, checkInManually } from "@/lib/checkin";
import { verifySameOrigin } from "@/lib/csrf";
import { RATE_LIMIT_RULES, checkRateLimit } from "@/lib/rate-limit";
import { parseJsonBody, SAFE_ID_REGEX } from "@/lib/validation";

const checkinSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("qr"),
    payload: z.string().min(1).max(512),
  }),
  z.object({
    mode: z.literal("manual"),
    bookingId: z.string().regex(SAFE_ID_REGEX, "Invalid booking ID."),
    note: z.string().max(250).optional(),
  }),
]);

export async function POST(req: Request) {
  const originCheck = verifySameOrigin(req);
  if (!originCheck.ok) return originCheck.response;

  const auth = await requireOrganizerWrite();
  if (!auth.ok) return auth.response;

  const rate = await checkRateLimit(RATE_LIMIT_RULES.SCAN_USER, auth.user.id);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many scan attempts. Please wait a moment." },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSeconds) },
      }
    );
  }

  const parsed = await parseJsonBody(req, checkinSchema);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error, details: parsed.details },
      { status: parsed.status }
    );
  }

  const result =
    parsed.data.mode === "qr"
      ? await checkInByQrPayload({
          rawPayload: parsed.data.payload,
          organizerId: auth.user.id,
          viewerRole: auth.user.role,
        })
      : await checkInManually({
          bookingId: parsed.data.bookingId,
          organizerId: auth.user.id,
          viewerRole: auth.user.role,
          note: parsed.data.note,
        });

  const httpStatus =
    result.verdict === "GREEN"
      ? 200
      : result.verdict === "YELLOW"
        ? 409
        : 400;

  return NextResponse.json(result, { status: httpStatus });
}
