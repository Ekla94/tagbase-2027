"use client";

import { useEffect, useState } from "react";
import type { LiveSeatCounts } from "@/lib/reservations";

export function LiveSeatCountsView({
  initialCounts,
}: {
  initialCounts: LiveSeatCounts;
}) {
  const [counts, setCounts] = useState<LiveSeatCounts>(initialCounts);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  useEffect(() => {
    let active = true;

    async function refresh() {
      try {
        const res = await fetch("/api/event", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (active && data?.event?.counts) {
          setCounts(data.event.counts);
          setLastUpdated(new Date());
        }
      } catch {
        // keep last known counts on transient network blip
      }
    }

    const timer = window.setInterval(refresh, 5000);
    const onFocus = () => refresh();
    window.addEventListener("focus", onFocus);

    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  const soldOut = counts.confirmed >= counts.total;
  const allHeld = !soldOut && counts.available === 0 && counts.held > 0;

  return (
    <section aria-label="Live seat availability" className="mt-5 space-y-3">
      <div className="grid grid-cols-3 gap-3 text-center">
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 sm:p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">
            Available
          </p>
          <p className="mt-1 text-2xl font-bold text-emerald-900 sm:text-3xl">
            {counts.available}
          </p>
        </div>
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 sm:p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-amber-700">
            Held
          </p>
          <p className="mt-1 text-2xl font-bold text-amber-900 sm:text-3xl">
            {counts.held}
          </p>
        </div>
        <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-3 sm:p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-indigo-700">
            Confirmed
          </p>
          <p className="mt-1 text-2xl font-bold text-indigo-900 sm:text-3xl">
            {counts.confirmed}
          </p>
        </div>
      </div>

      {soldOut && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm font-medium text-red-800">
          Sold out — all {counts.total} seats have been confirmed.
        </div>
      )}
      {allHeld && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm font-medium text-amber-900">
          All remaining seats are currently held by other attendees. Check back in
          a moment in case a 5-minute hold expires.
        </div>
      )}

      <p className="flex items-center justify-between text-xs text-slate-500">
        <span>
          Total capacity: {counts.total} seats · auto-refreshes every 5s
        </span>
        {lastUpdated && <span>Live</span>}
      </p>
    </section>
  );
}
