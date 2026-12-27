import crypto from "node:crypto";
import { BookingStatus, Prisma, PrismaClient, Role } from "@prisma/client";
import {
  EVENT_SLUG,
  HOLD_MINUTES,
  TICKET_PRICE_PAISE,
} from "./constants";
import { prisma } from "./db";
import { formatEmailForViewer } from "./permissions";
import { cleanupExpiredRateLimits } from "./rate-limit";

type DbClient = PrismaClient | Prisma.TransactionClient;

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no ambiguous 0/O/1/I

export function generateBookingCode(): string {
  const bytes = crypto.randomBytes(6);
  let code = "TB27-";
  for (let i = 0; i < 6; i++) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
}

export interface LiveSeatCounts {
  total: number;
  available: number;
  held: number;
  confirmed: number;
  serverTime: string;
}

export interface EventWithCounts {
  id: string;
  slug: string;
  name: string;
  description: string;
  startsAt: string;
  venue: string;
  pricePaise: number;
  totalSeats: number;
  holdMinutes: number;
  counts: LiveSeatCounts;
}

export async function getEventWithLiveCounts(
  eventSlug: string = EVENT_SLUG,
  db: DbClient = prisma
): Promise<EventWithCounts | null> {
  const event = await db.event.findUnique({ where: { slug: eventSlug } });
  if (!event) return null;

  // Lazy expiry on read using PostgreSQL NOW(): expired HELD seats immediately count as AVAILABLE
  // with zero write-lock contention.
  const rows = await db.$queryRaw<
    Array<{
      total: bigint | number;
      available: bigint | number;
      held: bigint | number;
      confirmed: bigint | number;
      server_time: Date;
    }>
  >`
    SELECT
      COUNT(*)::bigint AS total,
      COUNT(*) FILTER (
        WHERE "status" = 'AVAILABLE'
           OR ("status" = 'HELD' AND "hold_expires_at" <= NOW())
      )::bigint AS available,
      COUNT(*) FILTER (
        WHERE "status" = 'HELD' AND "hold_expires_at" > NOW()
      )::bigint AS held,
      COUNT(*) FILTER (
        WHERE "status" = 'CONFIRMED'
      )::bigint AS confirmed,
      NOW() AS server_time
    FROM "seats"
    WHERE "event_id" = ${event.id}
  `;

  const row = rows[0];
  return {
    id: event.id,
    slug: event.slug,
    name: event.name,
    description: event.description,
    startsAt: event.startsAt.toISOString(),
    venue: event.venue,
    pricePaise: event.pricePaise,
    totalSeats: event.totalSeats,
    holdMinutes: event.holdMinutes,
    counts: {
      total: Number(row?.total ?? event.totalSeats),
      available: Number(row?.available ?? 0),
      held: Number(row?.held ?? 0),
      confirmed: Number(row?.confirmed ?? 0),
      serverTime: (row?.server_time ?? new Date()).toISOString(),
    },
  };
}

export interface ExpireResult {
  expiredCount: number;
  failedAfterAttemptCount: number;
  releasedOrphanSeats: number;
  rateLimitBucketsDeleted: number;
  processedAt: string;
}

/**
 * Deadlock-free expiry of stale PENDING bookings and orphan HELD seats.
 * Always locks in canonical order: bookings (id ASC) -> seats (id ASC), using SKIP LOCKED
 * so cleanup never blocks confirmPayment/cancel/reserve or participates in a deadlock cycle.
 */
export async function expireStaleHoldsTx(
  tx: Prisma.TransactionClient,
  eventId?: string,
  batchSize: number = 100
): Promise<{
  expiredCount: number;
  failedAfterAttemptCount: number;
  releasedOrphanSeats: number;
}> {
  const safeBatch = Math.min(Math.max(1, Math.floor(batchSize)), 200);

  // 1. Lock expired PENDING bookings ordered by id ASC, skipping any locked by active tx
  const staleBookings = eventId
    ? await tx.$queryRaw<Array<{ id: string; seat_id: string | null }>>`
        SELECT "id", "seat_id"
        FROM "bookings"
        WHERE "event_id" = ${eventId}
          AND "status" = 'PENDING'
          AND "hold_expires_at" <= NOW()
        ORDER BY "id" ASC
        LIMIT ${safeBatch}
        FOR UPDATE SKIP LOCKED
      `
    : await tx.$queryRaw<Array<{ id: string; seat_id: string | null }>>`
        SELECT "id", "seat_id"
        FROM "bookings"
        WHERE "status" = 'PENDING'
          AND "hold_expires_at" <= NOW()
        ORDER BY "id" ASC
        LIMIT ${safeBatch}
        FOR UPDATE SKIP LOCKED
      `;

  let expiredCount = 0;
  let failedAfterAttemptCount = 0;

  if (staleBookings.length > 0) {
    const bookingIds = staleBookings.map((b) => b.id);

    // Check which expired bookings already had a FAILED payment attempt
    const failedPaymentRows = await tx.$queryRaw<Array<{ booking_id: string }>>`
      SELECT DISTINCT "booking_id"
      FROM "payments"
      WHERE "booking_id" = ANY(${bookingIds}::text[])
        AND "status" = 'FAILED'
    `;
    const failedSet = new Set(failedPaymentRows.map((r) => r.booking_id));

    // Guard: never expire a booking that already has a CAPTURED payment
    const capturedPaymentRows = await tx.$queryRaw<Array<{ booking_id: string }>>`
      SELECT DISTINCT "booking_id"
      FROM "payments"
      WHERE "booking_id" = ANY(${bookingIds}::text[])
        AND "status" = 'CAPTURED'
    `;
    const capturedSet = new Set(capturedPaymentRows.map((r) => r.booking_id));

    const expirable = staleBookings.filter((b) => !capturedSet.has(b.id));

    // 2. Lock associated seats in canonical id ASC order using SKIP LOCKED
    const seatIds = Array.from(
      new Set(
        expirable
          .map((b) => b.seat_id)
          .filter((id): id is string => Boolean(id))
      )
    ).sort();

    const lockedSeatMap = new Map<string, string | null>();
    if (seatIds.length > 0) {
      const lockedSeats = await tx.$queryRaw<
        Array<{ id: string; current_booking_id: string | null }>
      >`
        SELECT "id", "current_booking_id"
        FROM "seats"
        WHERE "id" = ANY(${seatIds}::text[])
          AND "status" = 'HELD'
          AND "hold_expires_at" <= NOW()
        ORDER BY "id" ASC
        FOR UPDATE SKIP LOCKED
      `;
      for (const s of lockedSeats) {
        lockedSeatMap.set(s.id, s.current_booking_id);
      }
    }

    const releaseSeatIds: string[] = [];
    const expireToExpiredIds: string[] = [];
    const expireToFailedIds: string[] = [];

    for (const b of expirable) {
      // Only expire if booking has no seat OR we hold the lock on its seat
      if (b.seat_id && !lockedSeatMap.has(b.seat_id)) {
        // Double-check if the seat is no longer held by this booking (already freed/reassigned)
        const seatRow = await tx.seat.findUnique({
          where: { id: b.seat_id },
          select: { status: true, currentBookingId: true, holdExpiresAt: true },
        });
        if (
          seatRow &&
          seatRow.status === "HELD" &&
          seatRow.currentBookingId === b.id
        ) {
          // Seat is currently locked by another transaction — skip safely for now.
          continue;
        }
      } else if (b.seat_id && lockedSeatMap.get(b.seat_id) === b.id) {
        releaseSeatIds.push(b.seat_id);
      }

      if (failedSet.has(b.id)) {
        expireToFailedIds.push(b.id);
        failedAfterAttemptCount++;
      } else {
        expireToExpiredIds.push(b.id);
        expiredCount++;
      }
    }

    if (releaseSeatIds.length > 0) {
      await tx.$executeRaw`
        UPDATE "seats"
        SET "status" = 'AVAILABLE',
            "current_booking_id" = NULL,
            "hold_expires_at" = NULL,
            "updated_at" = NOW()
        WHERE "id" = ANY(${releaseSeatIds}::text[])
      `;
    }

    if (expireToExpiredIds.length > 0) {
      await tx.$executeRaw`
        UPDATE "bookings"
        SET "status" = 'EXPIRED',
            "seat_id" = NULL,
            "ticket_token" = NULL,
            "ticket_issued_at" = NULL,
            "updated_at" = NOW()
        WHERE "id" = ANY(${expireToExpiredIds}::text[])
      `;
    }

    if (expireToFailedIds.length > 0) {
      await tx.$executeRaw`
        UPDATE "bookings"
        SET "status" = 'FAILED',
            "seat_id" = NULL,
            "ticket_token" = NULL,
            "ticket_issued_at" = NULL,
            "updated_at" = NOW()
        WHERE "id" = ANY(${expireToFailedIds}::text[])
      `;
    }
  }

  // 3. Release any orphan HELD seats (expired hold with no active PENDING booking)
  const orphanSeats = eventId
    ? await tx.$queryRaw<Array<{ id: string }>>`
        SELECT s."id"
        FROM "seats" s
        LEFT JOIN "bookings" b ON b."id" = s."current_booking_id"
        WHERE s."event_id" = ${eventId}
          AND s."status" = 'HELD'
          AND s."hold_expires_at" <= NOW()
          AND (b."id" IS NULL OR b."status" <> 'PENDING')
        ORDER BY s."id" ASC
        LIMIT ${safeBatch}
        FOR UPDATE OF s SKIP LOCKED
      `
    : await tx.$queryRaw<Array<{ id: string }>>`
        SELECT s."id"
        FROM "seats" s
        LEFT JOIN "bookings" b ON b."id" = s."current_booking_id"
        WHERE s."status" = 'HELD'
          AND s."hold_expires_at" <= NOW()
          AND (b."id" IS NULL OR b."status" <> 'PENDING')
        ORDER BY s."id" ASC
        LIMIT ${safeBatch}
        FOR UPDATE OF s SKIP LOCKED
      `;

  let releasedOrphanSeats = 0;
  if (orphanSeats.length > 0) {
    const orphanIds = orphanSeats.map((s) => s.id);
    const res = await tx.$executeRaw`
      UPDATE "seats"
      SET "status" = 'AVAILABLE',
          "current_booking_id" = NULL,
          "hold_expires_at" = NULL,
          "updated_at" = NOW()
      WHERE "id" = ANY(${orphanIds}::text[])
    `;
    releasedOrphanSeats = Number(res);
  }

  return { expiredCount, failedAfterAttemptCount, releasedOrphanSeats };
}

export async function expireStaleHolds(
  eventId?: string,
  batchSize: number = 100,
  db: PrismaClient = prisma
): Promise<ExpireResult> {
  const result = await db.$transaction(
    async (tx) => expireStaleHoldsTx(tx, eventId, batchSize),
    { maxWait: 10000, timeout: 15000 }
  );

  const rateLimitBucketsDeleted = await cleanupExpiredRateLimits(db);
  return {
    ...result,
    rateLimitBucketsDeleted,
    processedAt: new Date().toISOString(),
  };
}

export interface SerializedBookingSummary {
  id: string;
  bookingCode: string;
  eventId: string;
  seatId: string | null;
  seatLabel: string | null;
  originalSeatNumber: number;
  status: BookingStatus;
  amountPaise: number;
  razorpayOrderId: string | null;
  holdExpiresAt: string;
  checkedInAt: string | null;
  createdAt: string;
  serverTime: string;
}

export type ReserveSeatResult =
  | {
      ok: true;
      reused: boolean;
      expiredPrevious: boolean;
      booking: SerializedBookingSummary;
    }
  | {
      ok: false;
      status: number;
      code:
        | "FORBIDDEN_ROLE"
        | "EVENT_NOT_FOUND"
        | "ALREADY_CONFIRMED"
        | "ALL_SEATS_HELD"
        | "SOLD_OUT";
      message: string;
      counts?: LiveSeatCounts;
    };

/**
 * Reserves one seat in a short PostgreSQL transaction using SELECT ... FOR UPDATE SKIP LOCKED.
 * Canonical lock order: users -> bookings (id ASC) -> seats (id ASC).
 * Commits BEFORE any Razorpay API call is ever made.
 */
export async function reserveSeat(
  userId: string,
  eventSlug: string = EVENT_SLUG,
  db: PrismaClient = prisma
): Promise<ReserveSeatResult> {
  const event = await db.event.findUnique({ where: { slug: eventSlug } });
  if (!event) {
    return {
      ok: false,
      status: 404,
      code: "EVENT_NOT_FOUND",
      message: "Event not found.",
    };
  }

  const txResult = await db.$transaction(
    async (tx): Promise<ReserveSeatResult> => {
      // 1. Lock user row first (canonical order: users -> bookings -> seats).
      // Serializes double clicks / two tabs from the same user cleanly.
      const userRows = await tx.$queryRaw<
        Array<{ id: string; role: Role; server_time: Date }>
      >`
        SELECT "id", "role", NOW() AS server_time
        FROM "users"
        WHERE "id" = ${userId}
        FOR UPDATE
      `;
      const userRow = userRows[0];
      if (!userRow || userRow.role === Role.DEMO_ORGANIZER) {
        return {
          ok: false,
          status: 403,
          code: "FORBIDDEN_ROLE",
          message:
            userRow?.role === Role.DEMO_ORGANIZER
              ? "View-only demo organizer accounts cannot reserve seats."
              : "Forbidden.",
        };
      }

      // 2. Lock all active bookings for this user ordered by id ASC.
      const activeBookings = await tx.$queryRaw<
        Array<{
          id: string;
          booking_code: string;
          event_id: string;
          seat_id: string | null;
          original_seat_number: number;
          status: BookingStatus;
          amount_paise: number;
          razorpay_order_id: string | null;
          hold_expires_at: Date;
          checked_in_at: Date | null;
          created_at: Date;
          is_expired: boolean;
          server_time: Date;
        }>
      >`
        SELECT
          "id",
          "booking_code",
          "event_id",
          "seat_id",
          "original_seat_number",
          "status",
          "amount_paise",
          "razorpay_order_id",
          "hold_expires_at",
          "checked_in_at",
          "created_at",
          ("hold_expires_at" <= NOW()) AS is_expired,
          NOW() AS server_time
        FROM "bookings"
        WHERE "user_id" = ${userId}
          AND "event_id" = ${event.id}
          AND "status" IN ('PENDING', 'CONFIRMED')
        ORDER BY "id" ASC
        FOR UPDATE
      `;

      // User already confirmed -> 409
      const confirmed = activeBookings.find((b) => b.status === "CONFIRMED");
      if (confirmed) {
        return {
          ok: false,
          status: 409,
          code: "ALREADY_CONFIRMED",
          message: "You already have a confirmed ticket for this event.",
        };
      }

      // Valid non-expired PENDING booking -> return as-is WITHOUT extending timer!
      const validPending = activeBookings.find(
        (b) => b.status === "PENDING" && !b.is_expired
      );
      if (validPending) {
        const seat = validPending.seat_id
          ? await tx.seat.findUnique({
              where: { id: validPending.seat_id },
              select: { label: true },
            })
          : null;
        return {
          ok: true,
          reused: true,
          expiredPrevious: false,
          booking: {
            id: validPending.id,
            bookingCode: validPending.booking_code,
            eventId: validPending.event_id,
            seatId: validPending.seat_id,
            seatLabel: seat?.label ?? null,
            originalSeatNumber: validPending.original_seat_number,
            status: validPending.status,
            amountPaise: validPending.amount_paise,
            razorpayOrderId: validPending.razorpay_order_id,
            holdExpiresAt: validPending.hold_expires_at.toISOString(),
            checkedInAt: validPending.checked_in_at?.toISOString() ?? null,
            createdAt: validPending.created_at.toISOString(),
            serverTime: validPending.server_time.toISOString(),
          },
        };
      }

      // Expired PENDING booking(s) owned by this user -> expire them & release seats in canonical order
      let expiredPrevious = false;
      const expiredPending = activeBookings.filter(
        (b) => b.status === "PENDING" && b.is_expired
      );
      if (expiredPending.length > 0) {
        expiredPrevious = true;
        const expiredIds = expiredPending.map((b) => b.id);
        const failedRows = await tx.$queryRaw<Array<{ booking_id: string }>>`
          SELECT DISTINCT "booking_id"
          FROM "payments"
          WHERE "booking_id" = ANY(${expiredIds}::text[])
            AND "status" = 'FAILED'
        `;
        const failedSet = new Set(failedRows.map((r) => r.booking_id));

        const ownSeatIds = Array.from(
          new Set(
            expiredPending
              .map((b) => b.seat_id)
              .filter((id): id is string => Boolean(id))
          )
        ).sort();

        if (ownSeatIds.length > 0) {
          // Lock own seats in id ASC order
          await tx.$queryRaw`
            SELECT "id"
            FROM "seats"
            WHERE "id" = ANY(${ownSeatIds}::text[])
            ORDER BY "id" ASC
            FOR UPDATE
          `;

          await tx.$executeRaw`
            UPDATE "seats"
            SET "status" = 'AVAILABLE',
                "current_booking_id" = NULL,
                "hold_expires_at" = NULL,
                "updated_at" = NOW()
            WHERE "id" = ANY(${ownSeatIds}::text[])
              AND "status" = 'HELD'
              AND "current_booking_id" = ANY(${expiredIds}::text[])
          `;
        }

        for (const b of expiredPending) {
          const nextStatus: BookingStatus = failedSet.has(b.id)
            ? "FAILED"
            : "EXPIRED";
          await tx.$executeRaw`
            UPDATE "bookings"
            SET "status" = ${nextStatus}::"BookingStatus",
                "seat_id" = NULL,
                "ticket_token" = NULL,
                "ticket_issued_at" = NULL,
                "updated_at" = NOW()
            WHERE "id" = ${b.id}
          `;
        }
      }

      // 3. Allocate one AVAILABLE seat using SELECT ... FOR UPDATE SKIP LOCKED.
      let seatRows = await tx.$queryRaw<
        Array<{ id: string; seat_number: number; label: string }>
      >`
        SELECT "id", "seat_number", "label"
        FROM "seats"
        WHERE "event_id" = ${event.id}
          AND "status" = 'AVAILABLE'
        ORDER BY "seat_number" ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      `;

      // If no AVAILABLE seat exists right now, lazily expire a batch of OTHER users' stale holds
      // (using SKIP LOCKED in bookings->seats order so no deadlock is possible), then retry once.
      if (seatRows.length === 0) {
        const cleaned = await expireStaleHoldsTx(tx, event.id, 20);
        if (cleaned.expiredCount + cleaned.failedAfterAttemptCount + cleaned.releasedOrphanSeats > 0) {
          seatRows = await tx.$queryRaw<
            Array<{ id: string; seat_number: number; label: string }>
          >`
            SELECT "id", "seat_number", "label"
            FROM "seats"
            WHERE "event_id" = ${event.id}
              AND "status" = 'AVAILABLE'
            ORDER BY "seat_number" ASC
            LIMIT 1
            FOR UPDATE SKIP LOCKED
          `;
        }
      }

      if (seatRows.length === 0) {
        const eventCounts = await getEventWithLiveCounts(event.slug, tx);
        const counts = eventCounts?.counts;
        const hasActiveHolds = (counts?.held ?? 0) > 0;
        const hasExpiredHolds = (counts?.available ?? 0) > 0;

        if (hasActiveHolds || hasExpiredHolds) {
          return {
            ok: false,
            status: 409,
            code: "ALL_SEATS_HELD",
            message:
              "All remaining seats are currently held by other attendees. Please try again in a moment.",
            counts,
          };
        }

        return {
          ok: false,
          status: 409,
          code: "SOLD_OUT",
          message: "Sold out! All 100 seats have been confirmed.",
          counts,
        };
      }

      const seat = seatRows[0];
      const bookingId = crypto.randomUUID();
      const bookingCode = generateBookingCode();

      const inserted = await tx.$queryRaw<
        Array<{
          id: string;
          booking_code: string;
          event_id: string;
          seat_id: string | null;
          original_seat_number: number;
          status: BookingStatus;
          amount_paise: number;
          razorpay_order_id: string | null;
          hold_expires_at: Date;
          checked_in_at: Date | null;
          created_at: Date;
          server_time: Date;
        }>
      >`
        INSERT INTO "bookings" (
          "id",
          "booking_code",
          "event_id",
          "user_id",
          "seat_id",
          "original_seat_number",
          "status",
          "amount_paise",
          "hold_expires_at",
          "created_at",
          "updated_at"
        )
        VALUES (
          ${bookingId},
          ${bookingCode},
          ${event.id},
          ${userId},
          ${seat.id},
          ${seat.seat_number},
          'PENDING',
          ${TICKET_PRICE_PAISE},
          NOW() + make_interval(mins => ${HOLD_MINUTES}::int),
          NOW(),
          NOW()
        )
        RETURNING
          "id",
          "booking_code",
          "event_id",
          "seat_id",
          "original_seat_number",
          "status",
          "amount_paise",
          "razorpay_order_id",
          "hold_expires_at",
          "checked_in_at",
          "created_at",
          NOW() AS server_time
      `;

      const booking = inserted[0];

      await tx.$executeRaw`
        UPDATE "seats"
        SET "status" = 'HELD',
            "current_booking_id" = ${booking.id},
            "hold_expires_at" = ${booking.hold_expires_at},
            "updated_at" = NOW()
        WHERE "id" = ${seat.id}
      `;

      return {
        ok: true,
        reused: false,
        expiredPrevious,
        booking: {
          id: booking.id,
          bookingCode: booking.booking_code,
          eventId: booking.event_id,
          seatId: booking.seat_id,
          seatLabel: seat.label,
          originalSeatNumber: booking.original_seat_number,
          status: booking.status,
          amountPaise: booking.amount_paise,
          razorpayOrderId: booking.razorpay_order_id,
          holdExpiresAt: booking.hold_expires_at.toISOString(),
          checkedInAt: booking.checked_in_at?.toISOString() ?? null,
          createdAt: booking.created_at.toISOString(),
          serverTime: booking.server_time.toISOString(),
        },
      };
    },
    { maxWait: 10000, timeout: 15000 }
  );

  return txResult;
}

export type CancelBookingResult =
  | {
      ok: true;
      alreadyCancelled: boolean;
      status: BookingStatus;
    }
  | {
      ok: false;
      status: number;
      code: "FORBIDDEN" | "NOT_FOUND" | "INVALID_STATE" | "PAYMENT_CAPTURED";
      message: string;
    };

/**
 * Explicitly cancels the caller's own PENDING booking.
 * Canonical lock order: users -> bookings (id ASC) -> seats (id ASC).
 */
export async function cancelBooking(
  bookingId: string,
  userId: string,
  db: PrismaClient = prisma
): Promise<CancelBookingResult> {
  return db.$transaction(
    async (tx): Promise<CancelBookingResult> => {
      // 1. Lock user row first
      const userRows = await tx.$queryRaw<Array<{ id: string; role: Role }>>`
        SELECT "id", "role" FROM "users" WHERE "id" = ${userId} FOR UPDATE
      `;
      const user = userRows[0];
      if (!user || user.role === Role.DEMO_ORGANIZER) {
        return {
          ok: false,
          status: 403,
          code: "FORBIDDEN",
          message:
            user?.role === Role.DEMO_ORGANIZER
              ? "View-only demo organizer accounts cannot cancel bookings."
              : "Forbidden.",
        };
      }

      // 2. Lock booking row
      const bookingRows = await tx.$queryRaw<
        Array<{
          id: string;
          user_id: string;
          seat_id: string | null;
          status: BookingStatus;
          is_expired: boolean;
        }>
      >`
        SELECT
          "id",
          "user_id",
          "seat_id",
          "status",
          ("hold_expires_at" <= NOW()) AS is_expired
        FROM "bookings"
        WHERE "id" = ${bookingId}
        ORDER BY "id" ASC
        FOR UPDATE
      `;
      const booking = bookingRows[0];
      if (!booking) {
        return {
          ok: false,
          status: 404,
          code: "NOT_FOUND",
          message: "Booking not found.",
        };
      }

      if (booking.user_id !== userId) {
        return {
          ok: false,
          status: 403,
          code: "FORBIDDEN",
          message: "You can only cancel your own booking.",
        };
      }

      if (booking.status === "CANCELLED") {
        return { ok: true, alreadyCancelled: true, status: "CANCELLED" };
      }

      if (booking.status !== "PENDING") {
        return {
          ok: false,
          status: 409,
          code: "INVALID_STATE",
          message: `Cannot cancel a booking in status ${booking.status}.`,
        };
      }

      // Never cancel if a captured payment already exists
      const captured = await tx.payment.findFirst({
        where: { bookingId: booking.id, status: "CAPTURED" },
        select: { id: true },
      });
      if (captured) {
        return {
          ok: false,
          status: 409,
          code: "PAYMENT_CAPTURED",
          message:
            "A captured payment exists for this booking. It cannot be cancelled directly.",
        };
      }

      const failedAttempt = await tx.payment.findFirst({
        where: { bookingId: booking.id, status: "FAILED" },
        select: { id: true },
      });

      // 3. Lock seat row (if still attached)
      if (booking.seat_id) {
        await tx.$queryRaw`
          SELECT "id" FROM "seats" WHERE "id" = ${booking.seat_id} ORDER BY "id" ASC FOR UPDATE
        `;
        await tx.$executeRaw`
          UPDATE "seats"
          SET "status" = 'AVAILABLE',
              "current_booking_id" = NULL,
              "hold_expires_at" = NULL,
              "updated_at" = NOW()
          WHERE "id" = ${booking.seat_id}
            AND "status" = 'HELD'
            AND "current_booking_id" = ${booking.id}
        `;
      }

      const nextStatus: BookingStatus = booking.is_expired
        ? failedAttempt
          ? "FAILED"
          : "EXPIRED"
        : "CANCELLED";

      await tx.$executeRaw`
        UPDATE "bookings"
        SET "status" = ${nextStatus}::"BookingStatus",
            "seat_id" = NULL,
            "ticket_token" = NULL,
            "ticket_issued_at" = NULL,
            "updated_at" = NOW()
        WHERE "id" = ${booking.id}
      `;

      await tx.auditLog.create({
        data: {
          actorId: userId,
          bookingId: booking.id,
          action:
            nextStatus === "CANCELLED"
              ? "BOOKING_CANCELLED"
              : "BOOKING_EXPIRED_ON_CANCEL",
          metadata: { previousStatus: booking.status, nextStatus },
        },
      });

      return { ok: true, alreadyCancelled: false, status: nextStatus };
    },
    { maxWait: 10000, timeout: 15000 }
  );
}

/**
 * Fetches bookings owned by the given user, lazily expiring any stale PENDING booking
 * in canonical order so status shown is always authoritative against DB time.
 */
export async function listUserBookings(userId: string) {
  await prisma.$transaction(async (tx) => {
    const stale = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "bookings"
      WHERE "user_id" = ${userId}
        AND "status" = 'PENDING'
        AND "hold_expires_at" <= NOW()
      LIMIT 1
    `;
    if (stale.length === 0) return;

    await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${userId} FOR UPDATE`;
    const ownStale = await tx.$queryRaw<
      Array<{ id: string; seat_id: string | null }>
    >`
      SELECT "id", "seat_id"
      FROM "bookings"
      WHERE "user_id" = ${userId}
        AND "status" = 'PENDING'
        AND "hold_expires_at" <= NOW()
      ORDER BY "id" ASC
      FOR UPDATE
    `;
    if (ownStale.length === 0) return;

    const ids = ownStale.map((b) => b.id);
    const failedRows = await tx.$queryRaw<Array<{ booking_id: string }>>`
      SELECT DISTINCT "booking_id"
      FROM "payments"
      WHERE "booking_id" = ANY(${ids}::text[])
        AND "status" = 'FAILED'
    `;
    const failedSet = new Set(failedRows.map((r) => r.booking_id));
    const seatIds = Array.from(
      new Set(
        ownStale.map((b) => b.seat_id).filter((id): id is string => Boolean(id))
      )
    ).sort();

    if (seatIds.length > 0) {
      await tx.$queryRaw`
        SELECT "id" FROM "seats" WHERE "id" = ANY(${seatIds}::text[]) ORDER BY "id" ASC FOR UPDATE
      `;
      await tx.$executeRaw`
        UPDATE "seats"
        SET "status" = 'AVAILABLE',
            "current_booking_id" = NULL,
            "hold_expires_at" = NULL,
            "updated_at" = NOW()
        WHERE "id" = ANY(${seatIds}::text[])
          AND "status" = 'HELD'
          AND "current_booking_id" = ANY(${ids}::text[])
      `;
    }

    for (const b of ownStale) {
      const nextStatus: BookingStatus = failedSet.has(b.id)
        ? "FAILED"
        : "EXPIRED";
      await tx.$executeRaw`
        UPDATE "bookings"
        SET "status" = ${nextStatus}::"BookingStatus",
            "seat_id" = NULL,
            "ticket_token" = NULL,
            "ticket_issued_at" = NULL,
            "updated_at" = NOW()
        WHERE "id" = ${b.id}
      `;
    }
  });

  const [serverRow, bookings] = await Promise.all([
    prisma.$queryRaw<Array<{ now: Date }>>`SELECT NOW() AS now`,
    prisma.booking.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      include: {
        seat: { select: { id: true, label: true, seatNumber: true } },
        event: {
          select: { id: true, slug: true, name: true, venue: true, startsAt: true },
        },
        payments: {
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            status: true,
            amountPaise: true,
            razorpayOrderId: true,
            razorpayPaymentId: true,
            createdAt: true,
          },
        },
        refunds: {
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            status: true,
            amountPaise: true,
            reason: true,
            createdAt: true,
          },
        },
      },
    }),
  ]);

  const serverTime = (serverRow[0]?.now ?? new Date()).toISOString();
  return { serverTime, bookings };
}

export async function getBookingDetailForViewer(
  bookingId: string,
  viewer: { id: string; role: Role }
) {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: {
      user: { select: { id: true, name: true, email: true } },
      seat: { select: { id: true, label: true, seatNumber: true } },
      event: {
        select: {
          id: true,
          slug: true,
          name: true,
          venue: true,
          startsAt: true,
          pricePaise: true,
        },
      },
      checkedInBy: { select: { id: true, name: true } },
      payments: {
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          razorpayOrderId: true,
          razorpayPaymentId: true,
          amountPaise: true,
          currency: true,
          status: true,
          source: true,
          mismatchReason: true,
          createdAt: true,
        },
      },
      refunds: {
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          razorpayRefundId: true,
          amountPaise: true,
          status: true,
          reason: true,
          attempts: true,
          lastError: true,
          createdAt: true,
        },
      },
    },
  });

  if (!booking) return { ok: false as const, status: 404 as const };

  const isOwner = booking.userId === viewer.id;
  const isOrgReader =
    viewer.role === Role.ORGANIZER || viewer.role === Role.DEMO_ORGANIZER;

  if (!isOwner && !isOrgReader) {
    return { ok: false as const, status: 403 as const };
  }

  const serverRow = await prisma.$queryRaw<Array<{ now: Date }>>`
    SELECT NOW() AS now
  `;
  const serverNow = serverRow[0]?.now ?? new Date();

  const effectiveStatus: BookingStatus =
    booking.status === "PENDING" && booking.holdExpiresAt <= serverNow
      ? "EXPIRED"
      : booking.status;

  // Never expose raw ticketToken via generic booking JSON
  return {
    ok: true as const,
    serverTime: serverNow.toISOString(),
    booking: {
      id: booking.id,
      bookingCode: booking.bookingCode,
      event: booking.event,
      attendee: {
        id: booking.user.id,
        name: booking.user.name,
        email: isOwner
          ? booking.user.email
          : formatEmailForViewer(booking.user.email, viewer.role),
      },
      seat: booking.seat,
      originalSeatNumber: booking.originalSeatNumber,
      status: effectiveStatus,
      storedStatus: booking.status,
      amountPaise: booking.amountPaise,
      razorpayOrderId: booking.razorpayOrderId,
      holdExpiresAt: booking.holdExpiresAt.toISOString(),
      hasTicket: Boolean(booking.ticketToken) && booking.status === "CONFIRMED",
      checkedInAt: booking.checkedInAt?.toISOString() ?? null,
      checkedInBy: booking.checkedInBy,
      payments: booking.payments,
      refunds: booking.refunds,
      createdAt: booking.createdAt.toISOString(),
    },
  };
}
