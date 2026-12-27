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

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center px-6 py-16">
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

      <p className="mt-6 text-xs text-slate-500">
        Phase 1 foundation ready. Auth, reservations, Razorpay checkout, QR
        tickets, and organizer dashboard come in the next phases.
      </p>
    </main>
  );
}
