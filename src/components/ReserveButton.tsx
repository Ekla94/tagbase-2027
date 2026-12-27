"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function ReserveButton({
  disabled = false,
  disabledLabel,
}: {
  disabled?: boolean;
  disabledLabel?: string;
}) {
  const router = useRouter();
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
        setError({
          code: data.code,
          message: data.error ?? "Could not reserve a seat right now.",
        });
        return;
      }
      router.push(`/checkout/${data.booking.id}`);
    } catch {
      setError({ message: "Network error while reserving seat. Please try again." });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={handleReserve}
        disabled={disabled || loading}
        className="w-full rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600 sm:w-auto"
      >
        {loading
          ? "Reserving seat..."
          : disabled && disabledLabel
            ? disabledLabel
            : "Reserve Seat (₹199)"}
      </button>
      {error && (
        <div
          role="alert"
          className={`rounded-lg border px-3.5 py-2.5 text-sm font-medium ${
            error.code === "ALL_SEATS_HELD"
              ? "border-amber-200 bg-amber-50 text-amber-900"
              : error.code === "ALREADY_CONFIRMED"
                ? "border-indigo-200 bg-indigo-50 text-indigo-900"
                : "border-red-200 bg-red-50 text-red-700"
          }`}
        >
          <p>{error.message}</p>
          {error.code === "ALREADY_CONFIRMED" && (
            <Link
              href="/tickets"
              className="mt-1 inline-block text-xs font-semibold underline"
            >
              Go to My Tickets →
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
