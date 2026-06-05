/**
 * Coordinate formatting helpers — decimal and DMS (degrees / minutes / seconds).
 *
 * Pure, self-contained string formatters used by the globe right-click context
 * menu to render and copy point coordinates. Latitude is signed in (−90, 90]
 * (northern positive); longitude is signed in (−180, 180] (eastern positive).
 *
 * `formatLatLonPair`   → machine-readable decimal (`"37.7749, -122.4194"`)
 * `formatLatLonHuman`  → decimal with hemisphere suffixes
 * `latToDMS` / `lonToDMS` / `formatLatLonDMS` → degrees-minutes-seconds form
 *
 * Mirrors the precision conventions used elsewhere in the app — 4 decimal
 * digits (~11 m at the equator) for the decimal forms, 2 decimal digits on
 * arcseconds (~30 cm) for the DMS form, both ample for a point pick.
 */

/** Pad an integer to a minimum width with leading zeros. */
function padZero(n: number, width: number): string {
  const s = Math.abs(Math.trunc(n)).toString();
  return s.length >= width ? s : '0'.repeat(width - s.length) + s;
}

/**
 * Format a single signed coordinate as a degrees-minutes-seconds string with a
 * hemisphere suffix.
 *
 * @param value Signed decimal degrees.
 * @param hemiPos Hemisphere letter for non-negative values (`'N'` for lat, `'E'` for lon).
 * @param hemiNeg Hemisphere letter for negative values (`'S'` for lat, `'W'` for lon).
 * @param degPad Minimum width of the degrees integer (2 for lat, 3 for lon).
 * @param secPrecision Decimal places retained on the arcseconds component.
 */
function toDMSCore(
  value: number,
  hemiPos: string,
  hemiNeg: string,
  degPad: number,
  secPrecision: number,
): string {
  if (!Number.isFinite(value)) return `—° —' —" ${hemiPos}`;
  const hemi = value >= 0 ? hemiPos : hemiNeg;
  const abs = Math.abs(value);
  let deg = Math.floor(abs);
  const minFloat = (abs - deg) * 60;
  let min = Math.floor(minFloat);
  let sec = (minFloat - min) * 60;

  // Carry rounding so 59.999... at secPrecision doesn't surface as 60.00".
  const factor = 10 ** secPrecision;
  sec = Math.round(sec * factor) / factor;
  if (sec >= 60) {
    sec = 0;
    min += 1;
  }
  if (min >= 60) {
    min = 0;
    deg += 1;
  }

  // Pad the integer portion of the arcseconds to 2 digits (e.g. "9.84" → "09.84",
  // "30" → "30") so DMS strings line up cleanly. `toFixed(0)` produces no decimal
  // point, so we pad the whole string in that case.
  let secStr = sec.toFixed(secPrecision);
  const dot = secStr.indexOf('.');
  const intLen = dot === -1 ? secStr.length : dot;
  if (intLen < 2) secStr = '0'.repeat(2 - intLen) + secStr;

  return `${padZero(deg, degPad)}° ${padZero(min, 2)}' ${secStr}" ${hemi}`;
}

/**
 * Format a signed latitude in (−90, 90] as a DMS string with N/S suffix.
 *
 * @example
 * latToDMS(37.7749)  // "37° 46' 29.64\" N"
 * latToDMS(-33.8688) // "33° 52' 07.68\" S"
 */
export function latToDMS(lat: number, secPrecision = 2): string {
  return toDMSCore(lat, 'N', 'S', 2, secPrecision);
}

/**
 * Format a signed longitude in (−180, 180] as a DMS string with E/W suffix.
 *
 * @example
 * lonToDMS(-122.4194) // "122° 25' 09.84\" W"
 * lonToDMS(151.2093)  // "151° 12' 33.48\" E"
 */
export function lonToDMS(lon: number, secPrecision = 2): string {
  return toDMSCore(lon, 'E', 'W', 3, secPrecision);
}

/**
 * Combined latitude + longitude DMS pair, separated by `", "`.
 *
 * @example
 * formatLatLonDMS(37.7749, -122.4194)
 * // → "37° 46' 29.64\" N, 122° 25' 09.84\" W"
 */
export function formatLatLonDMS(lat: number, lon: number, secPrecision = 2): string {
  return `${latToDMS(lat, secPrecision)}, ${lonToDMS(lon, secPrecision)}`;
}

/**
 * Machine-readable signed decimal pair `"lat, lon"` — the form most external
 * tools (Google Maps, GIS clients, copy-paste search) accept directly.
 *
 * @example
 * formatLatLonPair(37.7749, -122.4194)        // "37.7749, -122.4194"
 * formatLatLonPair(0, 0)                       // "0.0000, 0.0000"
 */
export function formatLatLonPair(lat: number, lon: number, precision = 4): string {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return '—, —';
  return `${lat.toFixed(precision)}, ${lon.toFixed(precision)}`;
}

/**
 * Human-readable decimal pair with N/S/E/W hemisphere suffixes.
 *
 * @example
 * formatLatLonHuman(37.7749, -122.4194) // "37.7749° N, 122.4194° W"
 * formatLatLonHuman(-33.8688, 151.2093) // "33.8688° S, 151.2093° E"
 */
export function formatLatLonHuman(lat: number, lon: number, precision = 4): string {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return '—, —';
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(precision)}° ${ns}, ${Math.abs(lon).toFixed(precision)}° ${ew}`;
}
