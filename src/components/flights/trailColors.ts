/**
 * Pure color-stop helper for the flight-trail gradient.
 *
 * The gradient runs from old (pale, washed-out, near-transparent) to newest
 * (deep vivid cyan, fully opaque), making it easy to read the direction of
 * travel against Omniscope's near-black globe background.
 *
 * Oldest end  → light cyan (rgb 200, 248, 255) at alpha 0.12
 * Newest end  → accent cyan #22d3ee (rgb 34, 211, 238) at alpha 0.95
 *
 * All four channels (r, g, b, a) are linearly interpolated, keeping the
 * function pure so it can be unit-tested without any Cesium dependency.
 */

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

// Oldest-end color: pale, near-white cyan, mostly transparent.
const OLD_R = 200;
const OLD_G = 248;
const OLD_B = 255;
const OLD_A = 0.12;

// Newest-end color: deep vibrant cyan (#22d3ee) at near-full opacity.
const NEW_R = 34;
const NEW_G = 211;
const NEW_B = 238;
const NEW_A = 0.95;

/**
 * Map a normalised trail-segment age to an RGBA color stop.
 *
 * @param t - Normalised age: **0 = oldest** (pale, transparent), **1 = newest**
 *   (deep bright cyan, opaque). Values outside [0, 1] are clamped.
 * @returns `[r, g, b, a]` — r/g/b are integers in [0, 255]; a is in [0, 1].
 */
export function trailColorStop(t: number): [r: number, g: number, b: number, a: number] {
  const c = Math.max(0, Math.min(1, t));
  return [
    Math.round(lerp(OLD_R, NEW_R, c)),
    Math.round(lerp(OLD_G, NEW_G, c)),
    Math.round(lerp(OLD_B, NEW_B, c)),
    lerp(OLD_A, NEW_A, c),
  ];
}

/** Number of quantisation stops for the material cache. */
export const N_COLOR_STOPS = 7;
