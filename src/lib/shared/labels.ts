/**
 * Pure helpers for deriving label text shown on the Cesium globe.
 * Extracted as pure functions so they can be unit-tested without Cesium.
 */

/**
 * Determine the display text for a flight label.
 *
 * Returns the trimmed callsign when present (e.g. `QTR651`).
 * Falls back to the trimmed tail/registration (e.g. `N12345`) when the
 * callsign is absent. Returns an empty string when both are absent —
 * callers should skip rendering a label for that aircraft.
 *
 * @param callsign - ATC callsign from live feed (may be null or blank)
 * @param registration - Tail number / registration (may be null)
 * @returns The best available identifier string, or `''` if none
 */
export function pickFlightLabelText(
  callsign: string | null,
  registration: string | null,
): string {
  const cs = callsign?.trim();
  if (cs) return cs;
  const reg = registration?.trim();
  return reg ?? '';
}

/**
 * Format a latitude for display in an inspector panel.
 *
 * Renders the absolute value to four decimal places followed by a degree sign,
 * a space, and the correct hemisphere suffix (`N` for ≥ 0, `S` for < 0). This is
 * the canonical coordinate format shared by every entity inspector so positions
 * render identically regardless of data source.
 *
 * @param lat - Signed latitude in decimal degrees (−90 … 90)
 * @returns e.g. `"37.7749° N"`, `"33.8688° S"`, `"0.0000° N"`
 * @example
 * formatLatitude(37.7749)  // "37.7749° N"
 * formatLatitude(-33.8688) // "33.8688° S"
 */
export function formatLatitude(lat: number): string {
  return `${Math.abs(lat).toFixed(4)}° ${lat >= 0 ? 'N' : 'S'}`;
}

/**
 * Format a longitude for display in an inspector panel.
 *
 * Renders the absolute value to four decimal places followed by a degree sign,
 * a space, and the correct hemisphere suffix (`E` for ≥ 0, `W` for < 0). Pairs
 * with {@link formatLatitude} as the canonical coordinate format shared by every
 * entity inspector.
 *
 * @param lon - Signed longitude in decimal degrees (−180 … 180)
 * @returns e.g. `"122.4194° W"`, `"151.2093° E"`, `"0.0000° E"`
 * @example
 * formatLongitude(-122.4194) // "122.4194° W"
 * formatLongitude(151.2093)  // "151.2093° E"
 */
export function formatLongitude(lon: number): string {
  return `${Math.abs(lon).toFixed(4)}° ${lon >= 0 ? 'E' : 'W'}`;
}
