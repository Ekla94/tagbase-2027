import Link from "next/link";
import { LiveSeatCountsView } from "@/components/LiveSeatCounts";
import { ReserveButton } from "@/components/ReserveButton";
import { getCurrentUser } from "@/lib/auth";
import {
  EVENT_DESCRIPTION,
  EVENT_NAME,
  EVENT_SLUG,
  EVENT_STARTS_AT_ISO,
  EVENT_VENUE,
  HOLD_MINUTES,
  TICKET_PRICE_PAISE,
  TOTAL_SEATS,
} from "@/lib/constants";
import { prisma } from "@/lib/db";
import { formatDateTimeIST, formatINRFromPaise } from "@/lib/format";
import {
  canReserveSeat,
  canViewOrganizerDashboard,
} from "@/lib/permissions";
import { getEventWithLiveCounts } from "@/lib/reservations";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const [user, event] = await Promise.all([
    getCurrentUser(),
    getEventWithLiveCounts(EVENT_SLUG),
  ]);

  const counts = event?.counts;

  const isAttendee = Boolean(user && canReserveSeat(user.role));

  // Check if the logged-in attendee already has an active PENDING or CONFIRMED booking
  const activeBooking =
    user && event && isAttendee
      ? await prisma.booking.findFirst({
          where: {
            userId: user.id,
            eventId: event.id,
            OR: [
              { status: "CONFIRMED" },
              { status: "PENDING", holdExpiresAt: { gt: new Date() } },
            ],
          },
          select: { id: true, status: true, bookingCode: true },
        })
      : null;

  const soldOut = Boolean(counts && counts.confirmed >= counts.total);
  const allHeld = Boolean(
    counts && !soldOut && counts.available === 0 && counts.held > 0
  );

  return (
    <main className="mx-auto flex min-h-[calc(100vh-61px)] max-w-3xl flex-col justify-center px-4 py-10 sm:px-6 sm:py-12">
      <span className="mb-3 inline-flex w-fit items-center rounded-full bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700">
        VIT Vellore · College Fest Ticketing
      </span>
      <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-5xl">
        {EVENT_NAME}
      </h1>
      <p className="mt-4 text-sm text-slate-600 sm:text-base">
        {EVENT_DESCRIPTION}
      </p>

      <dl className="mt-7 grid gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:grid-cols-2 sm:p-6">
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Date &amp; Time
          </dt>
          <dd className="mt-1 text-sm font-semibold text-slate-900">
            {formatDateTimeIST(EVENT_STARTS_AT_ISO)}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Venue
          </dt>
          <dd className="mt-1 text-sm font-semibold text-slate-900">
            {EVENT_VENUE}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Ticket Price
          </dt>
          <dd className="mt-1 text-sm font-semibold text-slate-900">
            {formatINRFromPaise(TICKET_PRICE_PAISE)} · {HOLD_MINUTES}-min seat
            hold
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Capacity
          </dt>
          <dd className="mt-1 text-sm font-semibold text-slate-900">
            {TOTAL_SEATS} seats total · 1 ticket per user
          </dd>
        </div>
      </dl>

      {counts && <LiveSeatCountsView initialCounts={counts} />}

      <div className="mt-6 flex flex-wrap items-start gap-3">
        {user ? (
          <>
            {activeBooking?.status === "CONFIRMED" ? (
              <Link
                href="/tickets"
                className="w-full rounded-xl bg-emerald-600 px-5 py-2.5 text-center text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 sm:w-auto"
              >
                View My Ticket ({activeBooking.bookingCode})
              </Link>
            ) : activeBooking?.status === "PENDING" ? (
              <Link
                href={`/checkout/${activeBooking.id}`}
                className="w-full rounded-xl bg-amber-600 px-5 py-2.5 text-center text-sm font-semibold text-white shadow-sm hover:bg-amber-700 sm:w-auto"
              >
                Resume Checkout ({activeBooking.bookingCode})
              </Link>
            ) : isAttendee ? (
              <ReserveButton
                disabled={soldOut || allHeld}
                disabledLabel={
                  soldOut
                    ? "Sold Out"
                    : allHeld
                      ? "All Seats Currently Held"
                      : undefined
                }
              />
            ) : null}

            {canViewOrganizerDashboard(user.role) && (
              <Link
                href="/organizer"
                className="w-full rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-center text-sm font-semibold text-slate-800 hover:bg-slate-50 sm:w-auto"
              >
                Open Organizer Dashboard
              </Link>
            )}

            <p className="w-full text-xs text-slate-500">
              Signed in as <strong>{user.name}</strong> ({user.role}).
              {!isAttendee &&
                " Staff/organizer accounts cannot reserve attendee seats."}
            </p>
          </>
        ) : (
          <>
            <Link
              href="/signup"
              className="w-full rounded-xl bg-indigo-600 px-5 py-2.5 text-center text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 sm:w-auto"
            >
              Sign up to Reserve
            </Link>
            <Link
              href="/login"
              className="w-full rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-center text-sm font-semibold text-slate-800 hover:bg-slate-50 sm:w-auto"
            >
              Log in
            </Link>
          </>
        )}
      </div>
    </main>
  );
}
