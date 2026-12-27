"use client";

import { useEffect, useState } from "react";
import { IconSwap } from "./IconSwap";

type Theme = "ink" | "paper";

/**
 * Micro-interaction 1: Ink / Paper theme wipe.
 * Uses the View Transitions API with a circular clip-path originating from the toggle button.
 * Falls back to an instant switch if unsupported or under prefers-reduced-motion.
 */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("ink");

  useEffect(() => {
    const current =
      document.documentElement.dataset.theme === "paper" ? "paper" : "ink";
    setTheme(current);
  }, []);

  function applyTheme(next: Theme) {
    document.documentElement.dataset.theme = next;
    try {
      window.localStorage.setItem("tb-theme", next);
    } catch {
      // ignore storage quota / privacy mode errors
    }
    setTheme(next);
  }

  function handleToggle(e: React.MouseEvent<HTMLButtonElement>) {
    const next: Theme = theme === "ink" ? "paper" : "ink";
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const docWithVT = document as Document & {
      startViewTransition?: (cb: () => void) => void;
    };

    if (!docWithVT.startViewTransition || reduced) {
      applyTheme(next);
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    document.documentElement.style.setProperty("--tb-wipe-x", `${x}px`);
    document.documentElement.style.setProperty("--tb-wipe-y", `${y}px`);

    docWithVT.startViewTransition(() => {
      applyTheme(next);
    });
  }

  return (
    <button
      type="button"
      onClick={handleToggle}
      aria-label={`Switch to ${theme === "ink" ? "Paper" : "Ink"} theme`}
      title={`Switch to ${theme === "ink" ? "Paper (light)" : "Ink (dark)"} theme`}
      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 border border-rule-strong px-2.5 font-mono text-[11px] font-medium uppercase tracking-[0.1em] text-fg transition-[border-color,background-color] duration-[var(--tb-dur-fast)] hover:border-fg hover:bg-surface sm:min-w-[92px]"
    >
      <IconSwap
        active={theme === "paper"}
        className="h-3.5 w-3.5"
        first={<span className="inline-block h-3 w-3 border border-fg bg-paper" />}
        second={<span className="inline-block h-3 w-3 border border-fg bg-ink" />}
      />
      <span className="hidden sm:inline">
        {theme === "ink" ? "Paper" : "Ink"}
      </span>
    </button>
  );
}
