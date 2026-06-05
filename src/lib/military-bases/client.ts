import { get, set } from 'idb-keyval';
import type { MilitaryBase } from './types';
import { militaryBasesResponseSchema, normalizeMilitaryBasesResponse } from './types';

/**
 * OSM military installations, served via the omniscope proxy (Overpass has no
 * CORS and requires a server-side request). Static dataset — fetched once and
 * reused from an IndexedDB cache across sessions until the TTL lapses.
 */
const MILITARY_BASES_URL = '/api/military-bases';

const CACHE_KEY = 'omniscope:military-bases:v1';
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

interface CachedMilitaryBasesData {
  fetchedAt: number;
  bases: MilitaryBase[];
}

async function getCached(): Promise<MilitaryBase[] | null> {
  try {
    const cached = await get<CachedMilitaryBasesData>(CACHE_KEY);
    if (!cached) return null;
    if (Date.now() - cached.fetchedAt > CACHE_TTL_MS) return null;
    return cached.bases;
  } catch {
    return null;
  }
}

async function setCached(bases: MilitaryBase[]): Promise<void> {
  try {
    await set(CACHE_KEY, { fetchedAt: Date.now(), bases });
  } catch {
    // IndexedDB write failure is non-critical
  }
}

/**
 * Fetch OSM military installations as normalized {@link MilitaryBase}s.
 * Uses an IndexedDB cache (30-day TTL) — this is a static dataset, so a single
 * fetch is reused across sessions until the TTL lapses or the key version bumps.
 *
 * @param signal - Optional AbortSignal for cancellation
 * @returns Array of normalized, coordinate-valid military bases
 */
export async function fetchMilitaryBases(signal?: AbortSignal): Promise<MilitaryBase[]> {
  const cached = await getCached();
  if (cached) return cached;

  const response = await fetch(MILITARY_BASES_URL, { signal });

  if (!response.ok) {
    throw new Error(`Military bases fetch error: ${response.status} ${response.statusText}`);
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch (parseErr) {
    throw new Error(
      `Military bases response is not valid JSON: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
    );
  }

  const { fetchedAt } = militaryBasesResponseSchema.parse(json);
  const bases = normalizeMilitaryBasesResponse(json);

  // An empty dataset means the proxy has neither live nor fallback data to serve
  // (it should always at least serve the static fallback, so this is rare).
  // Degrade gracefully: return [] WITHOUT caching so a later enable re-attempts.
  if (bases.length === 0) {
    if (import.meta.env.DEV) {
      console.info('[military-bases] proxy returned no installations');
    }
    return [];
  }

  // `fetchedAt === null` marks the proxy's STATIC FALLBACK (or a still-cold
  // cache): a real live/durable result always carries a numeric fetchedAt. Render
  // the fallback so the layer is never empty, but do NOT persist it — a 30-day
  // IndexedDB cache of the small (~80-site) fallback would pin it in place of the
  // far richer live OSM dataset for weeks. Only a real result is cached; until one
  // exists, every load re-checks the proxy and picks up live data (from Overpass
  // or the durable DB cache) as soon as it becomes available.
  if (fetchedAt === null) {
    if (import.meta.env.DEV) {
      console.info(`[military-bases] serving ${bases.length} fallback installations (proxy has no live data yet)`);
    }
    return bases;
  }

  if (import.meta.env.DEV) {
    console.info(`[military-bases] loaded ${bases.length} installations`);
  }

  await setCached(bases);

  return bases;
}
