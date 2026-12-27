import { NextResponse } from "next/server";
import { requireOrganizerWrite } from "@/lib/auth";
import { verifySameOrigin } from "@/lib/csrf";
import { reconcilePendingOrders } from "@/lib/reconcile";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const originCheck = verifySameOrigin(req);
  if (!originCheck.ok) return originCheck.response;

  const auth = await requireOrganizerWrite();
  if (!auth.ok) return auth.response;

  const summary = await reconcilePendingOrders({ actorId: auth.user.id });
  return NextResponse.json({ ok: true, ...summary });
}
