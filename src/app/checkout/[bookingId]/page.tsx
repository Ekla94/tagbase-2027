import Link from "next/link";
import { redirect } from "next/navigation";
import { CheckoutClient } from "@/components/CheckoutClient";
import { getCurrentUser } from "@/lib/auth";
import { getBookingDetailForViewer } from "@/lib/reservations";

export const dynamic = "force-dynamic";

export default async function CheckoutPage({
  params,
}: {
  params: Promise<{ bookingId: string }>;
}) {
  const { bookingId } = await params;
  const user = await getCurrentUser();
  if (!user) {
    redirect(`/login?callbackUrl=${encodeURIComponent(`/checkout/${bookingId}`)}`);
  }

  const res = await getBookingDetailForViewer(bookingId, user);
  if (!res.ok) {
    return (
      <main className="mx-auto max-w-xl px-4 py-16">
        <div className="border-l-4 border-status-bad bg-surface p-6 sm:p-8">
          <p className="font-mono text-xs uppercase tracking-[0.14em] text-status-bad-text">
            {res.status === 404 ? "404 · Not Found" : "403 · Forbidden"}
          </p>
          <h1 className="mt-2 font-poster text-3xl uppercase text-fg">
            {res.status === 404 ? "Booking not found" : "Access denied"}
          </h1>
          <Link
            href="/"
            className="mt-6 inline-flex min-h-[44px] items-center rounded-[2px] bg-vermilion px-4 py-2 text-sm font-bold uppercase tracking-[0.05em] text-vermilion-ink hover:bg-vermilion-hover"
          >
            Back to event
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-10">
      <CheckoutClient
        initialBooking={{
          id: res.booking.id,
          bookingCode: res.booking.bookingCode,
          status: res.booking.status,
          seatLabel: res.booking.seat?.label ?? null,
          originalSeatNumber: res.booking.originalSeatNumber,
          amountPaise: res.booking.amountPaise,
          holdExpiresAt: res.booking.holdExpiresAt,
          serverTime: res.serverTime,
          attendeeName: res.booking.attendee.name,
          attendeeEmail: res.booking.attendee.email,
          hasTicket: res.booking.hasTicket,
        }}
      />
    </main>
  );
}
