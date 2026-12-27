import Link from "next/link";
import { InteractiveNetworkBg } from "@/components/InteractiveNetworkBg";
import { LiveSeatCountsView } from "@/components/LiveSeatCounts";
import { ReserveButton } from "@/components/ReserveButton";
import { TicketStub } from "@/components/TicketStub";
import {
  formatPosterDateIST,
  formatPosterTimeIST,
} from "@/components/ui-format";
import { getCurrentUser } from "@/lib/auth";
import {
  EVENT_NAME,
  EVENT_SLUG,
  EVENT_STARTS_AT_ISO,
  EVENT_VENUE,
  HOLD_MINUTES,
  TICKET_PRICE_PAISE,
  TOTAL_SEATS,
} from "@/lib/constants";
import { prisma } from "@/lib/db";
import { formatINRFromPaise } from "@/lib/format";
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

  const dateLabel = formatPosterDateIST(EVENT_STARTS_AT_ISO);
  const timeLabel = formatPosterTimeIST(EVENT_STARTS_AT_ISO);
  const priceLabel = formatINRFromPaise(TICKET_PRICE_PAISE);

  const ticketStubAction = user ? (
    activeBooking?.status === "CONFIRMED" ? (
      <div className="space-y-2">
        <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-status-ok">
          Confirmed
        </p>
        <Link
          href="/tickets"
          className="flex min-h-[48px] w-full items-center justify-center rounded-[2px] bg-vermilion px-4 py-3 text-center text-sm font-bold uppercase tracking-[0.05em] text-vermilion-ink hover:bg-vermilion-hover"
        >
          View Ticket
        </Link>
        <p className="font-mono text-xs text-ticket-muted tabular-nums">
          {activeBooking.bookingCode}
        </p>
      </div>
    ) : activeBooking?.status === "PENDING" ? (
      <div className="space-y-2">
        <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-ticket-muted">
          Hold Active
        </p>
        <Link
          href={`/checkout/${activeBooking.id}`}
          className="flex min-h-[48px] w-full items-center justify-center rounded-[2px] bg-vermilion px-4 py-3 text-center text-sm font-bold uppercase tracking-[0.05em] text-vermilion-ink hover:bg-vermilion-hover"
        >
          Resume Pay
        </Link>
        <p className="font-mono text-xs text-ticket-muted tabular-nums">
          {activeBooking.bookingCode}
        </p>
      </div>
    ) : isAttendee ? (
      <ReserveButton
        disabled={soldOut || allHeld}
        disabledLabel={soldOut ? "Sold Out" : allHeld ? "All Held" : undefined}
      />
    ) : (
      <div className="space-y-2">
        <p className="text-xs font-medium leading-snug text-ticket-muted">
          Staff accounts cannot reserve attendee seats.
        </p>
        {canViewOrganizerDashboard(user.role) && (
          <Link
            href="/organizer"
            className="flex min-h-[48px] w-full items-center justify-center rounded-[2px] bg-vermilion px-4 py-3 text-center text-xs font-bold uppercase tracking-[0.06em] text-vermilion-ink hover:bg-vermilion-hover"
          >
            Open Organizer
          </Link>
        )}
      </div>
    )
  ) : (
    <div className="space-y-2">
      <Link
        href="/signup"
        className="flex min-h-[48px] w-full items-center justify-center rounded-[2px] bg-vermilion px-4 py-3 text-center text-sm font-bold uppercase tracking-[0.05em] text-vermilion-ink hover:bg-vermilion-hover"
      >
        Get Ticket
      </Link>
      <Link
        href="/login"
        className="flex min-h-[44px] w-full items-center justify-center border border-ticket-fg px-3 py-2 text-center text-xs font-semibold uppercase tracking-[0.06em] text-ticket-fg hover:bg-ticket"
      >
        Log in
      </Link>
    </div>
  );

  return (
    <>
      <InteractiveNetworkBg />
      <main className="relative z-10 mx-auto max-w-6xl px-4 pb-10 pt-4 sm:px-6 sm:pt-5">
      {/* Gig-poster masthead: mask reveal on eyebrow & headline (visible by default) */}
      <header className="border-b border-rule pb-4 sm:pb-5">
        <div className="tb-enter-eyebrow flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-[0.16em] text-muted sm:text-[11px]">
          <span>{EVENT_VENUE}</span>
          <span className="tabular-nums">{TOTAL_SEATS} Seats</span>
        </div>

        <h1 className="tb-enter-headline mt-2 font-poster text-[clamp(3rem,12vw,7rem)] uppercase leading-[0.86] tracking-[-0.01em] text-fg sm:mt-2.5">
          {EVENT_NAME}
        </h1>
      </header>

      {/* Balanced asymmetric layout: ticket + plain steps (left) | live counts + compact map (right) */}
      <div className="mt-5 grid min-w-0 gap-8 sm:mt-6 lg:grid-cols-[1.3fr_0.85fr] lg:items-start lg:gap-10">
        <section aria-label="Event ticket" className="min-w-0 space-y-6">
          <TicketStub
            eyebrow="ADMIT ONE"
            title={EVENT_NAME}
            subtitle={EVENT_VENUE}
            seatLabel="PRICE"
            seatDisplay={priceLabel}
            stub={ticketStubAction}
            stubCaption="1 per person · Auto seat"
            className="tb-enter-ticket"
          >
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2.5 text-xs sm:grid-cols-3">
              <div>
                <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-ticket-muted">
                  Date
                </dt>
                <dd className="mt-0.5 font-semibold text-ticket-fg tabular-nums">
                  {dateLabel}
                </dd>
              </div>
              <div>
                <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-ticket-muted">
                  Time
                </dt>
                <dd className="mt-0.5 font-semibold text-ticket-fg tabular-nums">
                  {timeLabel}
                </dd>
              </div>
              <div className="col-span-2 sm:col-span-1">
                <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-ticket-muted">
                  Hold Time
                </dt>
                <dd className="mt-0.5 font-mono font-semibold text-ticket-fg tabular-nums">
                  {HOLD_MINUTES} min
                </dd>
              </div>
            </dl>
          </TicketStub>

          {/* Plain human steps (zero technical jargon) */}
          <ol
            data-bg-exclude
            className="grid grid-cols-1 gap-4 border-t border-rule pt-5 text-sm sm:grid-cols-3"
          >
            <li>
              <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-muted">
                Step 1
              </p>
              <p className="mt-1 font-semibold text-fg">Reserve a seat</p>
              <p className="mt-0.5 text-xs leading-relaxed text-muted">
                You get {HOLD_MINUTES} minutes to finish paying. Closing the
                window keeps your hold.
              </p>
            </li>
            <li>
              <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-muted">
                Step 2
              </p>
              <p className="mt-1 font-semibold text-fg">Pay {priceLabel}</p>
              <p className="mt-0.5 text-xs leading-relaxed text-muted">
                Complete checkout in Razorpay Test Mode using UPI or a test
                card.
              </p>
            </li>
            <li>
              <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-muted">
                Step 3
              </p>
              <p className="mt-1 font-semibold text-fg">Show your QR</p>
              <p className="mt-0.5 text-xs leading-relaxed text-muted">
                Download your pass from My Tickets and scan it at the door.
              </p>
            </li>
          </ol>

          {/* Thin-rule event rules strip fills desktop balance cleanly with real facts only */}
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-rule pt-4 font-mono text-[11px] uppercase tracking-[0.1em] text-muted">
            <span>Razorpay Test Mode</span>
            <span>One ticket per account</span>
            {user && (
              <span className="text-fg">
                Signed in: {user.name} ({user.role})
              </span>
            )}
          </div>
        </section>

        <aside aria-label="Live seat availability">
          {counts ? (
            <LiveSeatCountsView initialCounts={counts} />
          ) : (
            <p className="border-t border-rule pt-4 text-sm text-muted">
              Seat counts are temporarily unavailable.
            </p>
          )}
        </aside>
      </div>
    </main>
    </>
  );
}
