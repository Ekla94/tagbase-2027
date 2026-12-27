import type { ReactNode } from "react";
import { DecodeText } from "./DecodeText";

interface TicketStubProps {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  seatDisplay?: string;
  seatLabel?: string;
  /** Optional booking/seat code decoded on first reveal only */
  decodeSeat?: boolean;
  children?: ReactNode;
  stub: ReactNode;
  stubCaption?: string;
  badge?: ReactNode;
  notchSurface?: "bg" | "surface";
  className?: string;
}

/**
 * Signature printed-ticket stub.
 * Uses semantic theme tokens so it prints as Paper on Ink, and Ink stock on Paper.
 * Zero gradients, zero glows — flat solid stock, dashed perforation, semicircular notches.
 */
export function TicketStub({
  eyebrow = "ADMIT ONE",
  title,
  subtitle,
  seatDisplay,
  seatLabel = "SEAT",
  decodeSeat = false,
  children,
  stub,
  stubCaption,
  badge,
  notchSurface = "bg",
  className = "",
}: TicketStubProps) {
  const notchClass =
    notchSurface === "surface"
      ? "ticket-notch ticket-notch-surface"
      : "ticket-notch";

  return (
    <article
      data-bg-exclude
      className={`relative flex w-full flex-col bg-ticket text-ticket-fg sm:flex-row ${className}`}
    >
      {/* Main printed body */}
      <div className="flex min-w-0 flex-1 flex-col justify-between p-4 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-ticket-muted sm:text-[11px]">
              {eyebrow}
            </p>
            <h2 className="mt-1 font-poster text-3xl uppercase leading-[0.94] tracking-[0.01em] text-ticket-fg sm:text-4xl">
              {title}
            </h2>
            {subtitle && (
              <p className="mt-1 text-sm font-medium text-ticket-muted">
                {subtitle}
              </p>
            )}
          </div>

          <div className="flex shrink-0 flex-col items-end gap-1.5">
            {badge}
            {seatDisplay && (
              <div className="border border-ticket-fg px-2.5 py-1.5 text-right">
                <p className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-ticket-muted">
                  {seatLabel}
                </p>
                <p className="font-mono text-lg font-semibold leading-none text-ticket-fg tabular-nums">
                  {decodeSeat ? (
                    <DecodeText text={seatDisplay} />
                  ) : (
                    seatDisplay
                  )}
                </p>
              </div>
            )}
          </div>
        </div>

        {children && (
          <div className="mt-4 border-t border-ticket-rule pt-3.5 sm:mt-5 sm:pt-4">
            {children}
          </div>
        )}
      </div>

      {/* Perforation line + notches */}
      <div
        aria-hidden="true"
        className="relative flex shrink-0 items-center justify-center sm:w-px"
      >
        <div className="h-px w-full border-t-2 border-dashed border-ticket-rule sm:hidden" />
        <div className="hidden h-full w-px border-l-2 border-dashed border-ticket-rule sm:block" />

        <span
          className={`${notchClass} -left-[11px] top-1/2 -translate-y-1/2 sm:hidden`}
        />
        <span
          className={`${notchClass} -right-[11px] top-1/2 -translate-y-1/2 sm:hidden`}
        />
        <span
          className={`${notchClass} -top-[11px] left-1/2 hidden -translate-x-1/2 sm:block`}
        />
        <span
          className={`${notchClass} -bottom-[11px] left-1/2 hidden -translate-x-1/2 sm:block`}
        />
      </div>

      {/* Tear-off stub */}
      <div className="flex shrink-0 flex-col justify-between bg-ticket-dim p-4 sm:w-56 sm:p-6">
        <div className="flex flex-1 flex-col justify-center">{stub}</div>
        {stubCaption && (
          <p className="mt-2.5 font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-ticket-muted">
            {stubCaption}
          </p>
        )}
      </div>
    </article>
  );
}
