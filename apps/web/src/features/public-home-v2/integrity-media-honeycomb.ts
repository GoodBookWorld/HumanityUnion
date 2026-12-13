/**
 * Port of Integrity Media `src/lib/home/heroHoneycomb.ts` (IM-UX.17).
 * Used by the HU public-home Integrity Media promotional strip only.
 *
 * Hexagons never move. One 30s cycle holds the original surface color
 * (5s), assembles one lighter shade in irregular puzzle pieces (10s),
 * holds that shade (5s), then restores the original color the same
 * way (10s). Timing comes from elapsed time, not frame counts.
 */

export const HERO_HONEYCOMB_CELL_PX = 40;
export const HERO_HONEYCOMB_ORIGINAL_MS = 5_000;
export const HERO_HONEYCOMB_ASSEMBLE_MS = 10_000;
export const HERO_HONEYCOMB_LIGHTER_MS = 5_000;
export const HERO_HONEYCOMB_RESTORE_MS = 10_000;
export const HERO_HONEYCOMB_CYCLE_MS =
  HERO_HONEYCOMB_ORIGINAL_MS +
  HERO_HONEYCOMB_ASSEMBLE_MS +
  HERO_HONEYCOMB_LIGHTER_MS +
  HERO_HONEYCOMB_RESTORE_MS;

export const HERO_HONEYCOMB_ASSEMBLE_START_MS = HERO_HONEYCOMB_ORIGINAL_MS;
export const HERO_HONEYCOMB_LIGHTER_START_MS =
  HERO_HONEYCOMB_ORIGINAL_MS + HERO_HONEYCOMB_ASSEMBLE_MS;
export const HERO_HONEYCOMB_RESTORE_START_MS =
  HERO_HONEYCOMB_LIGHTER_START_MS + HERO_HONEYCOMB_LIGHTER_MS;

export type HeroHoneycombPhase = "original" | "assemble" | "lighter" | "restore";
export type HeroHoneycombFill = "original" | "lighter";
export type HeroHoneycombMotionPhase = "assemble" | "restore";

/** Light slate surface (Integrity Media hero light palette). */
export const HERO_HONEYCOMB_LIGHT_COLORS = {
  original: "#f1f5f9",
  lighter: "#ffffff",
} as const;

export const HERO_HONEYCOMB_DARK_COLORS = {
  original: "#020617",
  lighter: "#1e293b",
} as const;

export function heroHoneycombColors(isDark: boolean): { original: string; lighter: string } {
  return isDark ? HERO_HONEYCOMB_DARK_COLORS : HERO_HONEYCOMB_LIGHT_COLORS;
}

/** Pointy-top cell. Height is 40px; width is about 34.6px. */
export function heroHoneycombCellSize(cellPx: number = HERO_HONEYCOMB_CELL_PX): {
  width: number;
  height: number;
  radius: number;
} {
  const height = cellPx;
  const radius = height / 2;
  const width = Math.sqrt(3) * radius;
  return { width, height, radius };
}

function mod(value: number, cycle: number): number {
  if (!Number.isFinite(value) || cycle <= 0) return 0;
  return ((value % cycle) + cycle) % cycle;
}

function unitHash(value: number, salt: number): number {
  let x = Math.imul((value + 1) ^ Math.imul(salt + 1, 0x9e3779b1), 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

export function heroHoneycombPhase(elapsedMs: number): HeroHoneycombPhase {
  const t = mod(elapsedMs, HERO_HONEYCOMB_CYCLE_MS);
  if (t < HERO_HONEYCOMB_ASSEMBLE_START_MS) return "original";
  if (t < HERO_HONEYCOMB_LIGHTER_START_MS) return "assemble";
  if (t < HERO_HONEYCOMB_RESTORE_START_MS) return "lighter";
  return "restore";
}

export function heroHoneycombTransitionOffset(
  col: number,
  row: number,
  phase: HeroHoneycombMotionPhase,
): number {
  const salt = phase === "assemble" ? 11 : 29;
  const cellToken = Math.imul(col + 1, 0x9e3779b1) ^ Math.imul(row + 1, 0x85ebca6b);
  const isolated = unitHash(cellToken, salt) < 0.36;
  const token = isolated ? cellToken : clusterToken(col, row, salt);
  return Math.floor(unitHash(token, salt + 3) * HERO_HONEYCOMB_ASSEMBLE_MS);
}

function clusterToken(col: number, row: number, salt: number): number {
  const regionCol = Math.floor(col / 4);
  const regionRow = Math.floor(row / 4);
  const scale = unitHash(regionCol * 4099 + regionRow * 9176 + 1, salt) < 0.5 ? 2 : 3;
  const bucketCol = Math.floor(col / scale);
  const bucketRow = Math.floor(row / scale);
  const merge = unitHash(bucketCol * 131 + bucketRow * 977 + 3, salt + 4);
  const mergedCol = bucketCol + (merge < 0.22 ? -1 : merge > 0.78 ? 1 : 0);
  const mergedRow = bucketRow + (merge > 0.4 && merge < 0.55 ? 1 : 0);
  return Math.imul(mergedCol + 32, 0x45d9f3b) ^ Math.imul(mergedRow + 32, 0x27d4eb2d);
}

/** Crisp two-state fill. A cell is never between colors. */
export function heroHoneycombFill(col: number, row: number, elapsedMs: number): HeroHoneycombFill {
  const t = mod(elapsedMs, HERO_HONEYCOMB_CYCLE_MS);
  if (t < HERO_HONEYCOMB_ASSEMBLE_START_MS) return "original";
  if (t < HERO_HONEYCOMB_LIGHTER_START_MS) {
    const at = HERO_HONEYCOMB_ASSEMBLE_START_MS + heroHoneycombTransitionOffset(col, row, "assemble");
    return t >= at ? "lighter" : "original";
  }
  if (t < HERO_HONEYCOMB_RESTORE_START_MS) return "lighter";
  const at = HERO_HONEYCOMB_RESTORE_START_MS + heroHoneycombTransitionOffset(col, row, "restore");
  return t >= at ? "original" : "lighter";
}
