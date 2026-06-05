/**
 * mccants.ts — McCants classified TLE integration.
 *
 * Mike McCants' classfd.zip (~150–200 amateur-tracked classified objects) is
 * the only free source for NRO/recon satellites (KH-11, LACROSSE, NROL
 * payloads, MENTOR/ORION, etc.) absent from public CelesTrak catalogs.
 *
 * The proxy fetches and unzips classfd.zip server-side (CORS-blocked in the
 * browser). This module fetches the proxied TLE text, parses it from the
 * classic 3-line TLE format, and converts it to TLEJsonRecord (OMM shape) so
 * it drops straight into the existing SGP4 propagator worker.
 *
 * All public functions are resilient: they return [] / base on any failure so
 * the app continues working without classified data.
 */

import type { TLEJsonRecord } from './types';
import { mergeTLERecords } from './celestrak';
import { get, set } from 'idb-keyval';

const MCCANTS_API_URL = '/api/mccants/classfd';
const MCCANTS_SOURCE = 'McCants classfd';
const MCCANTS_CACHE_KEY = 'omniscope:satellites:mccants:classfd';
const MCCANTS_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

interface CachedMcCants {
  fetchedAt: number;
  records: TLEJsonRecord[];
}

// ---------------------------------------------------------------------------
// Internal TLE text parser
// ---------------------------------------------------------------------------

/**
 * Decode a TLE "decimal exponent" field (BSTAR / NDDOT).
 *
 * Format (8 chars): `SMMMMMSN`
 *   - S  = sign (' ' or '+' = positive, '-' = negative)
 *   - MMMMM = 5-digit mantissa → 0.MMMMM
 *   - S  = exponent sign
 *   - N  = 1-digit exponent
 *
 * Value = sign × 0.MMMMM × 10^(expSign × N)
 *
 * @example
 * decodeTleExponent(' 22303-3') // → 0.00022303
 * decodeTleExponent('-11606-4') // → -0.000011606
 * decodeTleExponent(' 00000-0') // → 0
 */
function decodeTleExponent(s: string): number {
  const sign = s.charAt(0) === '-' ? -1 : 1;
  const mantissa = parseInt(s.slice(1, 6), 10);
  if (isNaN(mantissa) || mantissa === 0) return 0;
  const expSign = s.charAt(6) === '-' ? -1 : 1;
  const exp = parseInt(s.charAt(7), 10);
  if (isNaN(exp)) return 0;
  return sign * mantissa * 1e-5 * Math.pow(10, expSign * exp);
}

/**
 * Convert a TLE epoch string ("YYDDD.DDDDDDDD") to ISO 8601.
 *
 * Year convention: YY ≥ 57 → 19YY (1957–1999), YY < 57 → 20YY (2000–2056).
 */
function tleDayToIso(epochStr: string): string {
  const yy = parseInt(epochStr.slice(0, 2), 10);
  const year = yy >= 57 ? 1900 + yy : 2000 + yy;
  const dayOfYear = parseFloat(epochStr.slice(2));
  const wholeDays = Math.floor(dayOfYear);
  const fracDay = dayOfYear - wholeDays;
  // Jan 1 of the epoch year, then advance (wholeDays – 1) whole days
  const base = Date.UTC(year, 0, wholeDays);
  const msOffset = Math.round(fracDay * 86_400_000);
  return new Date(base + msOffset).toISOString();
}

/**
 * Parse one 3-line TLE block (name + line1 + line2) into a TLEJsonRecord.
 *
 * Returns `null` if the block is malformed or required numeric fields are NaN.
 *
 * TLE field positions referenced here are 0-indexed (NASA spec is 1-indexed;
 * subtract 1 from all column numbers in the original documentation).
 *
 * @example
 * parseTleBlock(
 *   'USA-290',
 *   '1 43652U 18062A   24001.50000000  .00001000  00000-0  10000-4 0  9990',
 *   '2 43652  97.8000 100.0000 0001000  90.0000 270.0000 14.60000000 12345'
 * )
 */
export function parseTleBlock(
  nameLine: string,
  line1: string,
  line2: string,
): TLEJsonRecord | null {
  // ── Line 1 ─────────────────────────────────────────────────────────────
  const noradId = parseInt(line1.substring(2, 7).trim(), 10);
  if (isNaN(noradId) || noradId <= 0) return null;

  const classType = (line1[7] ?? 'U').trim() || 'U';

  // International Designator → reconstruct as "YYYY-NNNPPP"
  const idYear2 = line1.substring(9, 11).trim();
  const idLaunch = line1.substring(11, 14).trim();
  const idPiece = line1.substring(14, 17).trim();
  let objectId: string;
  if (idYear2) {
    const idYY = parseInt(idYear2, 10);
    const idFullYear = idYY >= 57 ? 1900 + idYY : 2000 + idYY;
    objectId = `${idFullYear}-${idLaunch}${idPiece}`.trimEnd();
  } else {
    objectId = String(noradId);
  }

  const epochStr = line1.substring(18, 32).trim();
  if (!epochStr) return null;
  const epoch = tleDayToIso(epochStr);

  // NDOT: "±.NNNNNNNN" — parseFloat handles leading spaces and signs correctly
  const meanMotionDot = parseFloat(line1.substring(33, 43));

  // NDDOT and BSTAR use the compact exponent format
  const meanMotionDdot = decodeTleExponent(line1.substring(44, 52));
  const bstar = decodeTleExponent(line1.substring(53, 61));

  const ephType = parseInt((line1[62] ?? '0').trim() || '0', 10);
  const elsetNoRaw = parseInt(line1.substring(64, 68).trim(), 10);
  const elementSetNo = isNaN(elsetNoRaw) ? 999 : elsetNoRaw;

  // ── Line 2 ─────────────────────────────────────────────────────────────
  const inclination = parseFloat(line2.substring(8, 16));
  const raan = parseFloat(line2.substring(17, 25));
  // Eccentricity: 7-digit field with implied decimal point (e.g. "0001937" → 0.0001937)
  const eccentricity = parseFloat('0.' + line2.substring(26, 33).trim());
  const argPerigee = parseFloat(line2.substring(34, 42));
  const meanAnomaly = parseFloat(line2.substring(43, 51));
  const meanMotion = parseFloat(line2.substring(52, 63));
  const revAtEpochRaw = parseInt(line2.substring(63, 68).trim(), 10);
  const revAtEpoch = isNaN(revAtEpochRaw) ? 0 : revAtEpochRaw;

  // Reject clearly malformed blocks
  if (
    isNaN(inclination) ||
    isNaN(raan) ||
    isNaN(eccentricity) ||
    isNaN(meanMotion) ||
    meanMotion <= 0
  ) {
    return null;
  }

  return {
    OBJECT_NAME: nameLine.trim(),
    OBJECT_ID: objectId,
    EPOCH: epoch,
    MEAN_MOTION: meanMotion,
    ECCENTRICITY: eccentricity,
    INCLINATION: inclination,
    RA_OF_ASC_NODE: raan,
    ARG_OF_PERICENTER: argPerigee,
    MEAN_ANOMALY: meanAnomaly,
    EPHEMERIS_TYPE: isNaN(ephType) ? 0 : ephType,
    CLASSIFICATION_TYPE: classType,
    NORAD_CAT_ID: noradId,
    ELEMENT_SET_NO: elementSetNo,
    REV_AT_EPOCH: revAtEpoch,
    BSTAR: bstar,
    MEAN_MOTION_DOT: isNaN(meanMotionDot) ? 0 : meanMotionDot,
    MEAN_MOTION_DDOT: meanMotionDdot,
  };
}

/**
 * Parse a full 3-line TLE text file into an array of TLEJsonRecord.
 *
 * Blank lines and comment lines (starting with `#`) are skipped.  Malformed
 * blocks are silently dropped — the surrounding valid records are still
 * returned.  A block is: one name line, one TLE line-1, one TLE line-2 (lines
 * that start with '1 ' and '2 ' respectively).
 *
 * @param text - Raw TLE text content from classfd.tle (or any 3-line TLE file)
 * @returns Array of parsed TLEJsonRecord, one per valid satellite
 */
export function parseTleText(text: string): TLEJsonRecord[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0 && !l.startsWith('#'));

  const records: TLEJsonRecord[] = [];
  let i = 0;

  while (i < lines.length) {
    const nameLine = lines[i]!;

    // Skip lines that look like TLE data lines without a preceding name
    if (nameLine.startsWith('1 ') || nameLine.startsWith('2 ')) {
      i++;
      continue;
    }

    const line1 = lines[i + 1];
    const line2 = lines[i + 2];

    if (
      line1 === undefined ||
      line2 === undefined ||
      !line1.startsWith('1 ') ||
      !line2.startsWith('2 ')
    ) {
      i++;
      continue;
    }

    const record = parseTleBlock(nameLine, line1, line2);
    if (record !== null) records.push(record);

    i += 3;
  }

  return records;
}

// ---------------------------------------------------------------------------
// Network fetch
// ---------------------------------------------------------------------------

/**
 * Fetch the McCants classfd TLE catalog from the proxy and return parsed
 * TLEJsonRecord objects.
 *
 * Results are cached in IndexedDB for 24 hours so subsequent page loads do
 * not re-hit the proxy until the data is stale.
 *
 * Resilient: returns `[]` on any network or parse error (logs a warning) so
 * the app continues with only the CelesTrak data.
 *
 * @param signal - Optional AbortSignal for cancellation
 */
export async function fetchMcCantsClassified(signal?: AbortSignal): Promise<TLEJsonRecord[]> {
  // Try IndexedDB cache first (24 h TTL)
  try {
    const cached = await get<CachedMcCants>(MCCANTS_CACHE_KEY);
    if (cached && Date.now() - cached.fetchedAt < MCCANTS_CACHE_TTL_MS) {
      return cached.records;
    }
  } catch {
    // Cache read failure is non-critical — fall through to network fetch
  }

  let text: string;
  try {
    const response = await fetch(MCCANTS_API_URL, { signal });
    if (!response.ok) {
      console.warn(`[Satellites] ${MCCANTS_SOURCE} proxy returned ${response.status} — skipping`);
      return [];
    }
    text = await response.text();
  } catch (err) {
    if (signal?.aborted) return [];
    console.warn(`[Satellites] ${MCCANTS_SOURCE} fetch failed (non-fatal):`, err);
    return [];
  }

  let records: TLEJsonRecord[];
  try {
    records = parseTleText(text);
    console.info(`[Satellites] ${MCCANTS_SOURCE}: parsed ${records.length} classified objects`);
  } catch (err) {
    console.warn(`[Satellites] ${MCCANTS_SOURCE} parse failed (non-fatal):`, err);
    return [];
  }

  // Cache for next session (non-critical write)
  try {
    await set(MCCANTS_CACHE_KEY, { fetchedAt: Date.now(), records } satisfies CachedMcCants);
  } catch {
    // IndexedDB write failure is non-critical
  }

  return records;
}

/**
 * Fetch McCants classfd and merge into `baseRecords`, deduplicating by NORAD ID.
 *
 * CelesTrak base records take precedence on any NORAD collision (in practice
 * classified objects never appear in CelesTrak's public catalog, so there
 * should be zero duplicates).
 *
 * Resilient: if the fetch or parse fails for any reason, `baseRecords` is
 * returned unchanged.
 *
 * @param baseRecords - Records already loaded (typically from CelesTrak + military)
 * @param signal      - Optional AbortSignal for cancellation
 * @returns Merged, deduplicated TLEJsonRecord array
 */
export async function mergeMcCantsClassified(
  baseRecords: TLEJsonRecord[],
  signal?: AbortSignal,
): Promise<TLEJsonRecord[]> {
  const classifiedRecords = await fetchMcCantsClassified(signal);

  if (classifiedRecords.length === 0) return baseRecords;

  const merged = mergeTLERecords(baseRecords, classifiedRecords);
  const newCount = merged.length - baseRecords.length;
  if (newCount > 0) {
    console.info(`[Satellites] Added ${newCount} unique classified object(s) from ${MCCANTS_SOURCE}`);
  }
  return merged;
}
