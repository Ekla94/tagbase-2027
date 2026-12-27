import { NextResponse } from "next/server";
import { requireOrganizerRead } from "@/lib/auth";
import { EVENT_SLUG } from "@/lib/constants";
import { prisma } from "@/lib/db";
import { getOrganizerPermissions } from "@/lib/permissions";
import { getEventWithLiveCounts } from "@/lib/reservations";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireOrganizerRead();
  if (!auth.ok) return auth.response;

  const permissions = getOrganizerPermissions(auth.user.role);
  const event = await getEventWithLiveCounts(EVENT_SLUG);

  if (!event) {
    return NextResponse.json({ error: "Event not found." }, { status: 404 });
  }

  const [
    capturedAgg,
    refundProcessedAgg,
    pendingRefunds,
    failedRefunds,
    mismatchCount,
    checkedInCount,
    pendingOrdersCount,
  ] = await Promise.all([
    prisma.payment.aggregate({
      where: { status: "CAPTURED" },
      _sum: { amountPaise: true },
      _count: { id: true },
    }),
    prisma.refund.aggregate({
      where: { status: "PROCESSED" },
      _sum: { amountPaise: true },
      _count: { id: true },
    }),
    prisma.refund.count({ where: { status: "PENDING" } }),
    prisma.refund.count({ where: { status: "FAILED" } }),
    prisma.payment.count({ where: { mismatchReason: { not: null } } }),
    prisma.booking.count({
      where: { eventId: event.id, checkedInAt: { not: null } },
    }),
    prisma.booking.count({
      where: {
        eventId: event.id,
        status: "PENDING",
        razorpayOrderId: { not: null },
      },
    }),
  ]);

  const grossCapturedPaise = capturedAgg._sum.amountPaise ?? 0;
  const refundedPaise = refundProcessedAgg._sum.amountPaise ?? 0;

  return NextResponse.json(
    {
      viewer: {
        id: auth.user.id,
        name: auth.user.name,
        role: auth.user.role,
      },
      permissions,
      event: {
        id: event.id,
        name: event.name,
        venue: event.venue,
        startsAt: event.startsAt,
        pricePaise: event.pricePaise,
        totalSeats: event.totalSeats,
      },
      metrics: {
        totalSeats: event.counts.total,
        availableSeats: event.counts.available,
        heldSeats: event.counts.held,
        confirmedSeats: event.counts.confirmed,
        grossCapturedPaise,
        refundedPaise,
        netRevenuePaise: Math.max(0, grossCapturedPaise - refundedPaise),
        capturedPaymentsCount: capturedAgg._count.id,
        processedRefundsCount: refundProcessedAgg._count.id,
        pendingRefundsCount: pendingRefunds,
        failedRefundsCount: failedRefunds,
        mismatchCount,
        checkedInCount,
        pendingOrdersCount,
      },
    },
    { headers: { "Cache-Control": "private, no-store, max-age=0" } }
  );
}
