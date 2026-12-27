import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";
import {
  EVENT_DESCRIPTION,
  EVENT_NAME,
  EVENT_STARTS_AT_ISO,
  EVENT_VENUE,
  HOLD_MINUTES,
  TICKET_PRICE_PAISE,
  TOTAL_SEATS,
} from "@/lib/constants";
import { formatDateTimeIST, formatINRFromPaise } from "@/lib/format";
import { canViewOrganizerDashboard } from "@/lib/permissions";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const user = await getCurrentUser();

  return (
    <main className="mx-auto flex min-h-[calc(100vh-61px)] max-w-3xl flex-col justify-center px-6 py-12">
      <span className="mb-3 inline-flex w-fit items-center rounded-full bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700">
        VIT Vellore · College Fest Ticketing
      </span>
      <h1 className="text-4xl font-bold tracking-tight text-slate-900 sm:text-5xl">
        {EVENT_NAME}
      </h1>
      <p className="mt-4 text-base text-slate-600">{EVENT_DESCRIPTION}</p>

      <dl className="mt-8 grid gap-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:grid-cols-2">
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
            {formatINRFromPaise(TICKET_PRICE_PAISE)} · {HOLD_MINUTES}-min seat hold
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Capacity
          </dt>
          <dd className="mt-1 text-sm font-semibold text-slate-900">
            {TOTAL_SEATS} seats total
          </dd>
        </div>
      </dl>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        {user ? (
          <>
            <div className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm text-slate-700 shadow-sm">
              Signed in as <strong>{user.name}</strong> ({user.role})
            </div>
            {canViewOrganizerDashboard(user.role) && (
              <Link
                href="/organizer"
                className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700"
              >
                Open Organizer Dashboard
              </Link>
            )}
          </>
        ) : (
          <>
            <Link
              href="/signup"
              className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700"
            >
              Sign up as Attendee
            </Link>
            <Link
              href="/login"
              className="rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50"
            >
              Log in
            </Link>
          </>
        )}
      </div>

      <p className="mt-6 text-xs text-slate-500">
        Phase 2 auth &amp; RBAC ready. Seat reservations (Phase 3), Razorpay
        checkout (Phase 4), and QR tickets (Phase 5) come next.
      </p>
    </main>
  );
}
