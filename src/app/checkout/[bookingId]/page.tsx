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
    redirect(`/login?callbackUrl=/checkout/${bookingId}`);
  }

  const res = await getBookingDetailForViewer(bookingId, user);
  if (!res.ok) {
    return (
      <main className="mx-auto max-w-xl px-4 py-16 text-center">
        <div className="rounded-2xl border border-red-200 bg-white p-8 shadow-sm">
          <h1 className="text-2xl font-bold text-red-700">
            {res.status === 404 ? "Booking Not Found" : "403 — Forbidden"}
          </h1>
          <Link
            href="/"
            className="mt-6 inline-block rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white"
          >
            Back to event page
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-lg px-4 py-10">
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
