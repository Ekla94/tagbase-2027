import { NextResponse } from "next/server";
import { EVENT_SLUG } from "@/lib/constants";
import { getEventWithLiveCounts } from "@/lib/reservations";

export const dynamic = "force-dynamic";

export async function GET() {
  const event = await getEventWithLiveCounts(EVENT_SLUG);
  if (!event) {
    return NextResponse.json({ error: "Event not found." }, { status: 404 });
  }

  return NextResponse.json(
    { event },
    {
      headers: {
        "Cache-Control": "no-store, max-age=0",
      },
    }
  );
}
