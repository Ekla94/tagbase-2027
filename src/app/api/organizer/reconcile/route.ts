import { NextResponse } from "next/server";
import { requireOrganizerWrite } from "@/lib/auth";
import { reconcilePendingOrders } from "@/lib/reconcile";

export const dynamic = "force-dynamic";

export async function POST() {
  const auth = await requireOrganizerWrite();
  if (!auth.ok) return auth.response;

  const summary = await reconcilePendingOrders({ actorId: auth.user.id });
  return NextResponse.json({ ok: true, ...summary });
}
