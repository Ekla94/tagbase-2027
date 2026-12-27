"use client";

/**
 * Micro-interaction 7: Checkmark stroke draw (260ms, instant under reduced motion).
 * Never delays rendering of surrounding status or scan verdict text.
 */
export function CheckmarkDraw({
  className = "h-6 w-6",
}: {
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <circle
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="2"
      />
      <path
        d="M7.5 12.5L10.5 15.5L16.5 9"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="square"
        className="tb-check-path"
      />
    </svg>
  );
}
