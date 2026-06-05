import { z } from 'zod';
import { get, set } from 'idb-keyval';
import { json2satrec } from 'satellite.js';
import type { SatelliteRecord, SatelliteCategory, TLEJsonRecord } from './types';

const CELESTRAK_GP_URL = 'https://celestrak.org/NORAD/elements/gp.php';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const TLEJsonSchema = z.object({
  OBJECT_NAME: z.string(),
  OBJECT_ID: z.string(),
  EPOCH: z.string(),
  MEAN_MOTION: z.coerce.number(),
  ECCENTRICITY: z.coerce.number(),
  INCLINATION: z.coerce.number(),
  RA_OF_ASC_NODE: z.coerce.number(),
  ARG_OF_PERICENTER: z.coerce.number(),
  MEAN_ANOMALY: z.coerce.number(),
  EPHEMERIS_TYPE: z.coerce.number().default(0),
  CLASSIFICATION_TYPE: z.string().default('U'),
  NORAD_CAT_ID: z.coerce.number(),
  ELEMENT_SET_NO: z.coerce.number().default(999),
  REV_AT_EPOCH: z.coerce.number().default(0),
  BSTAR: z.coerce.number(),
  MEAN_MOTION_DOT: z.coerce.number(),
  MEAN_MOTION_DDOT: z.coerce.number().default(0),
});

const CelesTrakResponseSchema = z.array(TLEJsonSchema);

interface CachedTLEData {
  fetchedAt: number;
  records: TLEJsonRecord[];
}

function cacheKey(group: string): string {
  return `omniscope:satellites:tle:${group}`;
}

async function getCachedRecords(group: string): Promise<TLEJsonRecord[] | null> {
  try {
    const cached = await get<CachedTLEData>(cacheKey(group));
    if (!cached) return null;

    const age = Date.now() - cached.fetchedAt;
    if (age > CACHE_TTL_MS) return null;

    return cached.records;
  } catch {
    return null;
  }
}

async function setCachedRecords(group: string, records: TLEJsonRecord[]): Promise<void> {
  try {
    await set(cacheKey(group), { fetchedAt: Date.now(), records });
  } catch {
    // IndexedDB write failure is non-critical
  }
}

function tleJsonToSatelliteRecord(raw: TLEJsonRecord, category?: SatelliteCategory): SatelliteRecord | null {
  try {
    const satrec = json2satrec(raw as never);
    if (!satrec || satrec.error !== 0) return null;

    return {
      noradId: raw.NORAD_CAT_ID,
      name: raw.OBJECT_NAME,
      category,
      satrec,
    };
  } catch {
    return null;
  }
}

/**
 * Fetch satellite TLE data from CelesTrak.
 * Uses IndexedDB cache (24h TTL) to avoid redundant fetches.
 *
 * @param group - CelesTrak group name (default: 'active')
 * @param signal - Optional AbortSignal for cancellation
 * @returns Array of SatelliteRecord with initialized satrec objects
 */
export async function fetchSatellites(
  group: string = 'active',
  signal?: AbortSignal,
): Promise<SatelliteRecord[]> {
  const cached = await getCachedRecords(group);
  if (cached) {
    return parseTLERecords(cached, group as SatelliteCategory);
  }

  const url = `${CELESTRAK_GP_URL}?GROUP=${encodeURIComponent(group)}&FORMAT=json`;
  const response = await fetch(url, { signal });

  if (!response.ok) {
    throw new Error(`CelesTrak fetch failed: ${response.status} ${response.statusText}`);
  }

  const json: unknown = await response.json();
  const parsed = CelesTrakResponseSchema.parse(json);

  await setCachedRecords(group, parsed);

  return parseTLERecords(parsed, group as SatelliteCategory);
}

/**
 * Fetch raw TLE JSON records (for passing to Web Worker).
 * Uses IndexedDB cache (24h TTL).
 */
export async function fetchTLEJson(
  group: string = 'active',
  signal?: AbortSignal,
): Promise<TLEJsonRecord[]> {
  const cached = await getCachedRecords(group);
  if (cached) return cached;

  const url = `${CELESTRAK_GP_URL}?GROUP=${encodeURIComponent(group)}&FORMAT=json`;
  const response = await fetch(url, { signal });

  if (!response.ok) {
    throw new Error(`CelesTrak fetch failed: ${response.status} ${response.statusText}`);
  }

  const json: unknown = await response.json();
  const parsed = CelesTrakResponseSchema.parse(json);

  await setCachedRecords(group, parsed);
  return parsed;
}

/**
 * Merge two arrays of TLE records, deduplicating by NORAD catalog ID.
 * Records in `base` take precedence; records in `supplemental` are appended
 * only if their NORAD_CAT_ID is not already present in `base`.
 *
 * This is a pure function with no side effects — suitable for unit tests.
 *
 * @param base         - Primary record set (e.g. from GROUP=active)
 * @param supplemental - Additional records to merge in (e.g. from GROUP=military)
 * @returns Merged array with duplicates removed
 */
export function mergeTLERecords(
  base: TLEJsonRecord[],
  supplemental: TLEJsonRecord[],
): TLEJsonRecord[] {
  if (supplemental.length === 0) return base;
  const existingIds = new Set(base.map((r) => r.NORAD_CAT_ID));
  const newRecords  = supplemental.filter((r) => !existingIds.has(r.NORAD_CAT_ID));
  return newRecords.length === 0 ? base : [...base, ...newRecords];
}

/**
 * Fetch the supplemental CelesTrak GROUP=military catalog (~23 dedicated
 * military objects) and merge it into `baseRecords`, deduplicating by
 * NORAD catalog ID.
 *
 * Resilient: if the supplemental fetch fails for any reason (network error,
 * parse error, CORS, etc.) a warning is logged and `baseRecords` is returned
 * unchanged so the app continues with the active-group data.
 *
 * @param baseRecords - Records already fetched (typically GROUP=active)
 * @param signal      - Optional AbortSignal for cancellation
 * @returns Merged, deduplicated array of TLEJsonRecord
 */
export async function mergeMilitarySupplemental(
  baseRecords: TLEJsonRecord[],
  signal?: AbortSignal,
): Promise<TLEJsonRecord[]> {
  let militaryRecords: TLEJsonRecord[];

  try {
    militaryRecords = await fetchTLEJson('military', signal);
  } catch (err) {
    if (signal?.aborted) return baseRecords; // normal cancellation — no warning
    console.warn('[Satellites] Supplemental GROUP=military fetch failed (non-fatal):', err);
    return baseRecords;
  }

  if (militaryRecords.length === 0) return baseRecords;

  const merged   = mergeTLERecords(baseRecords, militaryRecords);
  const newCount = merged.length - baseRecords.length;

  if (newCount > 0) {
    console.info(`[Satellites] Merged ${newCount} unique military record(s) from GROUP=military`);
  }
  return merged;
}

function parseTLERecords(records: TLEJsonRecord[], category?: SatelliteCategory): SatelliteRecord[] {
  const results: SatelliteRecord[] = [];
  for (const raw of records) {
    const record = tleJsonToSatelliteRecord(raw, category);
    if (record) results.push(record);
  }
  return results;
}
