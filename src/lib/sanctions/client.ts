import { get, set } from 'idb-keyval';
import type { SanctionedVessel, SanctionsIndex } from './types';
import { buildSanctionsIndex, normalizeSanctionsResponse } from './types';

/**
 * OFAC SDN sanctioned vessels, served via the omniscope proxy (treasury.gov
 * sends no CORS headers, so the browser cannot fetch the ~6 MB SDN CSV
 * directly). Slow-changing dataset — fetched once and reused from an IndexedDB
 * cache across sessions until the 24 h TTL lapses (mirroring the server cache).
 */
const SANCTIONS_URL = '/api/sanctions/vessels';

const CACHE_KEY = 'omniscope:sanctions:v1';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h — matches the OFAC refresh cadence.

/**
 * Hard ceiling on the network round-trip. Without it a slow or unreachable proxy
 * leaves the layer wedged on an eternal "Loading OFAC SDN list…" spinner. On
 * expiry the in-flight request is aborted and a clear timeout error is thrown,
 * which the store surfaces as a graceful failure rather than a frozen spinner.
 */
const SANCTIONS_FETCH_TIMEOUT_MS = 15_000;

interface CachedSanctions {
  /** When WE cached it (drives client cache freshness). */
  cachedAt: number;
  /** Normalized sanctioned vessels (identifiers already canonical or null). */
  vessels: SanctionedVessel[];
  /** Upstream OFAC fetch time, threaded through for the inspector "as of" hint. */
  sourceFetchedAt: number | null;
}

async function getCached(): Promise<SanctionsIndex | null> {
  try {
    const cached = await get<CachedSanctions>(CACHE_KEY);
    if (!cached) return null;
    if (Date.now() - cached.cachedAt > CACHE_TTL_MS) return null;
    return buildSanctionsIndex(cached.vessels, cached.sourceFetchedAt);
  } catch {
    return null;
  }
}

async function setCached(index: SanctionsIndex): Promise<void> {
  try {
    await set(CACHE_KEY, {
      cachedAt: Date.now(),
      vessels: index.vessels,
      sourceFetchedAt: index.fetchedAt,
    } satisfies CachedSanctions);
  } catch {
    // IndexedDB write failure is non-critical — the in-memory index still serves.
  }
}

/**
 * Fetch the OFAC SDN sanctioned-vessel list as a normalized {@link SanctionsIndex}.
 *
 * Uses an IndexedDB cache (24 h TTL) — the SDN list refreshes only a few times a
 * week, so a single fetch is reused across sessions until the TTL lapses or the
 * key version bumps. The returned index carries the MMSI/IMO membership sets +
 * detail maps used to flag and describe a live ship in constant time.
 *
 * @param signal - Optional AbortSignal for cancellation (layer toggled off mid-flight)
 * @returns A normalized {@link SanctionsIndex}
 * @throws If the request fails or times out, the body is not JSON, or the dataset is empty
 */
export async function fetchSanctions(signal?: AbortSignal): Promise<SanctionsIndex> {
  const cached = await getCached();
  if (cached) return cached;

  // Bound the network round-trip with an internal timeout so a slow or
  // unreachable proxy surfaces as an error instead of an eternal spinner. The
  // timeout aborts a SEPARATE controller (linked to the caller's optional
  // signal), so a timeout can be reported distinctly from a caller-initiated
  // cancel — the layer toggling off mid-flight, which the caller swallows.
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onParentAbort, { once: true });
  }
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, SANCTIONS_FETCH_TIMEOUT_MS);

  let json: unknown;
  try {
    const response = await fetch(SANCTIONS_URL, { signal: controller.signal });

    if (!response.ok) {
      throw new Error(`Sanctions fetch error: ${response.status} ${response.statusText}`);
    }

    try {
      json = await response.json();
    } catch (parseErr) {
      throw new Error(
        `Sanctions response is not valid JSON: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
      );
    }
  } catch (err) {
    if (timedOut) {
      throw new Error(
        `Sanctions request timed out after ${SANCTIONS_FETCH_TIMEOUT_MS / 1000}s — the OFAC list is unavailable`,
      );
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }

  const index = normalizeSanctionsResponse(json);

  if (index.vessels.length === 0) {
    throw new Error('Sanctions dataset is empty — the server cache may still be warming up');
  }

  if (import.meta.env.DEV) {
    console.info(
      `[sanctions] loaded ${index.vessels.length} sanctioned vessels ` +
        `(${index.mmsiSet.size} MMSI, ${index.imoSet.size} IMO)`,
    );
  }

  await setCached(index);

  return index;
}
