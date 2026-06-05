/**
 * Aircraft type categories derived from the adsb.lol dbFlags bitfield.
 *
 * dbFlags is a bitmask returned per aircraft:
 *   bit 0 (1): military
 *   bit 1 (2): interesting / special
 *   bit 2 (4): PIA (Privacy ICAO Address)
 *   bit 3 (8): LADD (Limiting Aircraft Data Displayed)
 *
 * Only military and interesting affect rendering (color + filter).
 * PIA and LADD carry no visual distinction in the core set.
 */

export type FlightCategory = 'military' | 'interesting' | 'normal';

/** Per-category visibility flags — all on by default. */
export type FlightTypeFilter = Record<FlightCategory, boolean>;

export const DEFAULT_FLIGHT_TYPE_FILTER: FlightTypeFilter = {
  military: true,
  interesting: true,
  normal: true,
};

/** Ordered list of all categories for iteration (highest-priority first). */
export const FLIGHT_CATEGORIES: readonly FlightCategory[] = [
  'military',
  'interesting',
  'normal',
];

/**
 * Classify an aircraft from the raw dbFlags bitfield (adsb.lol / airplanes.live).
 * Military takes priority over interesting when both bits are set.
 *
 * @param dbFlags - Raw bitmask value from the API (0 if absent)
 */
export function classifyFromDbFlags(dbFlags: number): FlightCategory {
  if (dbFlags & 1) return 'military';
  if (dbFlags & 2) return 'interesting';
  return 'normal';
}

/**
 * Classify an aircraft from the already-normalized boolean flags on the
 * {@link Aircraft} type. Military takes priority over interesting.
 *
 * @param isMilitary - True when dbFlags bit 0 is set
 * @param isInteresting - True when dbFlags bit 1 is set
 */
export function classifyAircraft(
  isMilitary: boolean,
  isInteresting: boolean,
): FlightCategory {
  if (isMilitary) return 'military';
  if (isInteresting) return 'interesting';
  return 'normal';
}
