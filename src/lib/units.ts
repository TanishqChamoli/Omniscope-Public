/**
 * Speed unit conversion helpers.
 *
 * Internal filter stores always keep values in **knots**. These utilities
 * convert to/from km/h for display and input, and format a speed string in
 * the user's preferred unit.
 *
 * Conversion factor: 1 kn = 1.852 km/h (exact by international definition).
 */

/** Preferred unit for speed display/input. Filter stores remain in knots. */
export type SpeedUnit = 'kmh' | 'knots';

const KTS_TO_KMH = 1.852;

/** Convert knots to km/h. */
export function ktsToKmh(knots: number): number {
  return knots * KTS_TO_KMH;
}

/** Convert km/h to knots. */
export function kmhToKts(kmh: number): number {
  return kmh / KTS_TO_KMH;
}

/**
 * Format a speed value (stored in knots) for display in the requested unit.
 *
 * @param valueKts  Speed in knots (the canonical stored value).
 * @param unit      Target display unit.
 * @returns         Human-readable string, e.g. `"463 km/h"` or `"250 kn"`.
 *
 * @example
 * formatSpeed(250, 'kmh')   // "463 km/h"
 * formatSpeed(250, 'knots') // "250 kn"
 * formatSpeed(0,   'kmh')   // "0 km/h"
 */
export function formatSpeed(valueKts: number, unit: SpeedUnit): string {
  if (unit === 'kmh') {
    return `${Math.round(ktsToKmh(valueKts))} km/h`;
  }
  return `${Math.round(valueKts)} kn`;
}
