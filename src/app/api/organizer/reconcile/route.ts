import { NextResponse } from "next/server";
import { requireOrganizerWrite } from "@/lib/auth";

export async function POST() {
  const auth = await requireOrganizerWrite();
  if (!auth.ok) return auth.response;

  return NextResponse.json(
    { error: "Reconciliation endpoint will be implemented in Phase 4." },
    { status: 501 }
  );
}
