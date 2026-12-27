import {
  BookingStatus,
  PaymentSource,
  PaymentStatus,
  Prisma,
  PrismaClient,
  RefundReason,
  Role,
} from "@prisma/client";
import { TICKET_CURRENCY, TICKET_PRICE_PAISE } from "./constants";
import { prisma } from "./db";
import {
  RazorpayGateway,
  liveRazorpayGateway,
} from "./razorpay";
import { generateTicketToken } from "./tickets";

export interface ConfirmPaymentInput {
  orderId: string;
  paymentId: string;
  amountPaise: number;
  currency: string;
  status: string;
  source: PaymentSource;
  rawPayload?: Prisma.InputJsonValue;
  gateway?: RazorpayGateway;
  db?: PrismaClient;
  autoRefund?: boolean;
}

export type ConfirmPaymentOutcome =
  | "CONFIRMED"
  | "LATE_PAYMENT_CONFIRMED"
  | "ALREADY_CONFIRMED"
  | "NOT_CAPTURED"
  | "BOOKING_NOT_FOUND"
  | "AMOUNT_MISMATCH"
  | "ORDER_MISMATCH"
  | "DUPLICATE_PAYMENT_REFUND_QUEUED"
  | "LATE_PAYMENT_REFUND_REQUIRED";

export interface ConfirmPaymentResult {
  outcome: ConfirmPaymentOutcome;
  bookingId?: string;
  bookingStatus?: BookingStatus;
  paymentRecordId?: string;
  refundId?: string;
  cancelledNewerPendingBookingId?: string;
  message: string;
}

export interface EnsureOrderResult {
  ok: true;
  orderId: string;
  reused: boolean;
  amountPaise: number;
  currency: string;
  bookingCode: string;
  holdExpiresAt: string;
}

export type EnsureOrderError = {
  ok: false;
  status: number;
  code: string;
  message: string;
};

/**
 * Creates (or safely reuses) a Razorpay order for a committed PENDING booking.
 * Always hardcodes TICKET_PRICE_PAISE (19900) INR — never accepts client amount.
 */
export async function ensureOrderForBooking(params: {
  bookingId: string;
  userId: string;
  gateway?: RazorpayGateway;
  db?: PrismaClient;
}): Promise<EnsureOrderResult | EnsureOrderError> {
  const db = params.db ?? prisma;
  const gateway = params.gateway ?? liveRazorpayGateway;

  // Step 1: Read & validate booking ownership/state inside a short locked transaction
  const check = await db.$transaction(async (tx) => {
    const userRows = await tx.$queryRaw<Array<{ id: string; role: Role }>>`
      SELECT "id", "role" FROM "users" WHERE "id" = ${params.userId} FOR UPDATE
    `;
    const user = userRows[0];
    if (!user || user.role === Role.DEMO_ORGANIZER) {
      return {
        ok: false as const,
        status: 403,
        code: "FORBIDDEN",
        message: "View-only demo organizer accounts cannot create payment orders.",
      };
    }

    const bookingRows = await tx.$queryRaw<
      Array<{
        id: string;
        user_id: string;
        booking_code: string;
        status: BookingStatus;
        amount_paise: number;
        razorpay_order_id: string | null;
        hold_expires_at: Date;
        is_expired: boolean;
      }>
    >`
      SELECT
        "id", "user_id", "booking_code", "status", "amount_paise",
        "razorpay_order_id", "hold_expires_at",
        ("hold_expires_at" <= NOW()) AS is_expired
      FROM "bookings"
      WHERE "id" = ${params.bookingId}
      ORDER BY "id" ASC
      FOR UPDATE
    `;
    const b = bookingRows[0];
    if (!b) {
      return {
        ok: false as const,
        status: 404,
        code: "NOT_FOUND",
        message: "Booking not found.",
      };
    }
    if (b.user_id !== params.userId) {
      return {
        ok: false as const,
        status: 403,
        code: "FORBIDDEN",
        message: "You can only pay for your own booking.",
      };
    }
    if (b.status !== "PENDING") {
      return {
        ok: false as const,
        status: 409,
        code: "INVALID_STATE",
        message: `Booking is ${b.status} and cannot accept a new order.`,
      };
    }
    if (b.is_expired) {
      return {
        ok: false as const,
        status: 409,
        code: "HOLD_EXPIRED",
        message: "Your 5-minute seat hold has expired. Please reserve a seat again.",
      };
    }

    return {
      ok: true as const,
      booking: b,
    };
  });

  if (!check.ok) return check;

  // Safe reuse if order was already created for this booking
  if (check.booking.razorpay_order_id) {
    return {
      ok: true,
      orderId: check.booking.razorpay_order_id,
      reused: true,
      amountPaise: TICKET_PRICE_PAISE,
      currency: TICKET_CURRENCY,
      bookingCode: check.booking.booking_code,
      holdExpiresAt: check.booking.hold_expires_at.toISOString(),
    };
  }

  // Step 2: Call Razorpay OUTSIDE any DB lock/transaction!
  const order = await gateway.createOrder({
    receipt: check.booking.booking_code,
    notes: {
      bookingId: check.booking.id,
      bookingCode: check.booking.booking_code,
      event: "tagbase-2027",
    },
  });

  if (order.amount !== TICKET_PRICE_PAISE || order.currency !== TICKET_CURRENCY) {
    throw new Error("Razorpay returned unexpected order amount or currency.");
  }

  // Step 3: Persist order ID safely (if a concurrent tab already saved one, keep the first)
  const persisted = await db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<
      Array<{ razorpay_order_id: string | null; status: BookingStatus }>
    >`
      SELECT "razorpay_order_id", "status"
      FROM "bookings"
      WHERE "id" = ${check.booking.id}
      FOR UPDATE
    `;
    const current = rows[0];
    if (!current) {
      throw new Error("Booking vanished while saving Razorpay order.");
    }
    if (current.razorpay_order_id) {
      return current.razorpay_order_id;
    }

    await tx.$executeRaw`
      UPDATE "bookings"
      SET "razorpay_order_id" = ${order.id},
          "updated_at" = NOW()
      WHERE "id" = ${check.booking.id}
    `;

    await tx.payment.create({
      data: {
        bookingId: check.booking.id,
        razorpayOrderId: order.id,
        amountPaise: TICKET_PRICE_PAISE,
        currency: TICKET_CURRENCY,
        status: PaymentStatus.CREATED,
        source: PaymentSource.ORDER,
        rawPayload: { orderId: order.id, status: order.status },
      },
    });

    return order.id;
  });

  return {
    ok: true,
    orderId: persisted,
    reused: persisted !== order.id,
    amountPaise: TICKET_PRICE_PAISE,
    currency: TICKET_CURRENCY,
    bookingCode: check.booking.booking_code,
    holdExpiresAt: check.booking.hold_expires_at.toISOString(),
  };
}

/**
 * Helper: upserts a Payment row by unique razorpayPaymentId inside a transaction.
 */
async function upsertPaymentRecord(
  tx: Prisma.TransactionClient,
  params: {
    bookingId: string;
    orderId: string;
    paymentId: string;
    amountPaise: number;
    currency: string;
    status: PaymentStatus;
    source: PaymentSource;
    mismatchReason?: string | null;
    rawPayload?: Prisma.InputJsonValue;
  }
) {
  const existing = await tx.payment.findUnique({
    where: { razorpayPaymentId: params.paymentId },
  });

  if (existing) {
    // Never downgrade a CAPTURED payment back to FAILED/AUTHORIZED/CREATED.
    const nextStatus: PaymentStatus =
      existing.status === "CAPTURED" ? "CAPTURED" : params.status;
    return tx.payment.update({
      where: { id: existing.id },
      data: {
        status: nextStatus,
        mismatchReason: params.mismatchReason ?? existing.mismatchReason,
        rawPayload: params.rawPayload ?? existing.rawPayload ?? Prisma.JsonNull,
      },
    });
  }

  return tx.payment.create({
    data: {
      bookingId: params.bookingId,
      razorpayOrderId: params.orderId,
      razorpayPaymentId: params.paymentId,
      amountPaise: params.amountPaise,
      currency: params.currency,
      status: params.status,
      source: params.source,
      mismatchReason: params.mismatchReason ?? null,
      rawPayload: params.rawPayload ?? Prisma.JsonNull,
    },
  });
}

/**
 * Helper: idempotently creates a Refund record for a captured payment.
 */
async function ensureRefundRecord(
  tx: Prisma.TransactionClient,
  params: {
    bookingId: string;
    paymentId: string;
    amountPaise: number;
    reason: RefundReason;
  }
) {
  const idempotencyKey = `refund:${params.paymentId}`;
  const existing = await tx.refund.findUnique({
    where: { paymentId: params.paymentId },
  });
  if (existing) return existing;

  return tx.refund.create({
    data: {
      bookingId: params.bookingId,
      paymentId: params.paymentId,
      idempotencyKey,
      amountPaise: params.amountPaise,
      status: "PENDING",
      reason: params.reason,
    },
  });
}

/**
 * Processes a PENDING or FAILED refund row idempotently against Razorpay (OUTSIDE DB locks).
 * Ensures any non-duplicate refund releases the seat and invalidates the ticket.
 */
export async function processRefundById(
  refundId: string,
  options: {
    gateway?: RazorpayGateway;
    db?: PrismaClient;
    actorId?: string | null;
  } = {}
): Promise<{
  ok: boolean;
  status: "PROCESSED" | "FAILED" | "SKIPPED" | "NOT_FOUND";
  razorpayRefundId?: string | null;
  error?: string;
}> {
  const db = options.db ?? prisma;
  const gateway = options.gateway ?? liveRazorpayGateway;

  // Claim refund & enforce seat-release / ticket-invalidation invariant in canonical order
  const claim = await db.$transaction(async (tx) => {
    const initial = await tx.refund.findUnique({
      where: { id: refundId },
      include: {
        booking: { select: { id: true, userId: true, seatId: true, status: true } },
        payment: { select: { id: true, razorpayPaymentId: true } },
      },
    });
    if (!initial) return { state: "NOT_FOUND" as const };
    if (initial.status === "PROCESSED") {
      return {
        state: "SKIPPED" as const,
        razorpayRefundId: initial.razorpayRefundId,
      };
    }

    // Lock in canonical order: users -> bookings -> seats
    await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${initial.booking.userId} FOR UPDATE`;
    const bookingRows = await tx.$queryRaw<
      Array<{ id: string; seat_id: string | null; status: BookingStatus }>
    >`
      SELECT "id", "seat_id", "status" FROM "bookings" WHERE "id" = ${initial.booking.id} FOR UPDATE
    `;
    const booking = bookingRows[0];

    // Re-read refund under lock
    const lockedRefundRows = await tx.$queryRaw<
      Array<{ id: string; status: string; razorpay_refund_id: string | null }>
    >`
      SELECT "id", "status", "razorpay_refund_id" FROM "refunds" WHERE "id" = ${refundId} FOR UPDATE
    `;
    const lockedRefund = lockedRefundRows[0];
    if (!lockedRefund || lockedRefund.status === "PROCESSED") {
      return {
        state: "SKIPPED" as const,
        razorpayRefundId: lockedRefund?.razorpay_refund_id ?? null,
      };
    }

    // Rule #3: any non-duplicate booking refund (REFUND_REQUIRED / REFUNDED) MUST release seat & kill ticket
    const shouldReleaseSeat =
      initial.reason !== "DUPLICATE_PAYMENT" &&
      booking &&
      (booking.status === "REFUND_REQUIRED" || booking.status === "REFUNDED" || initial.reason === "ORGANIZER_MANUAL");

    if (shouldReleaseSeat && booking) {
      if (booking.seat_id) {
        await tx.$queryRaw`
          SELECT "id" FROM "seats" WHERE "id" = ${booking.seat_id} FOR UPDATE
        `;
        await tx.$executeRaw`
          UPDATE "seats"
          SET "status" = 'AVAILABLE',
              "current_booking_id" = NULL,
              "hold_expires_at" = NULL,
              "updated_at" = NOW()
          WHERE "id" = ${booking.seat_id}
            AND "current_booking_id" = ${booking.id}
        `;
      }
      await tx.$executeRaw`
        UPDATE "bookings"
        SET "status" = CASE WHEN "status" = 'REFUNDED' THEN 'REFUNDED'::"BookingStatus" ELSE 'REFUND_REQUIRED'::"BookingStatus" END,
            "seat_id" = NULL,
            "ticket_token" = NULL,
            "ticket_issued_at" = NULL,
            "updated_at" = NOW()
        WHERE "id" = ${booking.id}
      `;
    }

    const updated = await tx.refund.update({
      where: { id: refundId },
      data: { attempts: { increment: 1 } },
    });

    return {
      state: "READY" as const,
      razorpayPaymentId: initial.payment.razorpayPaymentId,
      amountPaise: updated.amountPaise,
      idempotencyKey: updated.idempotencyKey,
      reason: updated.reason,
      bookingId: initial.booking.id,
      userId: initial.booking.userId,
    };
  });

  if (claim.state === "NOT_FOUND") {
    return { ok: false, status: "NOT_FOUND", error: "Refund not found." };
  }
  if (claim.state === "SKIPPED") {
    return {
      ok: true,
      status: "SKIPPED",
      razorpayRefundId: claim.razorpayRefundId,
    };
  }
  if (!claim.razorpayPaymentId) {
    await db.refund.update({
      where: { id: refundId },
      data: {
        status: "FAILED",
        lastError: "Missing razorpayPaymentId on payment record.",
      },
    });
    return {
      ok: false,
      status: "FAILED",
      error: "Missing razorpayPaymentId on payment record.",
    };
  }

  // Call Razorpay outside DB transaction
  try {
    const rzpRefund = await gateway.createRefund({
      paymentId: claim.razorpayPaymentId,
      amountPaise: claim.amountPaise,
      idempotencyKey: claim.idempotencyKey,
      notes: {
        bookingId: claim.bookingId,
        reason: claim.reason,
      },
    });

    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${claim.userId} FOR UPDATE`;
      const bookingRows = await tx.$queryRaw<
        Array<{ id: string; seat_id: string | null; status: BookingStatus }>
      >`
        SELECT "id", "seat_id", "status" FROM "bookings" WHERE "id" = ${claim.bookingId} FOR UPDATE
      `;
      const booking = bookingRows[0];

      await tx.refund.update({
        where: { id: refundId },
        data: {
          status: "PROCESSED",
          razorpayRefundId: rzpRefund.id,
          lastError: null,
        },
      });

      // Transition booking to REFUNDED (keeping seat cleared & ticket invalidated)
      if (booking && booking.status === "REFUND_REQUIRED") {
        if (booking.seat_id) {
          await tx.$queryRaw`SELECT "id" FROM "seats" WHERE "id" = ${booking.seat_id} FOR UPDATE`;
          await tx.$executeRaw`
            UPDATE "seats"
            SET "status" = 'AVAILABLE',
                "current_booking_id" = NULL,
                "hold_expires_at" = NULL,
                "updated_at" = NOW()
            WHERE "id" = ${booking.seat_id}
              AND "current_booking_id" = ${booking.id}
          `;
        }
        await tx.$executeRaw`
          UPDATE "bookings"
          SET "status" = 'REFUNDED',
              "seat_id" = NULL,
              "ticket_token" = NULL,
              "ticket_issued_at" = NULL,
              "updated_at" = NOW()
          WHERE "id" = ${booking.id}
        `;
      }

      await tx.auditLog.create({
        data: {
          actorId: options.actorId ?? null,
          bookingId: claim.bookingId,
          action: "REFUND_PROCESSED",
          metadata: {
            refundId,
            razorpayRefundId: rzpRefund.id,
            amountPaise: claim.amountPaise,
            reason: claim.reason,
          },
        },
      });
    });

    return {
      ok: true,
      status: "PROCESSED",
      razorpayRefundId: rzpRefund.id,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db.$transaction(async (tx) => {
      await tx.refund.update({
        where: { id: refundId },
        data: {
          status: "FAILED",
          lastError: message.slice(0, 500),
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: options.actorId ?? null,
          bookingId: claim.bookingId,
          action: "REFUND_FAILED",
          reason: message.slice(0, 250),
          metadata: { refundId },
        },
      });
    });
    return { ok: false, status: "FAILED", error: message };
  }
}

/**
 * Single idempotent payment confirmation function shared by:
 * - Browser checkout callback (/api/payments/verify)
 * - Razorpay webhooks (/api/webhooks/razorpay: payment.captured, order.paid)
 * - Organizer/cron reconciliation (/api/organizer/reconcile, /api/internal/reconcile)
 *
 * Canonical lock order: users -> bookings (id ASC) -> seats (id ASC).
 */
export async function confirmPayment(
  input: ConfirmPaymentInput
): Promise<ConfirmPaymentResult> {
  const db = input.db ?? prisma;
  const gateway = input.gateway ?? liveRazorpayGateway;
  const autoRefund = input.autoRefund ?? true;

  // Lookup booking by razorpayOrderId first (read-only) to find the userId to lock first.
  const bookingLookup = await db.booking.findUnique({
    where: { razorpayOrderId: input.orderId },
    select: { id: true, userId: true, eventId: true },
  });

  if (!bookingLookup) {
    return {
      outcome: "BOOKING_NOT_FOUND",
      message: `No booking found for order ${input.orderId}.`,
    };
  }

  // Only confirm captured payments
  if (input.status !== "captured") {
    return {
      outcome: "NOT_CAPTURED",
      bookingId: bookingLookup.id,
      message: `Payment status is ${input.status}, not captured.`,
    };
  }

  const txResult = await db.$transaction(
    async (tx): Promise<ConfirmPaymentResult & { refundToRunId?: string }> => {
      // 1. Lock user row first (canonical lock order)
      await tx.$queryRaw`
        SELECT "id" FROM "users" WHERE "id" = ${bookingLookup.userId} FOR UPDATE
      `;

      // 2. Lock ALL active bookings for this user + the target booking, ordered by id ASC
      const lockedBookings = await tx.$queryRaw<
        Array<{
          id: string;
          event_id: string;
          user_id: string;
          seat_id: string | null;
          original_seat_number: number;
          status: BookingStatus;
          amount_paise: number;
          razorpay_order_id: string | null;
          ticket_token: string | null;
          hold_expires_at: Date;
          is_expired: boolean;
        }>
      >`
        SELECT
          "id", "event_id", "user_id", "seat_id", "original_seat_number",
          "status", "amount_paise", "razorpay_order_id", "ticket_token",
          "hold_expires_at", ("hold_expires_at" <= NOW()) AS is_expired
        FROM "bookings"
        WHERE "user_id" = ${bookingLookup.userId}
          AND (
            "id" = ${bookingLookup.id}
            OR ("event_id" = ${bookingLookup.eventId} AND "status" IN ('PENDING', 'CONFIRMED'))
          )
        ORDER BY "id" ASC
        FOR UPDATE
      `;

      const target = lockedBookings.find((b) => b.id === bookingLookup.id);
      if (!target) {
        return {
          outcome: "BOOKING_NOT_FOUND",
          message: "Target booking not found under lock.",
        };
      }

      // Check order ID match strictly
      if (target.razorpay_order_id !== input.orderId) {
        const payRow = await upsertPaymentRecord(tx, {
          bookingId: target.id,
          orderId: input.orderId,
          paymentId: input.paymentId,
          amountPaise: input.amountPaise,
          currency: input.currency,
          status: "CAPTURED",
          source: input.source,
          mismatchReason: `ORDER_MISMATCH: expected ${target.razorpay_order_id}, got ${input.orderId}`,
          rawPayload: input.rawPayload,
        });
        return {
          outcome: "ORDER_MISMATCH",
          bookingId: target.id,
          bookingStatus: target.status,
          paymentRecordId: payRow.id,
          message: "Order ID mismatch.",
        };
      }

      // Check exact amount (19900 paise) and currency (INR)
      if (
        input.amountPaise !== TICKET_PRICE_PAISE ||
        input.currency !== TICKET_CURRENCY
      ) {
        const mismatchReason = `AMOUNT_OR_CURRENCY_MISMATCH: expected ${TICKET_PRICE_PAISE} ${TICKET_CURRENCY}, got ${input.amountPaise} ${input.currency}`;
        const payRow = await upsertPaymentRecord(tx, {
          bookingId: target.id,
          orderId: input.orderId,
          paymentId: input.paymentId,
          amountPaise: input.amountPaise,
          currency: input.currency,
          status: "CAPTURED",
          source: input.source,
          mismatchReason,
          rawPayload: input.rawPayload,
        });
        const refundRow = await ensureRefundRecord(tx, {
          bookingId: target.id,
          paymentId: payRow.id,
          amountPaise: input.amountPaise,
          reason: RefundReason.OVERPAYMENT,
        });
        await tx.auditLog.create({
          data: {
            bookingId: target.id,
            action: "PAYMENT_AMOUNT_MISMATCH",
            reason: mismatchReason,
            metadata: { paymentId: input.paymentId, refundId: refundRow.id },
          },
        });
        return {
          outcome: "AMOUNT_MISMATCH",
          bookingId: target.id,
          bookingStatus: target.status,
          paymentRecordId: payRow.id,
          refundId: refundRow.id,
          refundToRunId: refundRow.id,
          message: mismatchReason,
        };
      }

      // Check if this exact razorpayPaymentId was already recorded as CAPTURED
      const existingSamePayment = await tx.payment.findUnique({
        where: { razorpayPaymentId: input.paymentId },
      });
      if (existingSamePayment && existingSamePayment.status === "CAPTURED") {
        // Idempotent replay of the exact same payment!
        if (target.status === "CONFIRMED") {
          return {
            outcome: "ALREADY_CONFIRMED",
            bookingId: target.id,
            bookingStatus: target.status,
            paymentRecordId: existingSamePayment.id,
            message: "Payment already confirmed (idempotent replay).",
          };
        }
        const existingRefund = await tx.refund.findUnique({
          where: { paymentId: existingSamePayment.id },
        });
        if (existingRefund) {
          return {
            outcome:
              target.status === "REFUND_REQUIRED" || target.status === "REFUNDED"
                ? "LATE_PAYMENT_REFUND_REQUIRED"
                : "DUPLICATE_PAYMENT_REFUND_QUEUED",
            bookingId: target.id,
            bookingStatus: target.status,
            paymentRecordId: existingSamePayment.id,
            refundId: existingRefund.id,
            refundToRunId:
              existingRefund.status !== "PROCESSED"
                ? existingRefund.id
                : undefined,
            message: "Refund already queued for this payment.",
          };
        }
      }

      // Record captured payment now
      const payRow = await upsertPaymentRecord(tx, {
        bookingId: target.id,
        orderId: input.orderId,
        paymentId: input.paymentId,
        amountPaise: input.amountPaise,
        currency: input.currency,
        status: "CAPTURED",
        source: input.source,
        rawPayload: input.rawPayload,
      });

      // Duplicate payment on an already CONFIRMED target booking -> refund extra payment, keep CONFIRMED!
      if (target.status === "CONFIRMED") {
        const refundRow = await ensureRefundRecord(tx, {
          bookingId: target.id,
          paymentId: payRow.id,
          amountPaise: input.amountPaise,
          reason: RefundReason.DUPLICATE_PAYMENT,
        });
        await tx.auditLog.create({
          data: {
            bookingId: target.id,
            action: "DUPLICATE_PAYMENT_REFUND_QUEUED",
            metadata: {
              razorpayPaymentId: input.paymentId,
              refundId: refundRow.id,
              source: input.source,
            },
          },
        });
        return {
          outcome: "DUPLICATE_PAYMENT_REFUND_QUEUED",
          bookingId: target.id,
          bookingStatus: "CONFIRMED",
          paymentRecordId: payRow.id,
          refundId: refundRow.id,
          refundToRunId: refundRow.id,
          message: "Duplicate payment detected; automatic refund queued.",
        };
      }

      // Check OTHER active bookings for this same user (Rule #1 — never break uniq_active_booking_per_user!)
      const otherConfirmed = lockedBookings.find(
        (b) => b.id !== target.id && b.status === "CONFIRMED"
      );
      if (otherConfirmed) {
        // User already holds a CONFIRMED ticket -> refund this late/duplicate payment!
        const refundRow = await ensureRefundRecord(tx, {
          bookingId: target.id,
          paymentId: payRow.id,
          amountPaise: input.amountPaise,
          reason: RefundReason.DUPLICATE_PAYMENT,
        });

        // If target was somehow still holding a seat/token, release it safely
        if (target.seat_id) {
          await tx.$queryRaw`SELECT "id" FROM "seats" WHERE "id" = ${target.seat_id} FOR UPDATE`;
          await tx.$executeRaw`
            UPDATE "seats"
            SET "status" = 'AVAILABLE',
                "current_booking_id" = NULL,
                "hold_expires_at" = NULL,
                "updated_at" = NOW()
            WHERE "id" = ${target.seat_id}
              AND "current_booking_id" = ${target.id}
          `;
        }

        const nextTargetStatus: BookingStatus =
          target.status === "PENDING" ? "REFUND_REQUIRED" : target.status;

        await tx.$executeRaw`
          UPDATE "bookings"
          SET "status" = ${nextTargetStatus}::"BookingStatus",
              "seat_id" = NULL,
              "ticket_token" = NULL,
              "ticket_issued_at" = NULL,
              "updated_at" = NOW()
          WHERE "id" = ${target.id}
        `;

        await tx.auditLog.create({
          data: {
            bookingId: target.id,
            action: "LATE_PAYMENT_USER_ALREADY_CONFIRMED_REFUND",
            metadata: {
              confirmedBookingId: otherConfirmed.id,
              refundId: refundRow.id,
              razorpayPaymentId: input.paymentId,
            },
          },
        });

        return {
          outcome: "DUPLICATE_PAYMENT_REFUND_QUEUED",
          bookingId: target.id,
          bookingStatus: nextTargetStatus,
          paymentRecordId: payRow.id,
          refundId: refundRow.id,
          refundToRunId: refundRow.id,
          message:
            "User already has a confirmed ticket. Automatic refund queued for this payment.",
        };
      }

      // Check if user has a newer unpaid PENDING booking (Rule #1 safe rule):
      // Cancel the newer unpaid PENDING booking (releasing its seat) so we can confirm this PAID booking!
      // If that cancelled newer booking's order gets paid later, `otherConfirmed` above will auto-refund it.
      const otherPending = lockedBookings.filter(
        (b) => b.id !== target.id && b.status === "PENDING"
      );
      let cancelledNewerPendingBookingId: string | undefined;

      // Gather all known seat IDs to lock in canonical id ASC order
      const knownSeatIds = Array.from(
        new Set(
          [target.seat_id, ...otherPending.map((b) => b.seat_id)].filter(
            (id): id is string => Boolean(id)
          )
        )
      ).sort();

      const lockedSeatRows =
        knownSeatIds.length > 0
          ? await tx.$queryRaw<
              Array<{
                id: string;
                status: string;
                current_booking_id: string | null;
                seat_number: number;
                label: string;
              }>
            >`
              SELECT "id", "status", "current_booking_id", "seat_number", "label"
              FROM "seats"
              WHERE "id" = ANY(${knownSeatIds}::text[])
              ORDER BY "id" ASC
              FOR UPDATE
            `
          : [];
      const lockedSeatMap = new Map(lockedSeatRows.map((s) => [s.id, s]));

      for (const newer of otherPending) {
        cancelledNewerPendingBookingId = newer.id;
        if (newer.seat_id) {
          const ns = lockedSeatMap.get(newer.seat_id);
          if (ns && ns.current_booking_id === newer.id && ns.status === "HELD") {
            await tx.$executeRaw`
              UPDATE "seats"
              SET "status" = 'AVAILABLE',
                  "current_booking_id" = NULL,
                  "hold_expires_at" = NULL,
                  "updated_at" = NOW()
              WHERE "id" = ${newer.seat_id}
            `;
            ns.status = "AVAILABLE";
            ns.current_booking_id = null;
          }
        }
        await tx.$executeRaw`
          UPDATE "bookings"
          SET "status" = 'CANCELLED',
              "seat_id" = NULL,
              "ticket_token" = NULL,
              "ticket_issued_at" = NULL,
              "updated_at" = NOW()
          WHERE "id" = ${newer.id}
        `;
        await tx.auditLog.create({
          data: {
            bookingId: newer.id,
            action: "CANCELLED_FOR_LATE_PAYMENT",
            reason: `Superseded by captured payment on booking ${target.id}`,
            metadata: { paidBookingId: target.id, razorpayPaymentId: input.paymentId },
          },
        });
      }

      // Now assign/confirm a seat for `target`
      const isLate =
        target.status !== "PENDING" || target.is_expired;

      let chosenSeatId: string | null = null;
      if (target.seat_id) {
        const ownSeat = lockedSeatMap.get(target.seat_id);
        if (
          ownSeat &&
          ownSeat.status === "HELD" &&
          ownSeat.current_booking_id === target.id
        ) {
          chosenSeatId = ownSeat.id;
        }
      }

      // If target has no currently held seat (EXPIRED / CANCELLED / FAILED / reassigned),
      // try to grab an AVAILABLE seat (preferring original_seat_number, else lowest AVAILABLE).
      if (!chosenSeatId) {
        // Check if any seat we already locked was just freed above
        const justFreed = lockedSeatRows
          .filter((s) => s.status === "AVAILABLE")
          .sort((a, b) => a.seat_number - b.seat_number)[0];

        if (justFreed) {
          chosenSeatId = justFreed.id;
        } else {
          const freeRows = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id"
            FROM "seats"
            WHERE "event_id" = ${target.event_id}
              AND "status" = 'AVAILABLE'
            ORDER BY
              CASE WHEN "seat_number" = ${target.original_seat_number} THEN 0 ELSE 1 END,
              "seat_number" ASC
            LIMIT 1
            FOR UPDATE SKIP LOCKED
          `;
          chosenSeatId = freeRows[0]?.id ?? null;
        }
      }

      // No free seat available (sold out) -> REFUND_REQUIRED (Rule #3: clear seat & kill ticket!)
      if (!chosenSeatId) {
        await tx.$executeRaw`
          UPDATE "bookings"
          SET "status" = 'REFUND_REQUIRED',
              "seat_id" = NULL,
              "ticket_token" = NULL,
              "ticket_issued_at" = NULL,
              "updated_at" = NOW()
          WHERE "id" = ${target.id}
        `;
        const refundRow = await ensureRefundRecord(tx, {
          bookingId: target.id,
          paymentId: payRow.id,
          amountPaise: input.amountPaise,
          reason: RefundReason.LATE_PAYMENT_SOLD_OUT,
        });
        await tx.auditLog.create({
          data: {
            bookingId: target.id,
            action: "LATE_PAYMENT_REFUND_REQUIRED",
            reason: "No free seat available when late payment was captured.",
            metadata: {
              refundId: refundRow.id,
              razorpayPaymentId: input.paymentId,
              source: input.source,
            },
          },
        });
        return {
          outcome: "LATE_PAYMENT_REFUND_REQUIRED",
          bookingId: target.id,
          bookingStatus: "REFUND_REQUIRED",
          paymentRecordId: payRow.id,
          refundId: refundRow.id,
          refundToRunId: refundRow.id,
          cancelledNewerPendingBookingId,
          message:
            "Payment arrived after hold expiry and no seats remain. Automatic refund queued.",
        };
      }

      // Confirm seat + booking + issue random signed-ready ticket token (NO personal data!)
      const ticketToken = target.ticket_token ?? generateTicketToken();

      await tx.$executeRaw`
        UPDATE "seats"
        SET "status" = 'CONFIRMED',
            "current_booking_id" = ${target.id},
            "hold_expires_at" = NULL,
            "updated_at" = NOW()
        WHERE "id" = ${chosenSeatId}
      `;

      await tx.$executeRaw`
        UPDATE "bookings"
        SET "status" = 'CONFIRMED',
            "seat_id" = ${chosenSeatId},
            "ticket_token" = ${ticketToken},
            "ticket_issued_at" = COALESCE("ticket_issued_at", NOW()),
            "updated_at" = NOW()
        WHERE "id" = ${target.id}
      `;

      await tx.auditLog.create({
        data: {
          bookingId: target.id,
          action: isLate ? "LATE_PAYMENT_REASSIGNED" : "PAYMENT_CONFIRMED",
          metadata: {
            seatId: chosenSeatId,
            razorpayPaymentId: input.paymentId,
            source: input.source,
            cancelledNewerPendingBookingId: cancelledNewerPendingBookingId ?? null,
          },
        },
      });

      return {
        outcome: isLate ? "LATE_PAYMENT_CONFIRMED" : "CONFIRMED",
        bookingId: target.id,
        bookingStatus: "CONFIRMED",
        paymentRecordId: payRow.id,
        cancelledNewerPendingBookingId,
        message: isLate
          ? "Late payment verified and reassigned to an available seat."
          : "Payment verified and ticket confirmed.",
      };
    },
    { maxWait: 10000, timeout: 15000 }
  );

  // Trigger Razorpay refund OUTSIDE the DB transaction
  if (autoRefund && txResult.refundToRunId) {
    await processRefundById(txResult.refundToRunId, { gateway, db });
  }

  return {
    outcome: txResult.outcome,
    bookingId: txResult.bookingId,
    bookingStatus: txResult.bookingStatus,
    paymentRecordId: txResult.paymentRecordId,
    refundId: txResult.refundId,
    cancelledNewerPendingBookingId: txResult.cancelledNewerPendingBookingId,
    message: txResult.message,
  };
}

/**
 * Records a failed payment attempt WITHOUT downgrading CONFIRMED bookings
 * and WITHOUT releasing a PENDING hold (keeps it usable until holdExpiresAt).
 */
export async function recordPaymentFailed(params: {
  orderId: string;
  paymentId: string;
  amountPaise: number;
  currency: string;
  source: PaymentSource;
  rawPayload?: Prisma.InputJsonValue;
  db?: PrismaClient;
}): Promise<{ recorded: boolean; bookingId?: string }> {
  const db = params.db ?? prisma;
  const booking = await db.booking.findUnique({
    where: { razorpayOrderId: params.orderId },
    select: { id: true, status: true },
  });
  if (!booking) return { recorded: false };

  await db.$transaction(async (tx) => {
    await upsertPaymentRecord(tx, {
      bookingId: booking.id,
      orderId: params.orderId,
      paymentId: params.paymentId,
      amountPaise: params.amountPaise,
      currency: params.currency,
      status: "FAILED",
      source: params.source,
      rawPayload: params.rawPayload,
    });
    await tx.auditLog.create({
      data: {
        bookingId: booking.id,
        action: "PAYMENT_FAILED_RECORDED",
        metadata: {
          razorpayPaymentId: params.paymentId,
          bookingStatusUnchanged: booking.status,
          source: params.source,
        },
      },
    });
  });

  return { recorded: true, bookingId: booking.id };
}

/**
 * Handles refund.processed / refund.failed webhooks idempotently.
 */
export async function handleRefundWebhook(params: {
  razorpayRefundId: string;
  razorpayPaymentId: string;
  status: "PROCESSED" | "FAILED";
  rawError?: string;
  db?: PrismaClient;
}): Promise<{ updated: boolean }> {
  const db = params.db ?? prisma;
  const payment = await db.payment.findUnique({
    where: { razorpayPaymentId: params.razorpayPaymentId },
    include: { refund: true, booking: true },
  });
  if (!payment?.refund) return { updated: false };

  const refundId = payment.refund.id;
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${payment.booking.userId} FOR UPDATE`;
    const bookingRows = await tx.$queryRaw<
      Array<{ id: string; seat_id: string | null; status: BookingStatus }>
    >`
      SELECT "id", "seat_id", "status" FROM "bookings" WHERE "id" = ${payment.bookingId} FOR UPDATE
    `;
    const booking = bookingRows[0];

    const lockedRefund = await tx.refund.findUnique({ where: { id: refundId } });
    if (!lockedRefund || lockedRefund.status === "PROCESSED") return;

    await tx.refund.update({
      where: { id: refundId },
      data: {
        status: params.status,
        razorpayRefundId: params.razorpayRefundId,
        lastError: params.status === "FAILED" ? (params.rawError ?? "Webhook reported refund failure").slice(0, 500) : null,
      },
    });

    if (params.status === "PROCESSED" && booking && booking.status === "REFUND_REQUIRED") {
      if (booking.seat_id) {
        await tx.$queryRaw`SELECT "id" FROM "seats" WHERE "id" = ${booking.seat_id} FOR UPDATE`;
        await tx.$executeRaw`
          UPDATE "seats"
          SET "status" = 'AVAILABLE',
              "current_booking_id" = NULL,
              "hold_expires_at" = NULL,
              "updated_at" = NOW()
          WHERE "id" = ${booking.seat_id}
            AND "current_booking_id" = ${booking.id}
        `;
      }
      await tx.$executeRaw`
        UPDATE "bookings"
        SET "status" = 'REFUNDED',
            "seat_id" = NULL,
            "ticket_token" = NULL,
            "ticket_issued_at" = NULL,
            "updated_at" = NOW()
        WHERE "id" = ${booking.id}
      `;
    }
  });

  return { updated: true };
}
