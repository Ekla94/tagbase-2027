import { prisma } from "../src/lib/db";

async function main() {
  const counts = await prisma.$queryRaw<
    Array<{ status: string; count: bigint | number }>
  >`
    SELECT "status"::TEXT, COUNT(*)::bigint AS count
    FROM "seats"
    GROUP BY "status"
    ORDER BY "status"
  `;
  console.log("=== Seat Counts ===");
  for (const r of counts) {
    console.log(`  ${r.status}: ${Number(r.count)}`);
  }

  const bookings = await prisma.booking.findMany({
    orderBy: { createdAt: "desc" },
    take: 20,
    select: {
      id: true,
      bookingCode: true,
      status: true,
      originalSeatNumber: true,
      razorpayOrderId: true,
      holdExpiresAt: true,
      ticketToken: true,
      seat: { select: { label: true, status: true } },
      payments: {
        orderBy: { createdAt: "desc" },
        select: {
          razorpayPaymentId: true,
          amountPaise: true,
          status: true,
          source: true,
          mismatchReason: true,
        },
      },
      refunds: {
        select: {
          razorpayRefundId: true,
          amountPaise: true,
          status: true,
          reason: true,
          attempts: true,
          lastError: true,
        },
      },
    },
  });

  console.log(`\n=== Recent Bookings (${bookings.length}) ===`);
  for (const b of bookings) {
    console.log(
      `  ${b.bookingCode} | status=${b.status} | seat=${b.seat?.label ?? "NULL"} (orig #${b.originalSeatNumber}) | order=${b.razorpayOrderId ?? "none"} | hasTicket=${Boolean(b.ticketToken)}`
    );
    for (const p of b.payments) {
      console.log(
        `    payment: id=${p.razorpayPaymentId ?? "pending"} | amount=${p.amountPaise} | status=${p.status} | source=${p.source}${p.mismatchReason ? ` | mismatch=${p.mismatchReason}` : ""}`
      );
    }
    for (const r of b.refunds) {
      console.log(
        `    refund: id=${r.razorpayRefundId ?? "pending"} | amount=${r.amountPaise} | status=${r.status} | reason=${r.reason} | attempts=${r.attempts}${r.lastError ? ` | err=${r.lastError}` : ""}`
      );
    }
  }

  const events = await prisma.webhookEvent.findMany({
    orderBy: { receivedAt: "desc" },
    take: 20,
    select: {
      eventId: true,
      eventType: true,
      status: true,
      attempts: true,
      error: true,
      receivedAt: true,
      processedAt: true,
    },
  });

  console.log(`\n=== Recent webhook_events (${events.length}) ===`);
  for (const e of events) {
    console.log(
      `  ${e.eventType} | status=${e.status} | attempts=${e.attempts} | received=${e.receivedAt.toISOString()} | processed=${e.processedAt?.toISOString() ?? "NULL"}${e.error ? ` | err=${e.error}` : ""}`
    );
  }
}

main()
  .catch((err) => {
    console.error("Inspection failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
