"use client";

import { useEffect, useRef, useState } from "react";

const GLYPHS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/**
 * Micro-interaction 3: Text decode.
 * Briefly decodes seat codes & booking IDs on FIRST reveal only (~260ms).
 * Screen readers always read the exact final value immediately.
 * Instant under prefers-reduced-motion.
 */
export function DecodeText({
  text,
  className = "",
}: {
  text: string;
  className?: string;
}) {
  const hasPlayedRef = useRef(false);
  const [display, setDisplay] = useState(text);

  useEffect(() => {
    if (hasPlayedRef.current) {
      setDisplay(text);
      return;
    }
    hasPlayedRef.current = true;

    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || !text) {
      setDisplay(text);
      return;
    }

    let frame = 0;
    const totalFrames = 9;
    const timer = window.setInterval(() => {
      frame++;
      if (frame >= totalFrames) {
        setDisplay(text);
        window.clearInterval(timer);
        return;
      }
      const locked = Math.floor((frame / totalFrames) * text.length);
      let next = "";
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (i < locked || ch === "-" || ch === " " || ch === "#") {
          next += ch;
        } else {
          next += GLYPHS[(frame * 7 + i * 13) % GLYPHS.length];
        }
      }
      setDisplay(next);
    }, 28);

    return () => window.clearInterval(timer);
  }, [text]);

  return (
    <span className={className}>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true">{display}</span>
    </span>
  );
}
