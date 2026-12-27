import { BookingStatus, PrismaClient, Role } from "@prisma/client";
import { prisma } from "./db";
import { formatNameForViewer } from "./permissions";
import { verifySignedTicketPayload } from "./tickets";

export type CheckInVerdict = "GREEN" | "YELLOW" | "RED";

export interface CheckInResult {
  verdict: CheckInVerdict;
  code:
    | "VALID"
    | "ALREADY_USED"
    | "MALFORMED"
    | "INVALID_SIGNATURE"
    | "NOT_FOUND"
    | "NOT_CONFIRMED";
  message: string;
  booking?: {
    id: string;
    bookingCode: string;
    status: BookingStatus;
    attendeeName: string;
    seatLabel: string | null;
    originalSeatNumber: number;
    checkedInAt: string | null;
    checkedInByName: string | null;
  };
}

/**
 * Atomic single-UPDATE check-in: guarantees two simultaneous scans admit a ticket ONLY once.
 * Never returns raw email addresses in responses or error messages.
 */
async function performAtomicCheckIn(params: {
  whereClause: { kind: "token"; token: string } | { kind: "id"; bookingId: string };
  organizerId: string;
  viewerRole: Role;
  auditAction: "CHECK_IN_QR" | "CHECK_IN_MANUAL";
  note?: string;
  db: PrismaClient;
}): Promise<CheckInResult> {
  const { whereClause, organizerId, viewerRole, auditAction, note, db } = params;

  // 1. Atomic conditional UPDATE (single statement, row-locked by PostgreSQL)
  const updatedRows =
    whereClause.kind === "token"
      ? await db.$queryRaw<
          Array<{
            id: string;
            booking_code: string;
            status: BookingStatus;
            user_id: string;
            seat_id: string | null;
            original_seat_number: number;
            checked_in_at: Date;
          }>
        >`
          UPDATE "bookings"
          SET "checked_in_at" = NOW(),
              "checked_in_by_id" = ${organizerId},
              "updated_at" = NOW()
          WHERE "ticket_token" = ${whereClause.token}
            AND "status" = 'CONFIRMED'
            AND "checked_in_at" IS NULL
          RETURNING
            "id", "booking_code", "status", "user_id",
            "seat_id", "original_seat_number", "checked_in_at"
        `
      : await db.$queryRaw<
          Array<{
            id: string;
            booking_code: string;
            status: BookingStatus;
            user_id: string;
            seat_id: string | null;
            original_seat_number: number;
            checked_in_at: Date;
          }>
        >`
          UPDATE "bookings"
          SET "checked_in_at" = NOW(),
              "checked_in_by_id" = ${organizerId},
              "updated_at" = NOW()
          WHERE "id" = ${whereClause.bookingId}
            AND "status" = 'CONFIRMED'
            AND "checked_in_at" IS NULL
          RETURNING
            "id", "booking_code", "status", "user_id",
            "seat_id", "original_seat_number", "checked_in_at"
        `;

  if (updatedRows.length === 1) {
    const row = updatedRows[0];
    const [attendee, seat, organizer] = await Promise.all([
      db.user.findUnique({ where: { id: row.user_id }, select: { name: true } }),
      row.seat_id
        ? db.seat.findUnique({ where: { id: row.seat_id }, select: { label: true } })
        : Promise.resolve(null),
      db.user.findUnique({ where: { id: organizerId }, select: { name: true } }),
    ]);

    await db.auditLog.create({
      data: {
        actorId: organizerId,
        bookingId: row.id,
        action: auditAction,
        reason: note?.trim() ? note.trim().slice(0, 250) : null,
        metadata: {
          bookingCode: row.booking_code,
          seatLabel: seat?.label ?? `#${row.original_seat_number}`,
        },
      },
    });

    return {
      verdict: "GREEN",
      code: "VALID",
      message: "Valid ticket — entry admitted.",
      booking: {
        id: row.id,
        bookingCode: row.booking_code,
        status: row.status,
        attendeeName: formatNameForViewer(
          attendee?.name ?? "Attendee",
          viewerRole
        ),
        seatLabel: seat?.label ?? null,
        originalSeatNumber: row.original_seat_number,
        checkedInAt: row.checked_in_at.toISOString(),
        checkedInByName: formatNameForViewer(
          organizer?.name ?? "Organizer",
          viewerRole
        ),
      },
    };
  }

  // 2. Zero rows updated — inspect why (already used vs not confirmed vs missing/refunded)
  const existing =
    whereClause.kind === "token"
      ? await db.booking.findUnique({
          where: { ticketToken: whereClause.token },
          select: {
            id: true,
            bookingCode: true,
            status: true,
            originalSeatNumber: true,
            checkedInAt: true,
            user: { select: { name: true } },
            seat: { select: { label: true } },
            checkedInBy: { select: { name: true } },
          },
        })
      : await db.booking.findUnique({
          where: { id: whereClause.bookingId },
          select: {
            id: true,
            bookingCode: true,
            status: true,
            originalSeatNumber: true,
            checkedInAt: true,
            user: { select: { name: true } },
            seat: { select: { label: true } },
            checkedInBy: { select: { name: true } },
          },
        });

  if (!existing) {
    return {
      verdict: "RED",
      code: "NOT_FOUND",
      message: "Invalid or revoked ticket. No active ticket matches this code.",
    };
  }

  if (existing.status !== "CONFIRMED") {
    return {
      verdict: "RED",
      code: "NOT_CONFIRMED",
      message: `Entry denied — booking is ${existing.status}, not CONFIRMED.`,
      booking: {
        id: existing.id,
        bookingCode: existing.bookingCode,
        status: existing.status,
        attendeeName: formatNameForViewer(existing.user.name, viewerRole),
        seatLabel: existing.seat?.label ?? null,
        originalSeatNumber: existing.originalSeatNumber,
        checkedInAt: existing.checkedInAt?.toISOString() ?? null,
        checkedInByName: existing.checkedInBy?.name
          ? formatNameForViewer(existing.checkedInBy.name, viewerRole)
          : null,
      },
    };
  }

  if (existing.checkedInAt) {
    await db.auditLog.create({
      data: {
        actorId: organizerId,
        bookingId: existing.id,
        action: "CHECK_IN_DUPLICATE_ATTEMPT",
        metadata: {
          bookingCode: existing.bookingCode,
          method: auditAction,
          firstCheckedInAt: existing.checkedInAt.toISOString(),
          firstCheckedInBy: existing.checkedInBy?.name ?? "Organizer",
        },
      },
    });

    return {
      verdict: "YELLOW",
      code: "ALREADY_USED",
      message: "Ticket already used!",
      booking: {
        id: existing.id,
        bookingCode: existing.bookingCode,
        status: existing.status,
        attendeeName: formatNameForViewer(existing.user.name, viewerRole),
        seatLabel: existing.seat?.label ?? null,
        originalSeatNumber: existing.originalSeatNumber,
        checkedInAt: existing.checkedInAt.toISOString(),
        checkedInByName: formatNameForViewer(
          existing.checkedInBy?.name ?? "Organizer",
          viewerRole
        ),
      },
    };
  }

  return {
    verdict: "RED",
    code: "NOT_FOUND",
    message: "Entry denied — ticket could not be checked in.",
  };
}

export async function checkInByQrPayload(params: {
  rawPayload: string;
  organizerId: string;
  viewerRole?: Role;
  db?: PrismaClient;
}): Promise<CheckInResult> {
  const db = params.db ?? prisma;
  const viewerRole = params.viewerRole ?? Role.ORGANIZER;
  const verified = verifySignedTicketPayload(params.rawPayload);

  if (!verified.ok) {
    await db.auditLog.create({
      data: {
        actorId: params.organizerId,
        action: "CHECK_IN_REJECTED_QR",
        reason: verified.reason,
        metadata: { length: params.rawPayload.length },
      },
    });

    return {
      verdict: "RED",
      code: verified.reason,
      message:
        verified.reason === "INVALID_SIGNATURE"
          ? "Tampered or forged QR code — signature verification failed."
          : "Invalid QR format — not a Tagbase 2027 ticket.",
    };
  }

  return performAtomicCheckIn({
    whereClause: { kind: "token", token: verified.token },
    organizerId: params.organizerId,
    viewerRole,
    auditAction: "CHECK_IN_QR",
    db,
  });
}

export async function checkInManually(params: {
  bookingId: string;
  organizerId: string;
  viewerRole?: Role;
  note?: string;
  db?: PrismaClient;
}): Promise<CheckInResult> {
  const db = params.db ?? prisma;
  return performAtomicCheckIn({
    whereClause: { kind: "id", bookingId: params.bookingId },
    organizerId: params.organizerId,
    viewerRole: params.viewerRole ?? Role.ORGANIZER,
    auditAction: "CHECK_IN_MANUAL",
    note: params.note,
    db,
  });
}

export type UndoCheckInResult =
  | {
      ok: true;
      bookingId: string;
      bookingCode: string;
      previousCheckedInAt: string;
    }
  | {
      ok: false;
      status: number;
      error: string;
    };

export async function undoCheckIn(params: {
  bookingId: string;
  organizerId: string;
  reason: string;
  db?: PrismaClient;
}): Promise<UndoCheckInResult> {
  const db = params.db ?? prisma;
  const reason = params.reason.trim();
  if (reason.length < 3) {
    return {
      ok: false,
      status: 400,
      error: "A reason (at least 3 characters) is required to undo a check-in.",
    };
  }

  return db.$transaction(async (tx) => {
    const existing = await tx.$queryRaw<
      Array<{
        id: string;
        booking_code: string;
        checked_in_at: Date | null;
        checked_in_by_id: string | null;
      }>
    >`
      SELECT "id", "booking_code", "checked_in_at", "checked_in_by_id"
      FROM "bookings"
      WHERE "id" = ${params.bookingId}
      FOR UPDATE
    `;
    const booking = existing[0];
    if (!booking) {
      return { ok: false as const, status: 404, error: "Booking not found." };
    }
    if (!booking.checked_in_at) {
      return {
        ok: false as const,
        status: 409,
        error: "This booking is not currently checked in.",
      };
    }

    await tx.$executeRaw`
      UPDATE "bookings"
      SET "checked_in_at" = NULL,
          "checked_in_by_id" = NULL,
          "updated_at" = NOW()
      WHERE "id" = ${booking.id}
    `;

    await tx.auditLog.create({
      data: {
        actorId: params.organizerId,
        bookingId: booking.id,
        action: "CHECK_IN_UNDO",
        reason: reason.slice(0, 300),
        metadata: {
          bookingCode: booking.booking_code,
          previousCheckedInAt: booking.checked_in_at.toISOString(),
          previousCheckedInById: booking.checked_in_by_id,
        },
      },
    });

    return {
      ok: true as const,
      bookingId: booking.id,
      bookingCode: booking.booking_code,
      previousCheckedInAt: booking.checked_in_at.toISOString(),
    };
  });
}
