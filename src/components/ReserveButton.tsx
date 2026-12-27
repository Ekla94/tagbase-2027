"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useToast } from "./ToastProvider";

export function ReserveButton({
  disabled = false,
  disabledLabel,
  className = "",
}: {
  disabled?: boolean;
  disabledLabel?: string;
  className?: string;
}) {
  const router = useRouter();
  const { pushToast } = useToast();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ code?: string; message: string } | null>(
    null
  );

  async function handleReserve() {
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/bookings", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error ?? "Could not reserve a seat right now.";
        setError({ code: data.code, message: msg });
        pushToast("error", msg);
        return;
      }
      pushToast(
        "success",
        data.reused
          ? `Returned to active hold ${data.booking.bookingCode}.`
          : `Seat held for 5 minutes (${data.booking.bookingCode}).`
      );
      router.push(`/checkout/${data.booking.id}`);
    } catch {
      const msg = "Network error while reserving seat. Please try again.";
      setError({ message: msg });
      pushToast("error", msg);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="w-full space-y-2">
      <button
        type="button"
        onClick={handleReserve}
        disabled={disabled || loading}
        className={`flex min-h-[48px] w-full items-center justify-center rounded-[2px] bg-vermilion px-4 py-3 text-sm font-bold uppercase tracking-[0.06em] text-vermilion-ink transition-colors hover:bg-vermilion-hover disabled:cursor-not-allowed disabled:bg-ticket-rule disabled:text-ticket-muted ${className}`}
      >
        {loading
          ? "Reserving..."
          : disabled && disabledLabel
            ? disabledLabel
            : "Reserve Seat"}
      </button>
      {error && (
        <div
          role="alert"
          className={`border-l-2 px-3 py-2 text-xs font-medium leading-snug ${
            error.code === "ALL_SEATS_HELD"
              ? "border-status-warn bg-status-warn-bg text-status-warn-text"
              : error.code === "ALREADY_CONFIRMED"
                ? "border-ticket-fg bg-ticket text-ticket-fg"
                : "border-status-bad bg-status-bad-bg text-status-bad-text"
          }`}
        >
          <p>{error.message}</p>
          {error.code === "ALREADY_CONFIRMED" && (
            <Link
              href="/tickets"
              className="mt-1 inline-block font-semibold underline"
            >
              Go to My Tickets
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
