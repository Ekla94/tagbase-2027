import { NextResponse } from "next/server";
import { requireOrganizerWrite } from "@/lib/auth";

export async function POST() {
  const auth = await requireOrganizerWrite();
  if (!auth.ok) return auth.response;

  return NextResponse.json(
    { error: "Check-in undo endpoint will be implemented in Phase 6." },
    { status: 501 }
  );
}
