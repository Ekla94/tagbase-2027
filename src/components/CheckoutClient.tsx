"use client";

import { ArrowRight, Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Script from "next/script";
import { useEffect, useMemo, useState } from "react";
import { EVENT_NAME, TICKET_PRICE_PAISE } from "@/lib/constants";
import { formatINRFromPaise } from "@/lib/format";
import { CheckmarkDraw } from "./CheckmarkDraw";
import { CopyButton } from "./CopyButton";
import { DecodeText } from "./DecodeText";
import { IconSwap } from "./IconSwap";
import { OdometerNumber } from "./OdometerNumber";
import { TicketStub } from "./TicketStub";
import { useToast } from "./ToastProvider";

interface RazorpayHandlerResponse {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

interface RazorpayInstance {
  open(): void;
  on(
    event: "payment.failed",
    handler: (resp: { error?: { description?: string } }) => void
  ): void;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => RazorpayInstance;
  }
}

export interface CheckoutBookingView {
  id: string;
  bookingCode: string;
  status: string;
  seatLabel: string | null;
  originalSeatNumber: number;
  amountPaise: number;
  holdExpiresAt: string;
  serverTime: string;
  attendeeName: string;
  attendeeEmail: string;
  hasTicket: boolean;
}

export function CheckoutClient({
  initialBooking,
}: {
  initialBooking: CheckoutBookingView;
}) {
  const router = useRouter();
  const { pushToast } = useToast();
  const [booking, setBooking] = useState(initialBooking);
  const [sdkReady, setSdkReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [confirmPulse, setConfirmPulse] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const clockOffsetMs = useMemo(() => {
    return Date.parse(initialBooking.serverTime) - Date.now();
  }, [initialBooking.serverTime]);

  const [secondsLeft, setSecondsLeft] = useState(() => {
    const remaining =
      Date.parse(initialBooking.holdExpiresAt) -
      Date.parse(initialBooking.serverTime);
    return Math.max(0, Math.floor(remaining / 1000));
  });

  useEffect(() => {
    if (booking.status !== "PENDING") return;
    const tick = () => {
      const approxServerNow = Date.now() + clockOffsetMs;
      const remaining = Date.parse(booking.holdExpiresAt) - approxServerNow;
      setSecondsLeft(Math.max(0, Math.floor(remaining / 1000)));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [booking.holdExpiresAt, booking.status, clockOffsetMs]);

  useEffect(() => {
    if (booking.status !== "PENDING" && booking.status !== "REFUND_REQUIRED") {
      return;
    }
    const poll = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/bookings/${booking.id}`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = await res.json();
        if (data?.booking && data.booking.status !== booking.status) {
          setBooking((prev) => ({
            ...prev,
            status: data.booking.status,
            seatLabel: data.booking.seat?.label ?? null,
            hasTicket: Boolean(data.booking.hasTicket),
          }));
          router.refresh();
        }
      } catch {
        // ignore transient poll errors
      }
    }, 4000);
    return () => window.clearInterval(poll);
  }, [booking.id, booking.status, router]);

  const mm = String(Math.floor(secondsLeft / 60)).padStart(2, "0");
  const ss = String(secondsLeft % 60).padStart(2, "0");
  const isExpired = booking.status === "PENDING" && secondsLeft <= 0;
  const effectiveStatus = isExpired ? "EXPIRED" : booking.status;

  async function handlePay() {
    setError(null);
    setMessage(null);
    setBusy(true);

    try {
      const orderRes = await fetch(`/api/bookings/${booking.id}/order`, {
        method: "POST",
      });
      const orderData = await orderRes.json().catch(() => ({}));
      if (!orderRes.ok) {
        const msg = orderData.error ?? "Could not start payment order.";
        setError(msg);
        pushToast("error", msg);
        return;
      }

      if (!window.Razorpay) {
        setError("Payment SDK is still loading. Please try again in a second.");
        return;
      }

      const rzp = new window.Razorpay({
        key: orderData.keyId,
        amount: orderData.amountPaise,
        currency: orderData.currency,
        name: EVENT_NAME,
        description: `Seat ${booking.seatLabel ?? booking.originalSeatNumber} (${booking.bookingCode})`,
        order_id: orderData.orderId,
        prefill: {
          name: booking.attendeeName,
          email: booking.attendeeEmail,
        },
        theme: { color: "#ff4d1f" },
        modal: {
          ondismiss: () => {
            setMessage(
              "Checkout closed. Your seat hold stays active until 00:00."
            );
          },
        },
        handler: async (response: RazorpayHandlerResponse) => {
          setVerifying(true);
          setMessage("Verifying payment with the server...");
          try {
            const verifyRes = await fetch("/api/payments/verify", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                bookingId: booking.id,
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
              }),
            });
            const verifyData = await verifyRes.json().catch(() => ({}));
            if (verifyRes.ok) {
              setBooking((prev) => ({
                ...prev,
                status: verifyData.bookingStatus ?? "CONFIRMED",
                hasTicket: true,
              }));
              setConfirmPulse(true);
              setMessage(
                verifyData.message ?? "Payment verified and confirmed."
              );
              pushToast("success", "Ticket confirmed.");
              router.refresh();
            } else {
              const msg =
                verifyData.message ??
                verifyData.error ??
                "Verification pending — webhook/reconciliation will update this automatically.";
              setError(msg);
              if (verifyData.bookingStatus) {
                setBooking((prev) => ({
                  ...prev,
                  status: verifyData.bookingStatus,
                }));
              }
            }
          } finally {
            setVerifying(false);
          }
        },
      });

      rzp.on("payment.failed", (resp) => {
        const msg = `Payment failed${
          resp.error?.description ? `: ${resp.error.description}` : ""
        }. Your hold stays active until the timer ends so you can retry.`;
        setError(msg);
        pushToast("error", "Payment failed. You can retry before the hold expires.");
      });

      rzp.open();
    } catch {
      const msg = "Network error while opening checkout. Your seat hold is safe.";
      setError(msg);
      pushToast("error", msg);
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel() {
    setError(null);
    setMessage(null);
    setCancelling(true);
    try {
      const res = await fetch(`/api/bookings/${booking.id}/cancel`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error ?? "Could not cancel booking.";
        setError(msg);
        pushToast("error", msg);
        return;
      }
      setBooking((prev) => ({
        ...prev,
        status: data.status ?? "CANCELLED",
        seatLabel: null,
      }));
      setMessage("Booking cancelled and seat released.");
      pushToast("info", "Hold cancelled and seat released.");
      router.refresh();
    } catch {
      setError("Network error while cancelling.");
      pushToast("error", "Network error while cancelling.");
    } finally {
      setCancelling(false);
    }
  }

  const priceLabel = formatINRFromPaise(TICKET_PRICE_PAISE);
  const badgeStyle: Record<string, string> = {
    PENDING: "border-status-warn text-status-warn-text bg-status-warn-bg",
    CONFIRMED: "border-status-ok text-status-ok-text bg-status-ok-bg",
    EXPIRED: "border-rule-strong text-muted bg-surface",
    CANCELLED: "border-rule-strong text-muted bg-surface",
    FAILED: "border-status-bad text-status-bad-text bg-status-bad-bg",
    REFUND_REQUIRED: "border-status-warn text-status-warn-text bg-status-warn-bg",
    REFUNDED: "border-rule-strong text-fg bg-surface",
    SOLD_OUT: "border-status-bad text-status-bad-text bg-status-bad-bg",
    ALL_SEATS_HELD: "border-status-warn text-status-warn-text bg-status-warn-bg",
  };

  const seatDisplay = booking.seatLabel ?? `#${booking.originalSeatNumber}`;

  const stubContent =
    effectiveStatus === "PENDING" ? (
      <div className="space-y-4">
        <button
          type="button"
          onClick={handlePay}
          disabled={busy || verifying || !sdkReady}
          className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-[2px] bg-vermilion px-4 py-3 text-sm font-bold uppercase tracking-[0.06em] text-vermilion-ink hover:bg-vermilion-hover disabled:cursor-not-allowed disabled:bg-ticket-rule disabled:text-ticket-muted"
        >
          <span>
            {verifying
              ? "Verifying..."
              : busy
                ? "Opening..."
                : `Pay ${priceLabel}`}
          </span>
          <IconSwap
            active={busy || verifying}
            className="h-4 w-4"
            first={<ArrowRight className="h-4 w-4" />}
            second={<Loader2 className="h-4 w-4 animate-spin" />}
          />
        </button>
        {/* Phase 10 #7: Cancel clearly separated from primary Pay button */}
        <div className="border-t border-ticket-rule pt-3">
          <button
            type="button"
            onClick={handleCancel}
            disabled={cancelling || busy || verifying}
            className="flex min-h-[44px] w-full items-center justify-center gap-2 border border-ticket-rule px-3 py-2 text-xs font-semibold uppercase tracking-[0.06em] text-ticket-muted transition-[border-color,color] duration-[var(--tb-dur-fast)] hover:border-ticket-fg hover:text-ticket-fg disabled:opacity-50"
          >
            {cancelling && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{cancelling ? "Cancelling..." : "Cancel Hold"}</span>
          </button>
        </div>
      </div>
    ) : effectiveStatus === "CONFIRMED" ? (
      <div className={`space-y-3 text-center ${confirmPulse ? "tb-pulse-confirm" : ""}`}>
        <div className="flex justify-center text-status-ok">
          <CheckmarkDraw className="h-9 w-9" />
        </div>
        <p className="font-mono text-xs font-semibold uppercase tracking-[0.12em] text-ticket-fg">
          Paid &amp; Issued
        </p>
        <Link
          href="/tickets"
          className="flex min-h-[48px] w-full items-center justify-center rounded-[2px] bg-vermilion px-4 py-2.5 text-xs font-bold uppercase tracking-[0.06em] text-vermilion-ink hover:bg-vermilion-hover"
        >
          View QR Pass
        </Link>
      </div>
    ) : (
      <div className="space-y-2.5 text-center">
        <p className="font-mono text-xs font-semibold uppercase tracking-[0.12em] text-ticket-muted">
          No Active Hold
        </p>
        <Link
          href={
            effectiveStatus === "REFUND_REQUIRED" ||
            effectiveStatus === "REFUNDED"
              ? "/tickets"
              : "/"
          }
          className="flex min-h-[48px] w-full items-center justify-center rounded-[2px] bg-vermilion px-4 py-2.5 text-xs font-bold uppercase tracking-[0.06em] text-vermilion-ink hover:bg-vermilion-hover"
        >
          {effectiveStatus === "REFUND_REQUIRED" ||
          effectiveStatus === "REFUNDED"
            ? "View Status"
            : "Back to Event"}
        </Link>
      </div>
    );

  return (
    <div className="space-y-6">
      <Script
        src="https://checkout.razorpay.com/v1/checkout.js"
        strategy="afterInteractive"
        onLoad={() => setSdkReady(true)}
      />

      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-rule pb-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
            Checkout · Razorpay Test Mode
          </p>
          <h1 className="mt-1 flex items-center gap-3 font-poster text-4xl uppercase leading-[0.9] text-fg sm:text-5xl">
            <DecodeText text={booking.bookingCode} />
            <CopyButton
              value={booking.bookingCode}
              label={`Copy booking ID ${booking.bookingCode}`}
            />
          </h1>
        </div>
        <span
          className={`inline-flex items-center border px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-[0.12em] ${
            badgeStyle[effectiveStatus] ?? badgeStyle.EXPIRED
          }`}
        >
          {verifying ? "PAYING" : effectiveStatus}
        </span>
      </div>

      {/* Large odometer countdown (collapsible once hold is no longer PENDING) */}
      <div
        className="tb-collapse"
        data-collapsed={effectiveStatus !== "PENDING" ? "true" : "false"}
      >
        <div>
          <section
            aria-label="Seat hold countdown"
            className="flex flex-wrap items-center justify-between gap-4 border-l-4 border-vermilion bg-surface px-5 py-4"
          >
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                Hold expires in
              </p>
              <p className="mt-1 text-xs text-muted">
                Closing the payment window keeps your hold. Refreshing preserves
                this timer.
              </p>
            </div>
            <p className="font-mono text-4xl font-semibold leading-none tracking-[0.04em] text-fg sm:text-5xl">
              <OdometerNumber value={`${mm}:${ss}`} />
            </p>
          </section>
        </div>
      </div>

      {/* Order summary as the signature printed ticket */}
      <TicketStub
        eyebrow="ORDER SUMMARY"
        title={EVENT_NAME}
        subtitle={`Booking ${booking.bookingCode}`}
        seatLabel={booking.seatLabel ? "SEAT" : "ORIG"}
        seatDisplay={seatDisplay}
        decodeSeat
        stub={stubContent}
        stubCaption={
          effectiveStatus === "PENDING"
            ? "Razorpay Test Mode"
            : effectiveStatus
        }
      >
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-xs sm:grid-cols-3">
          <div>
            <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-ticket-muted">
              Amount
            </dt>
            <dd className="mt-0.5 font-mono text-sm font-semibold text-ticket-fg tabular-nums">
              {priceLabel}
            </dd>
          </div>
          <div>
            <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-ticket-muted">
              Attendee
            </dt>
            <dd className="mt-0.5 truncate font-semibold text-ticket-fg">
              {booking.attendeeName}
            </dd>
          </div>
          <div className="col-span-2 sm:col-span-1">
            <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-ticket-muted">
              Status
            </dt>
            <dd className="mt-0.5 font-mono font-semibold text-ticket-fg">
              {verifying ? "VERIFYING" : effectiveStatus}
            </dd>
          </div>
        </dl>
      </TicketStub>

      {/* On-page state explanations (never replaced by toasts) */}
      {message && (
        <div
          role="status"
          className="border-l-4 border-status-ok bg-status-ok-bg px-4 py-3 text-sm text-status-ok-text"
        >
          {message}
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="border-l-4 border-status-bad bg-status-bad-bg px-4 py-3 text-sm text-status-bad-text"
        >
          {error}
        </div>
      )}

      {effectiveStatus === "EXPIRED" && (
        <div className="border-l-4 border-rule-strong bg-surface px-4 py-3 text-sm text-fg">
          <strong>Hold expired.</strong> Your 5-minute reservation ended and the
          seat was released. If a payment was deducted, the webhook reassigns a
          free seat or triggers a refund automatically.
        </div>
      )}
      {effectiveStatus === "CANCELLED" && (
        <div className="border-l-4 border-rule-strong bg-surface px-4 py-3 text-sm text-fg">
          <strong>Booking cancelled.</strong> Your seat has been released.
        </div>
      )}
      {effectiveStatus === "FAILED" && (
        <div className="border-l-4 border-status-bad bg-status-bad-bg px-4 py-3 text-sm text-status-bad-text">
          <strong>Payment failed before hold expiry.</strong> No ticket was
          issued and your seat has been released.
        </div>
      )}
      {(effectiveStatus === "REFUND_REQUIRED" ||
        effectiveStatus === "REFUNDED") && (
        <div className="border-l-4 border-status-warn bg-status-warn-bg px-4 py-3 text-sm text-status-warn-text">
          <strong>
            {effectiveStatus === "REFUNDED"
              ? "Refund processed."
              : "Refund queued."}
          </strong>{" "}
          No valid ticket is issued for this booking. See My Tickets for refund
          details.
        </div>
      )}
      {effectiveStatus === "SOLD_OUT" && (
        <div className="border-l-4 border-status-bad bg-status-bad-bg px-4 py-3 text-sm text-status-bad-text">
          <strong>Sold out.</strong> All 100 seats have been confirmed.
        </div>
      )}
      {effectiveStatus === "ALL_SEATS_HELD" && (
        <div className="border-l-4 border-status-warn bg-status-warn-bg px-4 py-3 text-sm text-status-warn-text">
          <strong>All seats held.</strong> Try again in a moment if a hold
          expires.
        </div>
      )}
    </div>
  );
}
