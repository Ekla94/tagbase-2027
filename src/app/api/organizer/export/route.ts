import { NextResponse } from "next/server";
import { requireOrganizerExport } from "@/lib/auth";

export async function GET() {
  const auth = await requireOrganizerExport();
  if (!auth.ok) return auth.response;

  return NextResponse.json(
    { error: "CSV export endpoint will be implemented in Phase 6." },
    { status: 501 }
  );
}
