/**
 * TLE epoch-validity helpers for SGP4 propagation.
 *
 * SGP4 accuracy degrades as the target time drifts away from a TLE's epoch.
 * Within roughly two weeks the positional error is small; far beyond that the
 * propagated state can be wildly wrong. During playback the user can scrub the
 * clock to a time far from a given satellite's TLE epoch, so we skip records
 * whose epoch is too far from the requested time rather than draw a bogus dot.
 *
 * @module epochValidity
 */

const MS_PER_DAY = 86_400_000;

// CelesTrak OMM JSON emits naive timestamps without a timezone designator
// (e.g. "2026-01-10T12:00:00.000000"); a trailing 'Z' or numeric offset means
// the string is already zoned.
const HAS_TIMEZONE = /[zZ]$|[+-]\d\d:?\d\d$/;

/**
 * Parse a TLE/OMM `EPOCH` string to Unix milliseconds (UTC).
 *
 * Naive timestamps (no timezone designator) are interpreted as UTC, matching
 * the CelesTrak GP convention. Strings that already carry a `Z` or numeric
 * offset are parsed as-is. Sub-millisecond precision (e.g. 6 fractional digits)
 * is tolerated — JavaScript truncates to millisecond resolution.
 *
 * @param epoch - ISO-8601-like epoch string from a {@link TLEJsonRecord}.
 * @returns Epoch in Unix milliseconds, or `NaN` if the string is unparseable.
 *
 * @example
 * epochToMs('2026-01-10T12:00:00.000000') // → 1768046400000 (treated as UTC)
 * epochToMs('2024-01-01T00:00:00Z')       // → 1704067200000
 */
export function epochToMs(epoch: string): number {
  return Date.parse(HAS_TIMEZONE.test(epoch) ? epoch : `${epoch}Z`);
}

/**
 * Returns `true` when `targetMs` lies within `maxAgeDays` of the record's TLE
 * epoch (in either direction).
 *
 * Permissive on parse failure: an unparseable epoch returns `true` so a
 * malformed timestamp never silently hides a satellite — the downstream
 * altitude sanity check still guards against absurd propagation output.
 *
 * @param epoch      - ISO-8601-like epoch string from a {@link TLEJsonRecord}.
 * @param targetMs   - Target propagation time in Unix milliseconds.
 * @param maxAgeDays - Maximum allowed |target − epoch| separation, in days.
 */
export function isWithinEpochValidity(epoch: string, targetMs: number, maxAgeDays: number): boolean {
  const epochMs = epochToMs(epoch);
  if (Number.isNaN(epochMs)) return true;
  return Math.abs(targetMs - epochMs) <= maxAgeDays * MS_PER_DAY;
}
