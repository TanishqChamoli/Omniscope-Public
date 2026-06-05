/**
 * Pure color-stop helper for the ship-trail gradient.
 *
 * Color choice: warm amber/gold — distinct from the cyan used for flight
 * trails, evokes maritime navigation charts, and reads clearly against
 * Omniscope's near-black Palantir-style globe background.
 *
 * Oldest end  → pale warm gold  (rgb 255, 240, 180) at alpha 0.12
 * Newest end  → vivid amber #f59e0b (rgb 245, 158, 11) at alpha 0.95
 *
 * All four channels (r, g, b, a) are linearly interpolated, keeping the
 * function pure so it can be unit-tested without any Cesium dependency.
 */

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

// Oldest-end color: pale warm gold, mostly transparent.
const OLD_R = 255;
const OLD_G = 240;
const OLD_B = 180;
const OLD_A = 0.12;

// Newest-end color: vivid amber (#f59e0b) at near-full opacity.
const NEW_R = 245;
const NEW_G = 158;
const NEW_B = 11;
const NEW_A = 0.95;

/**
 * Map a normalised trail-segment age to an RGBA color stop for ship trails.
 *
 * @param t - Normalised age: **0 = oldest** (pale transparent gold),
 *   **1 = newest** (deep vivid amber, opaque). Values outside [0, 1] are clamped.
 * @returns `[r, g, b, a]` — r/g/b are integers in [0, 255]; a is in [0, 1].
 */
export function shipTrailColorStop(t: number): [r: number, g: number, b: number, a: number] {
  const c = Math.max(0, Math.min(1, t));
  return [
    Math.round(lerp(OLD_R, NEW_R, c)),
    Math.round(lerp(OLD_G, NEW_G, c)),
    Math.round(lerp(OLD_B, NEW_B, c)),
    lerp(OLD_A, NEW_A, c),
  ];
}

/** Number of quantisation stops for the ship trail material cache. */
export const N_SHIP_COLOR_STOPS = 7;
