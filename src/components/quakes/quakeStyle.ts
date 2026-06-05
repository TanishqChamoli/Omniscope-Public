/**
 * Pure, framework-agnostic styling logic for earthquake circles.
 *
 * Kept free of Cesium imports so it can be unit-tested in isolation and reused
 * by any renderer. All circles are STATIC — there is no time-based animation.
 * "Recency" and "selection" are expressed purely through outline width and
 * color/saturation, never through movement.
 */

/** RGBA color expressed as 0–255 RGB channels plus 0–1 alpha. */
export interface Rgba {
  /** Red channel, 0–255. */
  r: number;
  /** Green channel, 0–255. */
  g: number;
  /** Blue channel, 0–255. */
  b: number;
  /** Alpha, 0–1. */
  a: number;
}

/** Full static style for a quake circle: outline color/width + fill color. */
export interface QuakeStyle {
  /** Outline (ring) color. */
  outline: Rgba;
  /** Outline width in pixels. */
  outlineWidth: number;
  /**
   * Fill color. Kept at a very low alpha so the circle reads as a hollow ring,
   * but non-zero so Cesium hit-testing registers clicks on the interior — not
   * just the thin outline.
   */
  fill: Rgba;
}

/** Quakes newer than this (ms) are treated as "recent" and emphasized. */
export const RECENT_THRESHOLD_MS = 5 * 60 * 1000;

/** Default outline width in pixels. */
export const OUTLINE_WIDTH_DEFAULT = 2;

/** Outline width in pixels for recent quakes (thicker, non-moving emphasis). */
export const OUTLINE_WIDTH_RECENT = 3;

/**
 * Fill alpha — low enough to look transparent, high enough that Cesium's
 * `scene.pick` reliably hits the circle interior (not just the outline ring).
 */
export const FILL_ALPHA = 0.06;

/** Outline color used to highlight the currently selected quake (#f59e0b). */
export const SELECTED_OUTLINE: Readonly<Rgba> = { r: 245, g: 158, b: 11, a: 1 };

/** Outline width in pixels for the selected quake. */
export const SELECTED_OUTLINE_WIDTH = 3;

/** Internal base color per magnitude band (pre-resolved RGB, no parsing). */
interface BaseColor {
  r: number;
  g: number;
  b: number;
  alpha: number;
}

const COLOR_GRAY: BaseColor = { r: 163, g: 163, b: 163, alpha: 0.7 }; // #a3a3a3
const COLOR_YELLOW: BaseColor = { r: 250, g: 204, b: 21, alpha: 0.85 }; // #facc15
const COLOR_ORANGE: BaseColor = { r: 251, g: 146, b: 60, alpha: 0.9 }; // #fb923c
const COLOR_RED: BaseColor = { r: 239, g: 68, b: 68, alpha: 0.95 }; // #ef4444

function baseColorForMagnitude(mag: number): BaseColor {
  if (mag < 3) return COLOR_GRAY;
  if (mag < 5) return COLOR_YELLOW;
  if (mag < 6) return COLOR_ORANGE;
  return COLOR_RED;
}

/**
 * Static circle radius in meters, derived purely from magnitude.
 *
 * Uses an exponential scale so larger quakes read as dramatically bigger:
 * `radius = 50,000m * 2^magnitude`.
 *
 * @param mag - Richter magnitude.
 * @returns Radius in meters (used for both semi-major and semi-minor axes).
 */
export function magnitudeRadiusMeters(mag: number): number {
  return 50_000 * Math.pow(2, mag);
}

/**
 * Determine whether a quake counts as "recent" relative to a reference time.
 *
 * @param quakeTimeMs - Quake origin time (ms epoch).
 * @param nowMs - Reference time (ms epoch).
 * @returns True when the quake is younger than {@link RECENT_THRESHOLD_MS}.
 */
export function isRecentQuake(quakeTimeMs: number, nowMs: number): boolean {
  return nowMs - quakeTimeMs < RECENT_THRESHOLD_MS;
}

/**
 * Compute the static style for a quake circle (outline + fill, no animation).
 *
 * Visual rules:
 * - Outline color is determined by magnitude.
 * - Recent quakes get a thicker outline ({@link OUTLINE_WIDTH_RECENT}) and a
 *   fully-saturated/opaque outline color for extra emphasis.
 * - A selected quake overrides the outline with amber.
 * - Fill is always a faint tint of the magnitude color ({@link FILL_ALPHA}) so
 *   the interior is click-pickable while still looking like a hollow ring.
 *
 * @param mag - Richter magnitude.
 * @param recent - Whether the quake is recent (see {@link isRecentQuake}).
 * @param selected - Whether the quake is currently selected.
 * @returns Outline color/width + fill color.
 */
export function quakeStyle(
  mag: number,
  recent: boolean,
  selected: boolean,
): QuakeStyle {
  const base = baseColorForMagnitude(mag);
  const fill: Rgba = { r: base.r, g: base.g, b: base.b, a: FILL_ALPHA };

  if (selected) {
    return {
      outline: { ...SELECTED_OUTLINE },
      outlineWidth: SELECTED_OUTLINE_WIDTH,
      fill,
    };
  }

  if (recent) {
    // Brighter saturation = full opacity + thicker outline (no movement).
    return {
      outline: { r: base.r, g: base.g, b: base.b, a: 1 },
      outlineWidth: OUTLINE_WIDTH_RECENT,
      fill,
    };
  }

  return {
    outline: { r: base.r, g: base.g, b: base.b, a: base.alpha },
    outlineWidth: OUTLINE_WIDTH_DEFAULT,
    fill,
  };
}
