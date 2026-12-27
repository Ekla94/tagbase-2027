"use client";

const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];

/**
 * Micro-interaction 2: Number odometer.
 * Animates numeric digits vertically via transform while exposing only the plain text value
 * to screen readers (zero per-digit noise). Instant under prefers-reduced-motion.
 */
export function OdometerNumber({
  value,
  className = "",
}: {
  value: string | number;
  className?: string;
}) {
  const str = String(value);

  return (
    <span className={`inline-flex items-baseline tabular-nums ${className}`}>
      <span className="sr-only">{str}</span>
      <span aria-hidden="true" className="inline-flex items-baseline">
        {str.split("").map((ch, idx) => {
          const digit = ch >= "0" && ch <= "9" ? Number(ch) : -1;
          if (digit < 0) {
            return (
              <span key={`s-${idx}`} className="inline-block">
                {ch}
              </span>
            );
          }
          return (
            <span
              key={`d-${idx}-${str.length}`}
              className="relative inline-block h-[1em] overflow-hidden leading-[1em]"
            >
              <span
                className="tb-odo-reel"
                style={{ transform: `translateY(-${digit * 10}%)` }}
              >
                {DIGITS.map((d) => (
                  <span key={d} className="block h-[1em] leading-[1em]">
                    {d}
                  </span>
                ))}
              </span>
            </span>
          );
        })}
      </span>
    </span>
  );
}
