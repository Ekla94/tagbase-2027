import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/auth";
import { getBookingDetailForViewer } from "@/lib/reservations";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireApiAuth();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!id || id.length > 100) {
    return NextResponse.json({ error: "Invalid booking ID." }, { status: 400 });
  }

  const result = await getBookingDetailForViewer(id, auth.user);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.status === 404 ? "Booking not found." : "Forbidden." },
      { status: result.status }
    );
  }

  return NextResponse.json(
    { serverTime: result.serverTime, booking: result.booking },
    { headers: { "Cache-Control": "no-store, max-age=0" } }
  );
}
