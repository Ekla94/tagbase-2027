"use client";

import type { ReactNode } from "react";

/**
 * Phase 10 #3: Fixed-box icon crossfade with subtle blur (160ms).
 * Both slots share the exact same grid cell — zero layout shift.
 * Instant under prefers-reduced-motion.
 */
export function IconSwap({
  active,
  first,
  second,
  className = "h-4 w-4",
}: {
  /** false shows `first`, true shows `second` */
  active: boolean;
  first: ReactNode;
  second: ReactNode;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={`relative inline-grid shrink-0 place-items-center ${className}`}
    >
      <span
        className={`tb-icon-swap col-start-1 row-start-1 inline-flex items-center justify-center ${
          active ? "tb-icon-swap-hidden" : "tb-icon-swap-visible"
        }`}
      >
        {first}
      </span>
      <span
        className={`tb-icon-swap col-start-1 row-start-1 inline-flex items-center justify-center ${
          active ? "tb-icon-swap-visible" : "tb-icon-swap-hidden"
        }`}
      >
        {second}
      </span>
    </span>
  );
}
