import type { ReactNode } from "react";

/**
 * Phase 10 #10: Subtle page fade-in (140ms, backwards fill so content stays
 * visible even if animation fails; instant under prefers-reduced-motion).
 */
export default function Template({ children }: { children: ReactNode }) {
  return <div className="tb-page-enter">{children}</div>;
}
