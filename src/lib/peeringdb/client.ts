import { get, set } from 'idb-keyval';
import type { Facility } from './types';
import { normalizeFacilities } from './types';

/**
 * PeeringDB internet-infrastructure facilities (data centers / colocation /
 * interconnection sites), fetched browser-direct from the free public PeeringDB
 * REST API — no auth required for reads, and the API is CORS-enabled
 * (`Access-Control-Allow-Origin` reflects the request origin), so no proxy is
 * needed. We request only the handful of fields we render via the `fields`
 * query param to keep the payload small (~1.7 MB vs the full ~12 MB row).
 *
 * Static dataset ⇒ a long-lived IndexedDB cache is appropriate.
 */
const PEERINGDB_FAC_URL =
  'https://www.peeringdb.com/api/fac?fields=' +
  'id,name,name_long,city,country,latitude,longitude,org_name,net_count,ix_count,carrier_count,region_continent';

const CACHE_KEY = 'omniscope:peeringdb:v1';
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

interface CachedFacilities {
  fetchedAt: number;
  facilities: Facility[];
}

async function getCached(): Promise<Facility[] | null> {
  try {
    const cached = await get<CachedFacilities>(CACHE_KEY);
    if (!cached) return null;
    if (Date.now() - cached.fetchedAt > CACHE_TTL_MS) return null;
    return cached.facilities;
  } catch {
    return null;
  }
}

async function setCached(facilities: Facility[]): Promise<void> {
  try {
    await set(CACHE_KEY, { fetchedAt: Date.now(), facilities });
  } catch {
    // IndexedDB write failure is non-critical — we just re-fetch next session.
  }
}

/**
 * Fetch + normalize the PeeringDB facilities dataset into typed
 * {@link Facility}s. Backed by an IndexedDB cache (30-day TTL) so the dataset is
 * downloaded + parsed once and reused across sessions until the TTL lapses or
 * the `v1` key is bumped. Coordinate-less facilities are dropped during
 * normalization.
 *
 * @param signal - Optional AbortSignal for cancellation
 * @returns Array of normalized, coordinate-valid facilities
 * @throws If the network request fails or the response yields zero usable rows
 */
export async function fetchFacilities(signal?: AbortSignal): Promise<Facility[]> {
  const cached = await getCached();
  if (cached) return cached;

  const response = await fetch(PEERINGDB_FAC_URL, {
    signal,
    headers: { Accept: 'application/json' },
  });

  if (!response.ok) {
    throw new Error(`PeeringDB fetch error: ${response.status} ${response.statusText}`);
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch (parseErr) {
    throw new Error(
      `PeeringDB response is not valid JSON: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
    );
  }

  const facilities = normalizeFacilities(json);

  if (facilities.length === 0) {
    throw new Error('PeeringDB dataset produced 0 usable rows — /api/fac shape may have changed');
  }

  if (import.meta.env.DEV) {
    console.info(`[peeringdb] loaded ${facilities.length} facilities`);
  }

  await setCached(facilities);

  return facilities;
}
