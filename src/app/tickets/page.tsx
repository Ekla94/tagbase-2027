import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { formatDateTimeIST, formatINRFromPaise, formatTimestampIST } from "@/lib/format";
import { listUserBookings } from "@/lib/reservations";

export const dynamic = "force-dynamic";

const BOOKING_BADGE_STYLES: Record<string, string> = {
  CONFIRMED: "border-emerald-200 bg-emerald-50 text-emerald-800",
  PENDING: "border-indigo-200 bg-indigo-50 text-indigo-800",
  EXPIRED: "border-slate-200 bg-slate-100 text-slate-700",
  CANCELLED: "border-slate-200 bg-slate-100 text-slate-700",
  FAILED: "border-red-200 bg-red-50 text-red-700",
  REFUND_REQUIRED: "border-amber-200 bg-amber-50 text-amber-900",
  REFUNDED: "border-sky-200 bg-sky-50 text-sky-800",
};

export default async function MyTicketsPage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login?callbackUrl=/tickets");
  }

  const { bookings } = await listUserBookings(user.id);

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
            My Tickets
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Your Tagbase 2027 bookings, payment statuses, and downloadable QR
            passes.
          </p>
        </div>
        <Link
          href="/"
          className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Event Page
        </Link>
      </div>

      {bookings.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
          <p className="text-base font-semibold text-slate-900">
            No bookings yet
          </p>
          <p className="mt-1 text-sm text-slate-600">
            Head back to the event page to reserve your seat.
          </p>
          <Link
            href="/"
            className="mt-5 inline-block rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Browse Event
          </Link>
        </div>
      ) : (
        <div className="mt-6 space-y-5">
          {bookings.map((b) => {
            const isConfirmedWithTicket =
              b.status === "CONFIRMED" && Boolean(b.ticketToken);
            const capturedPayment = b.payments.find((p) => p.status === "CAPTURED");
            const latestPayment = capturedPayment ?? b.payments[0] ?? null;
            const latestRefund = b.refunds[0] ?? null;

            return (
              <article
                key={b.id}
                className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
                  <div>
                    <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                      Booking ID
                    </p>
                    <p className="font-mono text-base font-bold text-slate-900">
                      {b.bookingCode}
                    </p>
                  </div>
                  <span
                    className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold ${
                      BOOKING_BADGE_STYLES[b.status] ??
                      BOOKING_BADGE_STYLES.EXPIRED
                    }`}
                  >
                    {b.status}
                  </span>
                </div>

                <div className="grid gap-6 p-5 sm:grid-cols-[1fr_auto]">
                  <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                    <div>
                      <dt className="text-xs text-slate-500">Event</dt>
                      <dd className="font-medium text-slate-900">
                        {b.event.name}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-slate-500">Date &amp; Time</dt>
                      <dd className="font-medium text-slate-900">
                        {formatDateTimeIST(b.event.startsAt)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-slate-500">Seat</dt>
                      <dd className="font-semibold text-slate-900">
                        {b.seat?.label ?? `#${b.originalSeatNumber} (released)`}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-slate-500">Price</dt>
                      <dd className="font-medium text-slate-900">
                        {formatINRFromPaise(b.amountPaise)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-slate-500">Payment Status</dt>
                      <dd className="font-medium text-slate-900">
                        {latestPayment ? latestPayment.status : "UNPAID"}
                        {latestPayment?.razorpayPaymentId && (
                          <span className="mt-0.5 block font-mono text-[11px] text-slate-500">
                            {latestPayment.razorpayPaymentId}
                          </span>
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-slate-500">Check-in Status</dt>
                      <dd className="font-medium text-slate-900">
                        {b.checkedInAt ? (
                          <span className="text-emerald-700">
                            Checked in ({formatTimestampIST(b.checkedInAt)})
                          </span>
                        ) : (
                          <span className="text-slate-600">Not checked in</span>
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-slate-500">Refund Status</dt>
                      <dd className="font-medium text-slate-900">
                        {latestRefund
                          ? `${latestRefund.status} (${formatINRFromPaise(
                              latestRefund.amountPaise
                            )})`
                          : "None"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-slate-500">Booked At</dt>
                      <dd className="text-xs font-medium text-slate-700">
                        {formatTimestampIST(b.createdAt)}
                      </dd>
                    </div>
                  </dl>

                  <div className="flex flex-col items-center justify-center rounded-xl border border-slate-200 bg-slate-50 p-4 sm:w-52">
                    {isConfirmedWithTicket ? (
                      <>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={`/api/bookings/${b.id}/qr`}
                          alt={`Entry QR code for booking ${b.bookingCode}`}
                          width={168}
                          height={168}
                          className="h-42 w-42 rounded-lg border border-slate-200 bg-white p-1"
                        />
                        <a
                          href={`/api/bookings/${b.id}/qr?download=1`}
                          className="mt-3 w-full rounded-lg bg-indigo-600 px-3 py-2 text-center text-xs font-semibold text-white hover:bg-indigo-700"
                        >
                          Download QR PNG
                        </a>
                        <p className="mt-2 text-center text-[11px] text-slate-500">
                          Signed random token · no personal data inside QR
                        </p>
                      </>
                    ) : b.status === "PENDING" ? (
                      <div className="space-y-3 text-center">
                        <p className="text-xs font-medium text-indigo-800">
                          Hold active — complete payment to unlock your QR
                          ticket.
                        </p>
                        <Link
                          href={`/checkout/${b.id}`}
                          className="block rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                        >
                          Resume Checkout
                        </Link>
                      </div>
                    ) : (
                      <div className="text-center">
                        <p className="text-xs font-semibold text-slate-700">
                          No valid QR ticket
                        </p>
                        <p className="mt-1 text-[11px] text-slate-500">
                          Tickets are only issued for confirmed bookings.
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </main>
  );
}
