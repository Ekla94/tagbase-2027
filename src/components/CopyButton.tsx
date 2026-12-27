"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { IconSwap } from "./IconSwap";
import { useToast } from "./ToastProvider";

/**
 * Phase 10 #1 + #3 + #7: Copy ID button with 160ms copy/check icon swap,
 * 220ms pulse confirmation ring, and >=44px touch target.
 */
export function CopyButton({
  value,
  label = "Copy booking ID",
  className = "",
  variant = "default",
}: {
  value: string;
  label?: string;
  className?: string;
  variant?: "default" | "ticket";
}) {
  const { pushToast } = useToast();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      pushToast("info", `Copied ${value}.`);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      pushToast("error", "Could not copy to clipboard.");
    }
  }

  const tone =
    variant === "ticket"
      ? "border-ticket-rule text-ticket-fg hover:border-ticket-fg hover:bg-ticket-dim"
      : "border-rule-strong text-fg hover:border-fg hover:bg-surface";

  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-label={copied ? `${label} (copied)` : label}
      title={copied ? "Copied" : label}
      className={`inline-flex h-11 w-11 shrink-0 items-center justify-center border transition-[transform,opacity] duration-[var(--tb-dur-fast)] ${tone} ${
        copied ? "tb-pulse-confirm" : ""
      } ${className}`}
    >
      <IconSwap
        active={copied}
        first={<Copy className="h-4 w-4" />}
        second={<Check className="h-4 w-4 text-status-ok" />}
      />
    </button>
  );
}
