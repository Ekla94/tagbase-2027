"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function ReserveButton({ disabled = false }: { disabled?: boolean }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleReserve() {
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/bookings", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Could not reserve a seat right now.");
        return;
      }
      router.push(`/checkout/${data.booking.id}`);
    } catch {
      setError("Network error while reserving seat. Please try again.");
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
        className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
      >
        {loading ? "Reserving seat..." : "Reserve Seat (₹199)"}
      </button>
      {error && (
        <p role="alert" className="text-sm font-medium text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
