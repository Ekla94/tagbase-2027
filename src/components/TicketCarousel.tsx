"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { formatINRFromPaise, formatTimestampIST } from "@/lib/format";
import { CheckmarkDraw } from "./CheckmarkDraw";
import { DecodeText } from "./DecodeText";
import { TicketStub } from "./TicketStub";
import { formatPosterDateIST, formatPosterTimeIST } from "./ui-format";

export interface TicketPassView {
  id: string;
  bookingCode: string;
  status: string;
  eventName: string;
  eventStartsAt: string;
  eventVenue: string;
  seatLabel: string | null;
  originalSeatNumber: number;
  amountPaise: number;
  paymentStatus: string;
  razorpayPaymentId: string | null;
  checkedInAt: string | null;
  refundStatus: string | null;
  refundAmountPaise: number | null;
  createdAt: string;
  hasTicket: boolean;
}

const STATUS_STYLE: Record<string, string> = {
  CONFIRMED: "border-status-ok bg-status-ok-bg text-status-ok-text",
  PENDING: "border-status-warn bg-status-warn-bg text-status-warn-text",
  EXPIRED: "border-rule-strong bg-surface text-muted",
  CANCELLED: "border-rule-strong bg-surface text-muted",
  FAILED: "border-status-bad bg-status-bad-bg text-status-bad-text",
  REFUND_REQUIRED: "border-status-warn bg-status-warn-bg text-status-warn-text",
  REFUNDED: "border-rule-strong bg-surface text-fg",
};

function PassCard({ pass }: { pass: TicketPassView }) {
  const isValid = pass.status === "CONFIRMED" && pass.hasTicket;
  const badge = (
    <span
      className={`inline-flex items-center gap-1.5 border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] ${
        STATUS_STYLE[pass.status] ?? STATUS_STYLE.EXPIRED
      }`}
    >
      {isValid && <CheckmarkDraw className="h-3.5 w-3.5" />}
      {pass.status}
    </span>
  );

  // QR MUST always stay on pure #FFFFFF white, flat, unanimated, with wide quiet zone!
  const stub = isValid ? (
    <div className="flex flex-col items-center gap-3">
      <div className="bg-white p-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={`/api/bookings/${pass.id}/qr`}
          alt={`Entry QR code for booking ${pass.bookingCode}`}
          width={168}
          height={168}
          className="block h-[156px] w-[156px] bg-white"
        />
      </div>
      <a
        href={`/api/bookings/${pass.id}/qr?download=1`}
        className="flex min-h-[44px] w-full items-center justify-center rounded-[2px] bg-vermilion px-3 py-2 text-center text-xs font-bold uppercase tracking-[0.06em] text-vermilion-ink hover:bg-vermilion-hover"
      >
        Download QR
      </a>
    </div>
  ) : pass.status === "PENDING" ? (
    <div className="space-y-3 text-center">
      <p className="text-xs font-medium text-ticket-fg">
        Finish payment to unlock your QR pass.
      </p>
      <Link
        href={`/checkout/${pass.id}`}
        className="flex min-h-[44px] w-full items-center justify-center rounded-[2px] bg-vermilion px-3 py-2 text-center text-xs font-bold uppercase tracking-[0.06em] text-vermilion-ink hover:bg-vermilion-hover"
      >
        Resume Pay
      </Link>
    </div>
  ) : (
    <div className="space-y-1 text-center">
      <p className="font-mono text-xs font-semibold uppercase tracking-[0.12em] text-ticket-fg">
        No Valid QR
      </p>
      <p className="text-[11px] leading-snug text-ticket-muted">
        Issued only for confirmed bookings.
      </p>
    </div>
  );

  return (
    <TicketStub
      eyebrow={`PASS · ${pass.bookingCode}`}
      title={pass.eventName}
      subtitle={pass.eventVenue}
      seatLabel={pass.seatLabel ? "SEAT" : "ORIG"}
      seatDisplay={pass.seatLabel ?? `#${pass.originalSeatNumber}`}
      decodeSeat
      badge={badge}
      stub={stub}
      stubCaption={isValid ? "Scan at gate" : pass.status}
    >
      <dl className="grid grid-cols-2 gap-x-5 gap-y-3 text-xs sm:grid-cols-3">
        <div>
          <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-ticket-muted">
            Booking ID
          </dt>
          <dd className="mt-0.5 font-mono font-semibold text-ticket-fg">
            <DecodeText text={pass.bookingCode} />
          </dd>
        </div>
        <div>
          <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-ticket-muted">
            Date &amp; Time
          </dt>
          <dd className="mt-0.5 font-semibold text-ticket-fg tabular-nums">
            {formatPosterDateIST(pass.eventStartsAt)},{" "}
            {formatPosterTimeIST(pass.eventStartsAt)}
          </dd>
        </div>
        <div>
          <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-ticket-muted">
            Payment
          </dt>
          <dd className="mt-0.5 font-semibold text-ticket-fg">
            {pass.paymentStatus} · {formatINRFromPaise(pass.amountPaise)}
            {pass.razorpayPaymentId && (
              <span className="mt-0.5 block break-all font-mono text-[10px] font-normal text-ticket-muted">
                {pass.razorpayPaymentId}
              </span>
            )}
          </dd>
        </div>
        <div>
          <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-ticket-muted">
            Check-in
          </dt>
          <dd className="mt-0.5 font-semibold text-ticket-fg">
            {pass.checkedInAt
              ? `Checked in (${formatTimestampIST(pass.checkedInAt)})`
              : "Not checked in"}
          </dd>
        </div>
        <div>
          <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-ticket-muted">
            Refund
          </dt>
          <dd className="mt-0.5 font-semibold text-ticket-fg">
            {pass.refundStatus
              ? `${pass.refundStatus}${
                  pass.refundAmountPaise
                    ? ` (${formatINRFromPaise(pass.refundAmountPaise)})`
                    : ""
                }`
              : "None"}
          </dd>
        </div>
        <div>
          <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-ticket-muted">
            Booked
          </dt>
          <dd className="mt-0.5 text-[11px] font-medium text-ticket-muted tabular-nums">
            {formatTimestampIST(pass.createdAt)}
          </dd>
        </div>
      </dl>
    </TicketStub>
  );
}

/**
 * Micro-interaction 8: Carousel depth for multiple bookings.
 * Current pass sits flat in front (QR is strictly flat, unanimated, pure white);
 * past passes stack behind with subtle offset. Supports swipe, buttons & Arrow keys.
 */
export function TicketCarousel({ passes }: { passes: TicketPassView[] }) {
  // Default to the first active/confirmed pass if one exists
  const initialIndex = Math.max(
    0,
    passes.findIndex((p) => p.status === "CONFIRMED" || p.status === "PENDING")
  );
  const [activeIndex, setActiveIndex] = useState(initialIndex);
  const dragStartXRef = useRef<number | null>(null);

  if (passes.length === 1) {
    return <PassCard pass={passes[0]} />;
  }

  function prev() {
    setActiveIndex((i) => (i > 0 ? i - 1 : passes.length - 1));
  }

  function next() {
    setActiveIndex((i) => (i < passes.length - 1 ? i + 1 : 0));
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      prev();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      next();
    }
  }

  const current = passes[activeIndex];
  const behindCount = Math.min(2, passes.length - 1);

  return (
    <div
      tabIndex={0}
      onKeyDown={handleKeyDown}
      aria-label="Booking passes carousel. Use left and right arrow keys to switch passes."
      className="space-y-4 focus-visible:outline-2 focus-visible:outline-offset-4"
      onPointerDown={(e) => {
        dragStartXRef.current = e.clientX;
      }}
      onPointerUp={(e) => {
        if (dragStartXRef.current === null) return;
        const delta = e.clientX - dragStartXRef.current;
        dragStartXRef.current = null;
        if (delta > 50) prev();
        else if (delta < -50) next();
      }}
    >
      {/* Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule pb-3">
        <p className="font-mono text-xs uppercase tracking-[0.12em] text-muted tabular-nums">
          Pass {activeIndex + 1} of {passes.length}
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={prev}
            aria-label="Previous booking pass"
            className="inline-flex h-11 w-11 items-center justify-center border border-rule-strong text-fg hover:border-fg hover:bg-surface"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={next}
            aria-label="Next booking pass"
            className="inline-flex h-11 w-11 items-center justify-center border border-rule-strong text-fg hover:border-fg hover:bg-surface"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Stacked depth layers behind the active flat pass */}
      <div className="relative pb-4">
        {behindCount >= 2 && (
          <div
            aria-hidden="true"
            className="absolute inset-x-4 bottom-0 top-4 border border-rule-strong bg-surface opacity-70"
          />
        )}
        {behindCount >= 1 && (
          <div
            aria-hidden="true"
            className="absolute inset-x-2 bottom-2 top-2 border border-rule-strong bg-surface opacity-90"
          />
        )}
        <div className="relative z-10">
          <PassCard key={current.id} pass={current} />
        </div>
      </div>

      {/* Quick index selector */}
      <ul className="flex flex-wrap gap-2">
        {passes.map((p, idx) => (
          <li key={p.id}>
            <button
              type="button"
              onClick={() => setActiveIndex(idx)}
              aria-current={idx === activeIndex ? "true" : undefined}
              className={`min-h-[40px] border px-3 py-1 font-mono text-[11px] uppercase tracking-[0.08em] ${
                idx === activeIndex
                  ? "border-fg bg-fg text-bg"
                  : "border-rule text-muted hover:border-fg hover:text-fg"
              }`}
            >
              {p.bookingCode} · {p.status}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
