import Link from "next/link";
import { redirect } from "next/navigation";
import {
  TicketCarousel,
  type TicketPassView,
} from "@/components/TicketCarousel";
import { getCurrentUser } from "@/lib/auth";
import { listUserBookings } from "@/lib/reservations";

export const dynamic = "force-dynamic";

export default async function MyTicketsPage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login?callbackUrl=/tickets");
  }

  const { bookings } = await listUserBookings(user.id);

  const passes: TicketPassView[] = bookings.map((b) => {
    const capturedPayment = b.payments.find((p) => p.status === "CAPTURED");
    const latestPayment = capturedPayment ?? b.payments[0] ?? null;
    const latestRefund = b.refunds[0] ?? null;

    return {
      id: b.id,
      bookingCode: b.bookingCode,
      status: b.status,
      eventName: b.event.name,
      eventStartsAt: b.event.startsAt.toISOString(),
      eventVenue: b.event.venue,
      seatLabel: b.seat?.label ?? null,
      originalSeatNumber: b.originalSeatNumber,
      amountPaise: b.amountPaise,
      paymentStatus: latestPayment ? latestPayment.status : "UNPAID",
      razorpayPaymentId: latestPayment?.razorpayPaymentId ?? null,
      checkedInAt: b.checkedInAt?.toISOString() ?? null,
      refundStatus: latestRefund?.status ?? null,
      refundAmountPaise: latestRefund?.amountPaise ?? null,
      createdAt: b.createdAt.toISOString(),
      hasTicket: Boolean(b.ticketToken) && b.status === "CONFIRMED",
    };
  });

  return (
    <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6 sm:py-10">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-rule pb-5">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
            Your Passes
          </p>
          <h1 className="mt-1 font-poster text-4xl uppercase leading-[0.9] text-fg sm:text-5xl">
            My Tickets
          </h1>
        </div>
        <Link
          href="/"
          className="inline-flex min-h-[44px] items-center border border-rule-strong px-4 text-xs font-semibold uppercase tracking-[0.08em] text-fg hover:border-fg hover:bg-surface"
        >
          Event Page
        </Link>
      </header>

      <div className="mt-7">
        {passes.length === 0 ? (
          <div className="border-t border-b border-rule py-12">
            <p className="text-lg font-semibold text-fg">No bookings yet</p>
            <p className="mt-1 text-sm text-muted">
              Head back to the event page to reserve a seat.
            </p>
            <Link
              href="/"
              className="mt-5 inline-flex min-h-[48px] items-center rounded-[2px] bg-vermilion px-5 text-sm font-bold uppercase tracking-[0.05em] text-vermilion-ink hover:bg-vermilion-hover"
            >
              Reserve Seat
            </Link>
          </div>
        ) : (
          <TicketCarousel passes={passes} />
        )}
      </div>
    </main>
  );
}
