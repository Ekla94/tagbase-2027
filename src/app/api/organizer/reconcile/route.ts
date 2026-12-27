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
  if (summary.errors.length > 0) {
    console.error("Reconcile partial errors:", summary.errors);
  }
  // Never expose raw internal DB/SDK error messages to clients
  return NextResponse.json({
    ok: true,
    ordersChecked: summary.ordersChecked,
    confirmedCount: summary.confirmedCount,
    refundQueuedCount: summary.refundQueuedCount,
    refundsRetried: summary.refundsRetried,
    refundsProcessed: summary.refundsProcessed,
    errorCount: summary.errors.length,
  });
}
