"use client";

/**
 * Port of Integrity Media `src/components/home/HeroHoneycomb.tsx` for the
 * compact HU public-home promotional strip. Light palette only (HU public
 * home is light). Adds IntersectionObserver so the cycle pauses while offscreen.
 */

import { useEffect, useRef } from "react";

import {
  HERO_HONEYCOMB_CELL_PX,
  HERO_HONEYCOMB_CYCLE_MS,
  HERO_HONEYCOMB_ORIGINAL_MS,
  HERO_HONEYCOMB_RESTORE_START_MS,
  heroHoneycombCellSize,
  heroHoneycombColors,
  heroHoneycombFill,
  heroHoneycombPhase,
} from "../integrity-media-honeycomb";

export function IntegrityMediaHoneycomb() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const parent = canvas?.parentElement;
    if (!canvas || !parent) return;

    const context = canvas.getContext("2d");
    if (!context) return;

    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const startedAt = performance.now();
    let raf = 0;
    let holdTimer = 0;
    let running = false;
    let lastDraw = 0;
    let cachedWidth = 0;
    let cachedHeight = 0;
    let inView = true;
    let cells: { x: number; y: number; col: number; row: number }[] = [];

    const rebuildCells = (cssWidth: number, cssHeight: number) => {
      const { width, height } = heroHoneycombCellSize();
      const rowStep = height * 0.75;
      const margin = HERO_HONEYCOMB_CELL_PX * 5;
      const next: { x: number; y: number; col: number; row: number }[] = [];
      for (let row = 0, y = -margin; y < cssHeight + margin; row += 1, y += rowStep) {
        const shift = row % 2 === 0 ? 0 : width / 2;
        let col = 0;
        for (let x = -margin + shift; x < cssWidth + margin; x += width) {
          next.push({ x, y, col, row });
          col += 1;
        }
      }
      cells = next;
      cachedWidth = cssWidth;
      cachedHeight = cssHeight;
    };

    const paint = (elapsedMs: number, reduced: boolean) => {
      const cssWidth = parent.clientWidth;
      const cssHeight = parent.clientHeight;
      if (cssWidth < 1 || cssHeight < 1) return;
      if (cssWidth !== cachedWidth || cssHeight !== cachedHeight) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.floor(cssWidth * dpr);
        canvas.height = Math.floor(cssHeight * dpr);
        context.setTransform(dpr, 0, 0, dpr, 0, 0);
        rebuildCells(cssWidth, cssHeight);
      }

      // HU public homepage is light; keep the original light Integrity Media palette.
      const colors = heroHoneycombColors(false);
      const { radius } = heroHoneycombCellSize();
      const drawnRadius = radius * 0.92;
      const colorElapsed = reduced ? 0 : elapsedMs;
      const phase = reduced ? "original" : heroHoneycombPhase(colorElapsed);
      const stroke = "rgba(30, 41, 59, 0.12)";
      canvas.dataset.phase = phase;

      context.clearRect(0, 0, cssWidth, cssHeight);
      for (const cell of cells) {
        const fill = heroHoneycombFill(cell.col, cell.row, colorElapsed);
        context.beginPath();
        for (let vertex = 0; vertex < 6; vertex += 1) {
          const angle = (Math.PI / 3) * vertex - Math.PI / 2;
          const x = cell.x + drawnRadius * Math.cos(angle);
          const y = cell.y + drawnRadius * Math.sin(angle);
          if (vertex === 0) context.moveTo(x, y);
          else context.lineTo(x, y);
        }
        context.closePath();
        context.fillStyle = fill === "lighter" ? colors.lighter : colors.original;
        context.fill();
        context.lineWidth = 1;
        context.strokeStyle = stroke;
        context.stroke();
      }
    };

    const stopLoop = () => {
      running = false;
      if (raf) window.cancelAnimationFrame(raf);
      raf = 0;
      if (holdTimer) window.clearTimeout(holdTimer);
      holdTimer = 0;
    };

    const schedule = () => {
      stopLoop();
      const reduced = motionQuery.matches;
      const elapsed = performance.now() - startedAt;
      if (reduced || document.hidden || !inView) {
        paint(reduced ? 0 : elapsed, reduced);
        return;
      }

      const phase = heroHoneycombPhase(elapsed);
      paint(elapsed, false);
      if (phase === "original" || phase === "lighter") {
        const into = ((elapsed % HERO_HONEYCOMB_CYCLE_MS) + HERO_HONEYCOMB_CYCLE_MS) % HERO_HONEYCOMB_CYCLE_MS;
        const holdEnd = phase === "original" ? HERO_HONEYCOMB_ORIGINAL_MS : HERO_HONEYCOMB_RESTORE_START_MS;
        holdTimer = window.setTimeout(schedule, Math.max(16, holdEnd - into));
        return;
      }

      running = true;
      lastDraw = performance.now();
      raf = window.requestAnimationFrame(tick);
    };

    const tick = (now: number) => {
      if (!running) return;
      const elapsed = now - startedAt;
      const phase = heroHoneycombPhase(elapsed);
      if (phase === "original" || phase === "lighter") {
        schedule();
        return;
      }
      if (now - lastDraw >= 32) {
        lastDraw = now;
        paint(elapsed, false);
      }
      raf = window.requestAnimationFrame(tick);
    };

    const resizeObserver = new ResizeObserver(() => {
      cachedWidth = 0;
      paint(motionQuery.matches ? 0 : performance.now() - startedAt, motionQuery.matches);
    });
    resizeObserver.observe(parent);

    const intersectionObserver = new IntersectionObserver(
      (entries) => {
        inView = entries.some((entry) => entry.isIntersecting);
        schedule();
      },
      { root: null, threshold: 0 },
    );
    intersectionObserver.observe(parent);

    motionQuery.addEventListener("change", schedule);
    document.addEventListener("visibilitychange", schedule);
    schedule();

    return () => {
      stopLoop();
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      motionQuery.removeEventListener("change", schedule);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-im-promo-honeycomb=""
      className="im-promo-home__honeycomb"
    />
  );
}
