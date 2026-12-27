"use client";

import { useEffect, useState } from "react";
import type { LiveSeatCounts } from "@/lib/reservations";
import { OdometerNumber } from "./OdometerNumber";
import { SeatMatrix } from "./SeatMatrix";

export function LiveSeatCountsView({
  initialCounts,
}: {
  initialCounts: LiveSeatCounts;
}) {
  const [counts, setCounts] = useState<LiveSeatCounts>(initialCounts);
  const [isLive, setIsLive] = useState(false);

  useEffect(() => {
    let active = true;

    async function refresh() {
      try {
        const res = await fetch("/api/event", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (active && data?.event?.counts) {
          setCounts(data.event.counts);
          setIsLive(true);
        }
      } catch {
        // Keep last known counts on transient blip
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
    <section aria-label="Live seat availability" className="space-y-5">
      <div className="border-b border-rule pb-4">
        <div className="flex items-center justify-between pb-2.5">
          <p className="font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-muted sm:text-[11px]">
            Live Seat Count
          </p>
          <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted sm:text-[11px]">
            {isLive ? "Live · 5s" : "Every 5s"}
          </p>
        </div>

        <dl className="grid grid-cols-3 gap-3">
          <div>
            <dt className="text-xs font-medium text-muted">Available</dt>
            <dd className="mt-1 font-mono text-3xl font-semibold leading-none text-status-ok-text sm:text-4xl">
              <OdometerNumber value={counts.available} />
            </dd>
          </div>
          <div className="border-l border-rule pl-3">
            <dt className="text-xs font-medium text-muted">Held</dt>
            <dd className="mt-1 font-mono text-3xl font-semibold leading-none text-status-warn-text sm:text-4xl">
              <OdometerNumber value={counts.held} />
            </dd>
          </div>
          <div className="border-l border-rule pl-3">
            <dt className="text-xs font-medium text-muted">Confirmed</dt>
            <dd className="mt-1 font-mono text-3xl font-semibold leading-none text-fg sm:text-4xl">
              <OdometerNumber value={counts.confirmed} />
            </dd>
          </div>
        </dl>
      </div>

      {soldOut && (
        <div className="border-l-4 border-status-bad bg-status-bad-bg px-4 py-3 text-sm font-medium text-status-bad-text">
          Sold out — all {counts.total} seats are confirmed.
        </div>
      )}
      {allHeld && (
        <div className="border-l-4 border-status-warn bg-status-warn-bg px-4 py-3 text-sm font-medium text-status-warn-text">
          All remaining seats are held. Check back shortly if a 5-minute hold
          expires.
        </div>
      )}

      <SeatMatrix
        total={counts.total}
        confirmed={counts.confirmed}
        held={counts.held}
        available={counts.available}
      />
    </section>
  );
}
