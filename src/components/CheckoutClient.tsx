"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import Script from "next/script";
import { useEffect, useMemo, useState } from "react";
import { EVENT_NAME, TICKET_PRICE_PAISE } from "@/lib/constants";
import { formatINRFromPaise } from "@/lib/format";

interface RazorpayHandlerResponse {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

interface RazorpayInstance {
  open(): void;
  on(event: "payment.failed", handler: (resp: { error?: { description?: string } }) => void): void;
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
  const [booking, setBooking] = useState(initialBooking);
  const [sdkReady, setSdkReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Compute server-client clock skew once so countdown matches database time across refreshes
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

  // Lightly poll booking status so if the user paid and a webhook confirmed in background, UI updates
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
        setError(orderData.error ?? "Could not start payment order.");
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
        theme: { color: "#4f46e5" },
        modal: {
          ondismiss: () => {
            // Closing checkout keeps the hold active until expiry or explicit Cancel!
            setMessage(
              "Checkout closed. Your seat hold is still active until the timer hits 00:00."
            );
          },
        },
        handler: async (response: RazorpayHandlerResponse) => {
          setMessage("Verifying payment with the server...");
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
            setMessage(verifyData.message ?? "Payment verified and confirmed!");
            router.refresh();
          } else {
            setError(
              verifyData.message ??
                verifyData.error ??
                "Verification pending — webhook/reconciliation will update this automatically."
            );
            if (verifyData.bookingStatus) {
              setBooking((prev) => ({
                ...prev,
                status: verifyData.bookingStatus,
              }));
            }
          }
        },
      });

      rzp.on("payment.failed", (resp) => {
        setError(
          `Payment failed${resp.error?.description ? `: ${resp.error.description}` : ""}. Your seat hold stays active until the timer ends so you can retry.`
        );
      });

      rzp.open();
    } catch {
      setError("Network error while opening checkout. Your seat hold is safe.");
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
        setError(data.error ?? "Could not cancel booking.");
        return;
      }
      setBooking((prev) => ({
        ...prev,
        status: data.status ?? "CANCELLED",
        seatLabel: null,
      }));
      setMessage("Booking cancelled and seat released.");
      router.refresh();
    } catch {
      setError("Network error while cancelling.");
    } finally {
      setCancelling(false);
    }
  }

  const effectiveStatus = isExpired ? "EXPIRED" : booking.status;

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
      <Script
        src="https://checkout.razorpay.com/v1/checkout.js"
        strategy="afterInteractive"
        onLoad={() => setSdkReady(true)}
      />

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-indigo-700">
            Razorpay Test Mode Checkout
          </p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">
            Booking {booking.bookingCode}
          </h1>
        </div>
        <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-700">
          {effectiveStatus}
        </span>
      </div>

      <dl className="mt-6 grid grid-cols-2 gap-4 rounded-xl bg-slate-50 p-4 text-sm">
        <div>
          <dt className="text-xs text-slate-500">Seat</dt>
          <dd className="font-semibold text-slate-900">
            {booking.seatLabel ?? `#${booking.originalSeatNumber} (released)`}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Amount</dt>
          <dd className="font-semibold text-slate-900">
            {formatINRFromPaise(TICKET_PRICE_PAISE)}
          </dd>
        </div>
      </dl>

      {effectiveStatus === "PENDING" && (
        <div className="mt-6 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-center">
          <p className="text-xs font-medium uppercase tracking-wide text-indigo-700">
            Seat Hold Expires In
          </p>
          <p className="mt-1 font-mono text-3xl font-bold text-indigo-900">
            {mm}:{ss}
          </p>
          <p className="mt-1 text-xs text-indigo-700">
            Closing the payment popup keeps your hold. Refreshing preserves this
            timer.
          </p>
        </div>
      )}

      {message && (
        <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800">
          {message}
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      <div className="mt-6 flex flex-wrap gap-3">
        {effectiveStatus === "PENDING" && (
          <>
            <button
              type="button"
              onClick={handlePay}
              disabled={busy || !sdkReady}
              className="flex-1 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy
                ? "Preparing payment..."
                : `Pay ${formatINRFromPaise(TICKET_PRICE_PAISE)} (Test Mode)`}
            </button>
            <button
              type="button"
              onClick={handleCancel}
              disabled={cancelling || busy}
              className="rounded-xl border border-red-300 bg-white px-4 py-2.5 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
            >
              {cancelling ? "Cancelling..." : "Cancel Hold"}
            </button>
          </>
        )}

        {effectiveStatus === "CONFIRMED" && (
          <div className="w-full space-y-3">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
              <strong>Ticket confirmed!</strong> Your seat is locked in and your
              signed QR pass is ready.
            </div>
            <div className="flex flex-wrap gap-2">
              <Link
                href="/tickets"
                className="inline-block rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
              >
                View &amp; Download QR Ticket
              </Link>
              <Link
                href="/"
                className="inline-block rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Back to event page
              </Link>
            </div>
          </div>
        )}

        {effectiveStatus === "EXPIRED" && (
          <div className="w-full space-y-3">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
              <strong>Hold expired.</strong> Your 5-minute reservation ended and
              the seat was released. If money was already deducted, our webhook
              will either reassign a free seat or issue an automatic refund.
            </div>
            <Link
              href="/"
              className="inline-block rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Reserve another seat
            </Link>
          </div>
        )}

        {effectiveStatus === "CANCELLED" && (
          <div className="w-full space-y-3">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
              <strong>Booking cancelled.</strong> Your seat has been released.
            </div>
            <Link
              href="/"
              className="inline-block rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800"
            >
              Back to event page
            </Link>
          </div>
        )}

        {effectiveStatus === "FAILED" && (
          <div className="w-full space-y-3">
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
              <strong>Payment failed before hold expiry.</strong> No ticket was
              issued and your seat has been released.
            </div>
            <Link
              href="/"
              className="inline-block rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Try reserving again
            </Link>
          </div>
        )}

        {(effectiveStatus === "REFUND_REQUIRED" ||
          effectiveStatus === "REFUNDED") && (
          <div className="w-full space-y-3">
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <strong>
                {effectiveStatus === "REFUNDED"
                  ? "Refund processed."
                  : "Refund queued."}
              </strong>{" "}
              No valid ticket is issued for this booking. Check My Tickets for
              refund details.
            </div>
            <Link
              href="/tickets"
              className="inline-block rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800"
            >
              View My Tickets
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
