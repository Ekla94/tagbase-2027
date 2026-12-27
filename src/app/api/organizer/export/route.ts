import { NextResponse } from "next/server";
import { requireOrganizerExport } from "@/lib/auth";
import { buildCsvDocument } from "@/lib/csv";
import { prisma } from "@/lib/db";
import { formatTimestampIST } from "@/lib/format";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireOrganizerExport();
  if (!auth.ok) return auth.response;

  const bookings = await prisma.booking.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      user: { select: { name: true, email: true } },
      seat: { select: { label: true } },
      checkedInBy: { select: { name: true } },
      payments: { orderBy: { createdAt: "desc" } },
      refunds: { orderBy: { createdAt: "desc" } },
    },
  });

  const headers = [
    "Booking Code",
    "Status",
    "Attendee Name",
    "Attendee Email",
    "Seat",
    "Original Seat #",
    "Amount (INR)",
    "Razorpay Order ID",
    "Payment ID",
    "Payment Status",
    "Payment Source",
    "Mismatch Reason",
    "Refund Status",
    "Refund Reason",
    "Refund Amount (INR)",
    "Checked In At (IST)",
    "Checked In By",
    "Created At (IST)",
  ];

  const rows = bookings.map((b) => {
    const captured = b.payments.find((p) => p.status === "CAPTURED");
    const pay = captured ?? b.payments[0];
    const refund = b.refunds[0];
    return [
      b.bookingCode,
      b.status,
      b.user.name,
      b.user.email,
      b.seat?.label ?? "",
      b.originalSeatNumber,
      (b.amountPaise / 100).toFixed(2),
      b.razorpayOrderId ?? "",
      pay?.razorpayPaymentId ?? "",
      pay?.status ?? "",
      pay?.source ?? "",
      pay?.mismatchReason ?? "",
      refund?.status ?? "",
      refund?.reason ?? "",
      refund ? (refund.amountPaise / 100).toFixed(2) : "",
      b.checkedInAt ? formatTimestampIST(b.checkedInAt) : "",
      b.checkedInBy?.name ?? "",
      formatTimestampIST(b.createdAt),
    ];
  });

  const csv = buildCsvDocument(headers, rows);

  await prisma.auditLog.create({
    data: {
      actorId: auth.user.id,
      action: "CSV_EXPORT",
      metadata: { rowCount: rows.length },
    },
  });

  return new NextResponse(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="tagbase-2027-bookings.csv"',
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
