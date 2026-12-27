"use client";

import { useEffect, useRef } from "react";

/**
 * Single switch to disable the decorative interactive network background
 * across Home, Login, and Signup.
 */
export const ENABLE_INTERACTIVE_NETWORK_BG = true;

interface NodeDot {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
}

interface InteractiveNetworkBgProps {
  enabled?: boolean;
}

function getTargetDotCount(width: number): number {
  if (width < 640) return 18;
  if (width < 1024) return 30;
  return 48;
}

function getLinkDistance(width: number): number {
  if (width < 640) return 105;
  if (width < 1024) return 125;
  return 145;
}

function hexToRgb(hex: string, fallback: [number, number, number]): [number, number, number] {
  const clean = hex.trim().replace("#", "");
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return [r, g, b];
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return [r, g, b];
  }
  return fallback;
}

/**
 * Deterministic-feeling initial scatter so the reduced-motion still frame
 * looks evenly composed around the outer edges of the viewport.
 */
function createDots(count: number, width: number, height: number): NodeDot[] {
  const dots: NodeDot[] = [];
  for (let i = 0; i < count; i++) {
    // Golden-angle spiral + gentle jitter spreads dots evenly without clumping
    const angle = i * 2.399963229728653;
    const rad = Math.sqrt((i + 0.5) / count);
    const x = width * (0.5 + 0.48 * rad * Math.cos(angle));
    const y = height * (0.5 + 0.48 * rad * Math.sin(angle));
    const speed = 0.08 + (i % 5) * 0.025;
    dots.push({
      x: Math.max(8, Math.min(width - 8, x)),
      y: Math.max(8, Math.min(height - 8, y)),
      vx: Math.cos(angle * 1.7) * speed,
      vy: Math.sin(angle * 1.3) * speed,
      r: i % 4 === 0 ? 2 : 1.4,
    });
  }
  return dots;
}

/**
 * Decorative HTML5 canvas network background (Home, Login, Signup only).
 * - pointer-events: none, strictly behind page content
 * - excludes [data-bg-exclude] elements (ticket & auth forms) via even-odd clip
 * - muted theme tokens; a few lines near the cursor turn vermilion (no glow, no click pulse)
 * - fewer dots on mobile, DPR capped at 2, pauses when tab hidden
 * - renders a single still frame under prefers-reduced-motion
 */
export function InteractiveNetworkBg({
  enabled = ENABLE_INTERACTIVE_NETWORK_BG,
}: InteractiveNetworkBgProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const canvasEl = canvasRef.current;
    if (!canvasEl) return;
    const context = canvasEl.getContext("2d");
    if (!context) return;
    const canvas: HTMLCanvasElement = canvasEl;
    const ctx: CanvasRenderingContext2D = context;

    const reducedMq = window.matchMedia("(prefers-reduced-motion: reduce)");
    let reducedMotion = reducedMq.matches;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let dots: NodeDot[] = [];
    let rafId: number | null = null;
    let paused = document.hidden;

    const pointer = { x: -9999, y: -9999, active: false };
    const palette = {
      dot: [168, 159, 145] as [number, number, number],
      line: [168, 159, 145] as [number, number, number],
      accent: [255, 77, 31] as [number, number, number],
      isPaper: false,
    };

    function syncTheme() {
      const styles = getComputedStyle(document.documentElement);
      const isPaper = document.documentElement.dataset.theme === "paper";
      palette.isPaper = isPaper;
      palette.dot = hexToRgb(
        styles.getPropertyValue("--tb-muted"),
        isPaper ? [80, 72, 61] : [168, 159, 145]
      );
      palette.line = hexToRgb(
        styles.getPropertyValue("--tb-rule-strong"),
        isPaper ? [143, 130, 110] : [90, 82, 72]
      );
      palette.accent = [255, 77, 31];
    }

    function resize() {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const count = getTargetDotCount(width);
      dots = createDots(count, width, height);
      canvas.dataset.dotCount = String(count);
      canvas.dataset.reducedMotion = reducedMotion ? "true" : "false";
    }

    function drawFrame(advance: boolean) {
      ctx.clearRect(0, 0, width, height);

      const linkDist = getLinkDistance(width);
      const linkDistSq = linkDist * linkDist;
      const cursorRadius = 150;
      const cursorRadiusSq = cursorRadius * cursorRadius;
      const allowCursor = pointer.active && !reducedMotion;

      if (advance) {
        for (const d of dots) {
          d.x += d.vx;
          d.y += d.vy;

          if (d.x < 6 || d.x > width - 6) d.vx *= -1;
          if (d.y < 6 || d.y > height - 6) d.vy *= -1;
          d.x = Math.max(6, Math.min(width - 6, d.x));
          d.y = Math.max(6, Math.min(height - 6, d.y));

          // Gentle drift toward cursor within radius (no pulse, no jitter)
          if (allowCursor) {
            const dx = pointer.x - d.x;
            const dy = pointer.y - d.y;
            const distSq = dx * dx + dy * dy;
            if (distSq > 16 && distSq < cursorRadiusSq) {
              const dist = Math.sqrt(distSq);
              const pull = (1 - dist / cursorRadius) * 0.22;
              d.x += (dx / dist) * pull;
              d.y += (dy / dist) * pull;
            }
          }
        }
      }

      // Clip out ticket stub and auth forms so lines never paint behind them
      const exclusions = document.querySelectorAll<HTMLElement>("[data-bg-exclude]");
      ctx.save();
      if (exclusions.length > 0) {
        ctx.beginPath();
        ctx.rect(0, 0, width, height);
        exclusions.forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            ctx.rect(r.left, r.top, r.width, r.height);
          }
        });
        ctx.clip("evenodd");
      }

      const baseLineAlpha = palette.isPaper ? 0.22 : 0.2;
      const baseDotAlpha = palette.isPaper ? 0.34 : 0.3;
      const accentLineAlpha = palette.isPaper ? 0.5 : 0.55;
      const [lr, lg, lb] = palette.line;
      const [dr, dg, db] = palette.dot;
      const [ar, ag, ab] = palette.accent;

      // Track up to 4 nearest edges to the cursor to highlight in vermilion
      const hotEdges: Array<{
        x1: number;
        y1: number;
        x2: number;
        y2: number;
        score: number;
      }> = [];

      ctx.lineWidth = 0.85;
      for (let i = 0; i < dots.length; i++) {
        const a = dots[i];
        for (let j = i + 1; j < dots.length; j++) {
          const b = dots[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const distSq = dx * dx + dy * dy;
          if (distSq > linkDistSq) continue;

          const t = 1 - Math.sqrt(distSq) / linkDist;
          ctx.strokeStyle = `rgba(${lr}, ${lg}, ${lb}, ${(t * baseLineAlpha).toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();

          if (allowCursor) {
            const mx = (a.x + b.x) * 0.5;
            const my = (a.y + b.y) * 0.5;
            const cdx = mx - pointer.x;
            const cdy = my - pointer.y;
            const cDistSq = cdx * cdx + cdy * cdy;
            if (cDistSq < cursorRadiusSq) {
              hotEdges.push({
                x1: a.x,
                y1: a.y,
                x2: b.x,
                y2: b.y,
                score: cDistSq,
              });
            }
          }
        }
      }

      if (hotEdges.length > 0) {
        hotEdges.sort((e1, e2) => e1.score - e2.score);
        ctx.lineWidth = 1;
        for (let k = 0; k < Math.min(4, hotEdges.length); k++) {
          const e = hotEdges[k];
          const proximity = 1 - Math.sqrt(e.score) / cursorRadius;
          ctx.strokeStyle = `rgba(${ar}, ${ag}, ${ab}, ${(
            proximity * accentLineAlpha
          ).toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(e.x1, e.y1);
          ctx.lineTo(e.x2, e.y2);
          ctx.stroke();
        }
      }

      for (const d of dots) {
        let isNearCursor = false;
        if (allowCursor) {
          const cdx = d.x - pointer.x;
          const cdy = d.y - pointer.y;
          isNearCursor = cdx * cdx + cdy * cdy < 6400;
        }
        ctx.fillStyle = isNearCursor
          ? `rgba(${ar}, ${ag}, ${ab}, 0.55)`
          : `rgba(${dr}, ${dg}, ${db}, ${baseDotAlpha})`;
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }

    function stopLoop() {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    }

    function tick() {
      if (paused || reducedMotion) {
        rafId = null;
        return;
      }
      drawFrame(true);
      rafId = window.requestAnimationFrame(tick);
    }

    function startLoop() {
      stopLoop();
      canvas.dataset.paused = paused || reducedMotion ? "true" : "false";
      if (paused || reducedMotion) {
        drawFrame(false);
        return;
      }
      rafId = window.requestAnimationFrame(tick);
    }

    function handleResize() {
      resize();
      drawFrame(false);
    }

    function handleVisibility() {
      paused = document.hidden;
      canvas.dataset.paused = paused || reducedMotion ? "true" : "false";
      if (paused) stopLoop();
      else startLoop();
    }

    function handlePointerMove(e: PointerEvent) {
      if (e.pointerType === "touch") return;
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
    }

    function handlePointerLeave() {
      pointer.active = false;
    }

    function handleScroll() {
      if (!paused) drawFrame(false);
    }

    function handleReducedChange(ev: MediaQueryListEvent) {
      reducedMotion = ev.matches;
      canvas.dataset.reducedMotion = reducedMotion ? "true" : "false";
      if (reducedMotion) {
        stopLoop();
        drawFrame(false);
        canvas.dataset.paused = "true";
      } else {
        startLoop();
      }
    }

    const themeObserver = new MutationObserver(() => {
      syncTheme();
      drawFrame(false);
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    syncTheme();
    resize();
    startLoop();

    window.addEventListener("resize", handleResize, { passive: true });
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("pointerleave", handlePointerLeave, { passive: true });
    window.addEventListener("scroll", handleScroll, { passive: true });
    reducedMq.addEventListener("change", handleReducedChange);

    return () => {
      stopLoop();
      themeObserver.disconnect();
      window.removeEventListener("resize", handleResize);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerleave", handlePointerLeave);
      window.removeEventListener("scroll", handleScroll);
      reducedMq.removeEventListener("change", handleReducedChange);
    };
  }, [enabled]);

  if (!enabled) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-testid="interactive-network-bg"
      className="pointer-events-none fixed inset-0 z-0 h-full w-full"
    />
  );
}
