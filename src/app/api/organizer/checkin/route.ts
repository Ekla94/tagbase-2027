import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOrganizerWrite } from "@/lib/auth";
import { checkInByQrPayload, checkInManually } from "@/lib/checkin";
import { verifySameOrigin } from "@/lib/csrf";
import { parseJsonBody } from "@/lib/validation";

const checkinSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("qr"),
    payload: z.string().min(1).max(512),
  }),
  z.object({
    mode: z.literal("manual"),
    bookingId: z.string().min(1).max(100),
    note: z.string().max(250).optional(),
  }),
]);

export async function POST(req: Request) {
  const originCheck = verifySameOrigin(req);
  if (!originCheck.ok) return originCheck.response;

  const auth = await requireOrganizerWrite();
  if (!auth.ok) return auth.response;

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
        })
      : await checkInManually({
          bookingId: parsed.data.bookingId,
          organizerId: auth.user.id,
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
