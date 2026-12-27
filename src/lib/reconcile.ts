import { PrismaClient } from "@prisma/client";
import { prisma } from "./db";
import {
  confirmPayment,
  processRefundById,
  recordPaymentFailed,
} from "./payments";
import { RazorpayGateway, liveRazorpayGateway } from "./razorpay";

export interface ReconcileSummary {
  ordersChecked: number;
  confirmedCount: number;
  refundQueuedCount: number;
  failedRecordedCount: number;
  refundsRetried: number;
  refundsProcessed: number;
  errors: Array<{ id: string; message: string }>;
  ranAt: string;
}

/**
 * Checks pending (and recently expired/cancelled/failed) bookings with a Razorpay order ID
 * against Razorpay's API in case a webhook was missed, and retries pending/failed refunds.
 */
export async function reconcilePendingOrders(options: {
  actorId?: string | null;
  gateway?: RazorpayGateway;
  db?: PrismaClient;
} = {}): Promise<ReconcileSummary> {
  const db = options.db ?? prisma;
  const gateway = options.gateway ?? liveRazorpayGateway;

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const candidates = await db.booking.findMany({
    where: {
      razorpayOrderId: { not: null },
      OR: [
        { status: "PENDING" },
        {
          status: { in: ["EXPIRED", "CANCELLED", "FAILED"] },
          updatedAt: { gte: since },
        },
      ],
    },
    orderBy: { updatedAt: "asc" },
    take: 50,
    select: { id: true, razorpayOrderId: true, status: true },
  });

  const summary: ReconcileSummary = {
    ordersChecked: 0,
    confirmedCount: 0,
    refundQueuedCount: 0,
    failedRecordedCount: 0,
    refundsRetried: 0,
    refundsProcessed: 0,
    errors: [],
    ranAt: new Date().toISOString(),
  };

  for (const booking of candidates) {
    const orderId = booking.razorpayOrderId;
    if (!orderId) continue;
    summary.ordersChecked++;

    try {
      const payments = await gateway.fetchOrderPayments(orderId);
      for (const p of payments) {
        if (p.status === "captured") {
          const res = await confirmPayment({
            orderId: p.order_id || orderId,
            paymentId: p.id,
            amountPaise: p.amount,
            currency: p.currency,
            status: p.status,
            source: "RECONCILE",
            rawPayload: {
              id: p.id,
              order_id: p.order_id,
              amount: p.amount,
              currency: p.currency,
              status: p.status,
            },
            gateway,
            db,
          });
          if (
            res.outcome === "CONFIRMED" ||
            res.outcome === "LATE_PAYMENT_CONFIRMED"
          ) {
            summary.confirmedCount++;
          } else if (
            res.outcome === "DUPLICATE_PAYMENT_REFUND_QUEUED" ||
            res.outcome === "LATE_PAYMENT_REFUND_REQUIRED" ||
            res.outcome === "AMOUNT_MISMATCH"
          ) {
            summary.refundQueuedCount++;
          }
        } else if (p.status === "failed") {
          await recordPaymentFailed({
            orderId: p.order_id || orderId,
            paymentId: p.id,
            amountPaise: p.amount,
            currency: p.currency,
            source: "RECONCILE",
            rawPayload: {
              id: p.id,
              order_id: p.order_id,
              amount: p.amount,
              currency: p.currency,
              status: p.status,
              error_description: p.error_description ?? null,
            },
            db,
          });
          summary.failedRecordedCount++;
        }
      }
    } catch (err) {
      summary.errors.push({
        id: booking.id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Retry any PENDING / FAILED refunds
  const pendingRefunds = await db.refund.findMany({
    where: { status: { in: ["PENDING", "FAILED"] } },
    orderBy: { createdAt: "asc" },
    take: 25,
    select: { id: true },
  });

  for (const r of pendingRefunds) {
    summary.refundsRetried++;
    const res = await processRefundById(r.id, {
      gateway,
      db,
      actorId: options.actorId ?? null,
    });
    if (res.status === "PROCESSED") {
      summary.refundsProcessed++;
    } else if (!res.ok) {
      summary.errors.push({ id: r.id, message: res.error ?? "Refund retry failed" });
    }
  }

  await db.auditLog.create({
    data: {
      actorId: options.actorId ?? null,
      action: "RECONCILE_RUN",
      metadata: {
        ordersChecked: summary.ordersChecked,
        confirmedCount: summary.confirmedCount,
        refundQueuedCount: summary.refundQueuedCount,
        refundsRetried: summary.refundsRetried,
        refundsProcessed: summary.refundsProcessed,
        errorCount: summary.errors.length,
      },
    },
  });

  return summary;
}
