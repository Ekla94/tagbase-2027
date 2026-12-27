import { NextResponse } from "next/server";
import { verifyCronAuthorization } from "@/lib/cron-auth";
import { expireStaleHolds } from "@/lib/reservations";

export const dynamic = "force-dynamic";

async function handleCleanup(req: Request) {
  const auth = verifyCronAuthorization(req);
  if (!auth.ok) return auth.response;

  const summary = await expireStaleHolds(undefined, 150);
  return NextResponse.json({ ok: true, ...summary });
}

export async function GET(req: Request) {
  return handleCleanup(req);
}

export async function POST(req: Request) {
  return handleCleanup(req);
}
