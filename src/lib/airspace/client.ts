import { get, set } from 'idb-keyval';
import type { Airspace, AirspaceResult } from './types';
import { parseAirspaceResponse } from './types';

/**
 * Restricted / special-use airspace endpoint, served by the local proxy
 * (`proxy/airspace.mjs`). A PURE in-memory cache read upstream — the proxy's
 * own collector refreshes from OpenAIP on a 24 h AIRAC cadence — so this is a
 * slow-changing, effectively static dataset from the browser's perspective.
 *
 * When the proxy has no `OPENAIP_API_KEY` configured it returns
 * `{ airspaces: [], fetchedAt: null }` (graceful empty), which we surface
 * unchanged (and never cache, so it self-heals once a key is added).
 */
const AIRSPACE_URL = '/api/airspace';

const CACHE_KEY = 'omniscope:airspace:v1';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 h — matches the proxy AIRAC refresh cadence

interface CachedAirspaceData {
  cachedAt: number;
  fetchedAt: number | null;
  airspaces: Airspace[];
}

async function getCached(): Promise<AirspaceResult | null> {
  try {
    const cached = await get<CachedAirspaceData>(CACHE_KEY);
    if (!cached) return null;
    if (Date.now() - cached.cachedAt > CACHE_TTL_MS) return null;
    if (!Array.isArray(cached.airspaces) || cached.airspaces.length === 0) return null;
    return { airspaces: cached.airspaces, fetchedAt: cached.fetchedAt };
  } catch {
    return null;
  }
}

async function setCached(result: AirspaceResult): Promise<void> {
  try {
    await set(CACHE_KEY, {
      cachedAt: Date.now(),
      fetchedAt: result.fetchedAt,
      airspaces: result.airspaces,
    } satisfies CachedAirspaceData);
  } catch {
    // IndexedDB write failure is non-critical — next session just re-fetches.
  }
}

/**
 * Fetch normalized restricted / special-use airspaces.
 *
 * Uses an IndexedDB cache (24 h TTL): a non-empty snapshot is reused across
 * sessions until the TTL lapses. An EMPTY result (key-absent on the proxy, or a
 * transient empty fetch) is returned but NOT cached, so the layer self-heals as
 * soon as the proxy has data. Throws on network / non-OK responses so the caller
 * can surface an error state.
 *
 * @param signal - Optional AbortSignal for cancellation.
 * @returns Normalized airspaces + the proxy's last-fetch stamp.
 */
export async function fetchAirspaces(signal?: AbortSignal): Promise<AirspaceResult> {
  const cached = await getCached();
  if (cached) return cached;

  const response = await fetch(AIRSPACE_URL, { signal });
  if (!response.ok) {
    throw new Error(`Airspace fetch error: ${response.status} ${response.statusText}`);
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch (parseErr) {
    throw new Error(
      `Airspace response is not valid JSON: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
    );
  }

  const result = parseAirspaceResponse(json);

  // Only persist a non-empty snapshot. An empty result (no API key on the proxy)
  // must not be cached, or the layer would stay empty for 24 h after a key is set.
  if (result.airspaces.length > 0) {
    await setCached(result);
  }

  if (import.meta.env.DEV) {
    console.info(`[airspace] loaded ${result.airspaces.length} airspaces`);
  }

  return result;
}
