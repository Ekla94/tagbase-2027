import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/auth";
import { getOrganizerPermissions } from "@/lib/permissions";

export async function GET() {
  const auth = await requireApiAuth();
  if (!auth.ok) return auth.response;

  return NextResponse.json(
    {
      user: auth.user,
      permissions: getOrganizerPermissions(auth.user.role),
    },
    { headers: { "Cache-Control": "private, no-store, max-age=0" } }
  );
}
