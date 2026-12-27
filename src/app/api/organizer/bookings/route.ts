import { BookingStatus, Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { requireOrganizerRead } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  canSeeUnmaskedEmails,
  formatEmailForViewer,
  formatNameForViewer,
} from "@/lib/permissions";

export const dynamic = "force-dynamic";

const VALID_STATUSES = new Set<string>(Object.values(BookingStatus));

export async function GET(req: Request) {
  const auth = await requireOrganizerRead();
  if (!auth.ok) return auth.response;

  const url = new URL(req.url);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
  const statusParam = (url.searchParams.get("status") ?? "").trim().toUpperCase();
  const mismatchOnly = url.searchParams.get("mismatch") === "1";
  const checkedInParam = url.searchParams.get("checkedIn") ?? "";
  const refundIssueOnly = url.searchParams.get("refundIssue") === "1";

  const allowEmailSearch = canSeeUnmaskedEmails(auth.user.role);

  const where: Prisma.BookingWhereInput = {};

  if (statusParam && VALID_STATUSES.has(statusParam)) {
    where.status = statusParam as BookingStatus;
  }

  if (mismatchOnly) {
    where.payments = { some: { mismatchReason: { not: null } } };
  }

  if (refundIssueOnly) {
    where.refunds = { some: { status: { in: ["PENDING", "FAILED"] } } };
  }

  if (checkedInParam === "yes") {
    where.checkedInAt = { not: null };
  } else if (checkedInParam === "no") {
    where.checkedInAt = null;
  }

  if (q) {
    // SECURITY: DEMO_ORGANIZER cannot search by raw email or name (prevents PII discovery oracle!).
    const orFilters: Prisma.BookingWhereInput[] = [
      { bookingCode: { contains: q, mode: "insensitive" } },
      { razorpayOrderId: { contains: q, mode: "insensitive" } },
      { payments: { some: { razorpayPaymentId: { contains: q, mode: "insensitive" } } } },
    ];
    if (allowEmailSearch) {
      orFilters.push({ user: { name: { contains: q, mode: "insensitive" } } });
      orFilters.push({ user: { email: { contains: q, mode: "insensitive" } } });
    }
    where.OR = orFilters;
  }

  const bookings = await prisma.booking.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 150,
    include: {
      user: { select: { id: true, name: true, email: true } },
      seat: { select: { label: true, seatNumber: true } },
      checkedInBy: { select: { name: true } },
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

  const rows = bookings.map((b) => ({
    id: b.id,
    bookingCode: b.bookingCode,
    status: b.status,
    amountPaise: b.amountPaise,
    seatLabel: b.seat?.label ?? null,
    originalSeatNumber: b.originalSeatNumber,
    razorpayOrderId: b.razorpayOrderId,
    holdExpiresAt: b.holdExpiresAt.toISOString(),
    checkedInAt: b.checkedInAt?.toISOString() ?? null,
    checkedInByName: b.checkedInBy?.name
      ? formatNameForViewer(b.checkedInBy.name, auth.user.role)
      : null,
    createdAt: b.createdAt.toISOString(),
    attendee: {
      name: formatNameForViewer(b.user.name, auth.user.role),
      email: formatEmailForViewer(b.user.email, auth.user.role),
    },
    hasMismatch: b.payments.some((p) => Boolean(p.mismatchReason)),
    payments: b.payments.map((p) => ({
      ...p,
      createdAt: p.createdAt.toISOString(),
    })),
    refunds: b.refunds.map((r) => ({
      ...r,
      createdAt: r.createdAt.toISOString(),
    })),
  }));

  return NextResponse.json(
    {
      bookings: rows,
      emailsMasked: !allowEmailSearch,
    },
    { headers: { "Cache-Control": "private, no-store, max-age=0" } }
  );
}
