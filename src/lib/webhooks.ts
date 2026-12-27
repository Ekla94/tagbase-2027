import crypto from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "./db";
import {
  confirmPayment,
  handleRefundWebhook,
  recordPaymentFailed,
} from "./payments";
import { RazorpayGateway, liveRazorpayGateway, verifyWebhookSignature } from "./razorpay";

const STALE_RECEIVED_MINUTES = 2;

export interface RazorpayWebhookPayload {
  event?: string;
  payload?: {
    payment?: {
      entity?: {
        id?: string;
        order_id?: string;
        amount?: number;
        currency?: string;
        status?: string;
        error_description?: string | null;
      };
    };
    order?: {
      entity?: {
        id?: string;
        amount?: number;
        currency?: string;
        status?: string;
      };
    };
    refund?: {
      entity?: {
        id?: string;
        payment_id?: string;
        amount?: number;
        status?: string;
        notes?: Record<string, string>;
      };
    };
  };
}

export interface ProcessWebhookResult {
  httpStatus: number;
  body: Record<string, unknown>;
}

/**
 * Verifies raw-body HMAC signature, deduplicates webhook_events (PROCESSED / IGNORED),
 * allows retries for FAILED and stale RECEIVED (>2 min, crash recovery),
 * and returns non-2xx on failure so Razorpay retries.
 */
export async function processRazorpayWebhook(params: {
  rawBody: string;
  signature: string;
  eventIdHeader?: string | null;
  webhookSecret?: string;
  gateway?: RazorpayGateway;
  db?: PrismaClient;
}): Promise<ProcessWebhookResult> {
  const db = params.db ?? prisma;
  const gateway = params.gateway ?? liveRazorpayGateway;

  if (
    !verifyWebhookSignature({
      rawBody: params.rawBody,
      signature: params.signature,
      webhookSecret: params.webhookSecret,
    })
  ) {
    return {
      httpStatus: 400,
      body: { error: "Invalid webhook signature." },
    };
  }

  let parsed: RazorpayWebhookPayload;
  try {
    parsed = JSON.parse(params.rawBody) as RazorpayWebhookPayload;
  } catch {
    return {
      httpStatus: 400,
      body: { error: "Invalid JSON payload." },
    };
  }

  const eventType = parsed.event ?? "unknown";
  const eventId =
    params.eventIdHeader?.trim() ||
    `sha256:${crypto.createHash("sha256").update(params.rawBody, "utf8").digest("hex")}`;

  // Claim webhook_events row atomically:
  // - New event -> INSERT RECEIVED
  // - Existing PROCESSED / IGNORED -> deduplicate (return 200)
  // - Existing FAILED -> retry (attempts + 1, RECEIVED)
  // - Existing RECEIVED older than STALE_RECEIVED_MINUTES -> crash recovery retry!
  // - Existing fresh RECEIVED -> return 503 so Razorpay retries if the first worker dies
  const claim = await db.$transaction(async (tx) => {
    const existingRows = await tx.$queryRaw<
      Array<{
        id: string;
        status: string;
        received_at: Date;
        is_stale: boolean;
      }>
    >`
      SELECT
        "id",
        "status"::TEXT AS status,
        "received_at",
        ("received_at" <= NOW() - make_interval(mins => ${STALE_RECEIVED_MINUTES}::int)) AS is_stale
      FROM "webhook_events"
      WHERE "event_id" = ${eventId}
      FOR UPDATE
    `;

    const existing = existingRows[0];
    if (!existing) {
      const inserted = await tx.webhookEvent.create({
        data: {
          eventId,
          eventType,
          payload: parsed as Prisma.InputJsonValue,
          status: "RECEIVED",
          attempts: 1,
        },
      });
      return { action: "PROCESS" as const, rowId: inserted.id };
    }

    if (existing.status === "PROCESSED" || existing.status === "IGNORED") {
      return { action: "DUPLICATE" as const, status: existing.status };
    }

    if (existing.status === "FAILED" || (existing.status === "RECEIVED" && existing.is_stale)) {
      await tx.$executeRaw`
        UPDATE "webhook_events"
        SET "status" = 'RECEIVED',
            "attempts" = "attempts" + 1,
            "error" = NULL,
            "received_at" = NOW()
        WHERE "id" = ${existing.id}
      `;
      return { action: "PROCESS" as const, rowId: existing.id };
    }

    return { action: "IN_FLIGHT" as const };
  });

  if (claim.action === "DUPLICATE") {
    return {
      httpStatus: 200,
      body: { ok: true, deduplicated: true, status: claim.status, eventId },
    };
  }

  if (claim.action === "IN_FLIGHT") {
    return {
      httpStatus: 503,
      body: { error: "Webhook event is currently being processed; please retry." },
    };
  }

  try {
    let outcome: string = "IGNORED";

    switch (eventType) {
      case "payment.captured": {
        const pay = parsed.payload?.payment?.entity;
        if (!pay?.id || !pay?.order_id) {
          throw new Error("Missing payment id or order_id in payment.captured payload.");
        }
        const res = await confirmPayment({
          orderId: pay.order_id,
          paymentId: pay.id,
          amountPaise: Number(pay.amount),
          currency: String(pay.currency ?? "INR"),
          status: String(pay.status ?? "captured"),
          source: "WEBHOOK",
          rawPayload: parsed as Prisma.InputJsonValue,
          gateway,
          db,
        });
        outcome = res.outcome;
        break;
      }

      case "order.paid": {
        const ord = parsed.payload?.order?.entity;
        const pay = parsed.payload?.payment?.entity;
        if (!ord?.id || !pay?.id) {
          throw new Error("Missing order or payment entity in order.paid payload.");
        }
        const res = await confirmPayment({
          orderId: ord.id,
          paymentId: pay.id,
          amountPaise: Number(pay.amount ?? ord.amount),
          currency: String(pay.currency ?? ord.currency ?? "INR"),
          status: String(pay.status ?? "captured"),
          source: "WEBHOOK",
          rawPayload: parsed as Prisma.InputJsonValue,
          gateway,
          db,
        });
        outcome = res.outcome;
        break;
      }

      case "payment.failed": {
        const pay = parsed.payload?.payment?.entity;
        if (!pay?.id || !pay?.order_id) {
          throw new Error("Missing payment id or order_id in payment.failed payload.");
        }
        const res = await recordPaymentFailed({
          orderId: pay.order_id,
          paymentId: pay.id,
          amountPaise: Number(pay.amount ?? 0),
          currency: String(pay.currency ?? "INR"),
          source: "WEBHOOK",
          rawPayload: parsed as Prisma.InputJsonValue,
          db,
        });
        outcome = res.recorded ? "FAILED_RECORDED" : "IGNORED";
        break;
      }

      case "refund.processed": {
        const ref = parsed.payload?.refund?.entity;
        if (!ref?.id || !ref?.payment_id) {
          throw new Error("Missing refund entity fields in refund.processed payload.");
        }
        const res = await handleRefundWebhook({
          razorpayRefundId: ref.id,
          razorpayPaymentId: ref.payment_id,
          status: "PROCESSED",
          db,
        });
        outcome = res.updated ? "REFUND_PROCESSED" : "IGNORED";
        break;
      }

      case "refund.failed": {
        const ref = parsed.payload?.refund?.entity;
        if (!ref?.id || !ref?.payment_id) {
          throw new Error("Missing refund entity fields in refund.failed payload.");
        }
        const res = await handleRefundWebhook({
          razorpayRefundId: ref.id,
          razorpayPaymentId: ref.payment_id,
          status: "FAILED",
          rawError: "Razorpay webhook reported refund.failed",
          db,
        });
        outcome = res.updated ? "REFUND_FAILED_RECORDED" : "IGNORED";
        break;
      }

      default:
        outcome = "IGNORED";
    }

    const finalStatus = outcome === "IGNORED" ? "IGNORED" : "PROCESSED";
    await db.webhookEvent.update({
      where: { id: claim.rowId },
      data: {
        status: finalStatus,
        error: null,
        processedAt: new Date(),
      },
    });

    return {
      httpStatus: 200,
      body: { ok: true, eventId, eventType, status: finalStatus, outcome },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db.webhookEvent.update({
      where: { id: claim.rowId },
      data: {
        status: "FAILED",
        error: message.slice(0, 500),
      },
    });

    // Return non-2xx so Razorpay retries the webhook!
    return {
      httpStatus: 500,
      body: { error: "Webhook processing failed; retry scheduled.", eventId },
    };
  }
}
