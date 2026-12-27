import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOrganizerWrite } from "@/lib/auth";
import { undoCheckIn } from "@/lib/checkin";
import { verifySameOrigin } from "@/lib/csrf";
import { parseJsonBody, SAFE_ID_REGEX } from "@/lib/validation";

const undoSchema = z.object({
  bookingId: z.string().regex(SAFE_ID_REGEX, "Invalid booking ID."),
  reason: z
    .string()
    .trim()
    .min(3, "Please enter a reason (at least 3 characters).")
    .max(300, "Reason must be 300 characters or fewer."),
});

export async function POST(req: Request) {
  const originCheck = verifySameOrigin(req);
  if (!originCheck.ok) return originCheck.response;

  const auth = await requireOrganizerWrite();
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(req, undoSchema);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error, details: parsed.details },
      { status: parsed.status }
    );
  }

  const result = await undoCheckIn({
    bookingId: parsed.data.bookingId,
    organizerId: auth.user.id,
    reason: parsed.data.reason,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json(result);
}
