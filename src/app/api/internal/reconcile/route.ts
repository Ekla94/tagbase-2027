import { NextResponse } from "next/server";
import { verifyCronAuthorization } from "@/lib/cron-auth";
import { reconcilePendingOrders } from "@/lib/reconcile";

export const dynamic = "force-dynamic";

async function handleReconcile(req: Request) {
  const auth = verifyCronAuthorization(req);
  if (!auth.ok) return auth.response;

  const summary = await reconcilePendingOrders({ actorId: null });
  return NextResponse.json({ ok: true, ...summary });
}

export async function GET(req: Request) {
  return handleReconcile(req);
}

export async function POST(req: Request) {
  return handleReconcile(req);
}
