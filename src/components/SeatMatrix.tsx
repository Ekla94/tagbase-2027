interface SeatMatrixProps {
  total: number;
  confirmed: number;
  held: number;
  available: number;
}

/**
 * Purely illustrative 100-seat capacity grid (rows A–J).
 * Shows compact 20×5 strip on narrow mobile so the page stays short,
 * and 10×10 auditorium grid on desktop. Non-interactive — no seat picking.
 */
export function SeatMatrix({
  total,
  confirmed,
  held,
  available,
}: SeatMatrixProps) {
  const safeTotal = Math.max(0, total);
  const safeConfirmed = Math.min(safeTotal, Math.max(0, confirmed));
  const safeHeld = Math.min(safeTotal - safeConfirmed, Math.max(0, held));

  const cells = Array.from({ length: safeTotal }, (_, i) => {
    if (i < safeConfirmed) return "confirmed";
    if (i < safeConfirmed + safeHeld) return "held";
    return "available";
  });

  return (
    <figure
      aria-label={`Illustrative ${safeTotal}-seat grid: ${confirmed} confirmed, ${held} held, ${available} available`}
      className="space-y-2.5"
    >
      <div className="flex items-center justify-between border-b border-rule pb-2">
        <span className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-muted sm:text-[11px]">
          Illustrative Seat Map
        </span>
        <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted tabular-nums sm:text-[11px]">
          {safeTotal} Seats
        </span>
      </div>

      {/* Stage bar */}
      <div className="space-y-1.5 sm:max-w-[332px] lg:max-w-none">
        <div
          aria-hidden="true"
          className="border border-rule-strong bg-surface py-0.5 text-center font-mono text-[10px] uppercase tracking-[0.2em] text-muted sm:py-1"
        >
          Stage
        </div>

        {/* 20 columns × 5 rows on mobile (compact!), 10 columns × 10 rows on sm+ */}
        <div
          aria-hidden="true"
          className="grid grid-cols-[repeat(20,minmax(0,1fr))] gap-[3px] sm:grid-cols-10 sm:gap-[3px]"
        >
          {cells.map((state, idx) => {
            const style =
              state === "confirmed"
                ? "bg-fg border-fg"
                : state === "held"
                  ? "bg-status-warn border-status-warn"
                  : "bg-status-ok-bg border-status-ok/75";
            return (
              <span
                key={idx}
                className={`block aspect-square w-full border ${style} sm:aspect-[1.2/1]`}
              />
            );
          })}
        </div>
      </div>

      <figcaption className="space-y-1.5 pt-0.5">
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          <li className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 border border-status-ok/75 bg-status-ok-bg" />
            Available{" "}
            <span className="font-mono text-fg tabular-nums">{available}</span>
          </li>
          <li className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 border border-status-warn bg-status-warn" />
            Held <span className="font-mono text-fg tabular-nums">{held}</span>
          </li>
          <li className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 border border-fg bg-fg" />
            Confirmed{" "}
            <span className="font-mono text-fg tabular-nums">{confirmed}</span>
          </li>
        </ul>
        <p className="text-xs leading-snug text-muted">
          For capacity display only. The next open seat is assigned
          automatically when you reserve.
        </p>
      </figcaption>
    </figure>
  );
}
