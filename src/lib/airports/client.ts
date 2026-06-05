import { get, set } from 'idb-keyval';
import type { Airport } from './types';
import { parseAirportsCsv } from './types';

/**
 * OurAirports global airfield dataset (~80k rows — large/medium/small airports,
 * heliports, seaplane bases & balloonports), served browser-direct from the
 * maintainer's GitHub Pages mirror. A single static, public-domain CSV — no
 * auth, CORS-enabled (`access-control-allow-origin: *`). Republished
 * continuously, but a given field rarely moves, so a long-lived client cache is
 * appropriate. This layer is intentionally backend-free (no omniscope proxy).
 */
const AIRPORTS_URL = 'https://davidmegginson.github.io/ourairports-data/airports.csv';

/**
 * Public CORS proxy, used ONLY as a fallback when the browser-direct fetch
 * throws (a network error, or a CORS regression on the upstream host). The
 * OurAirports host normally sends `access-control-allow-origin: *`, so this path
 * is purely defensive and rarely taken. We deliberately do not route through the
 * omniscope backend proxy — this layer fetches the CSV directly.
 */
const CORS_PROXY = 'https://corsproxy.io/?url=';

const CACHE_KEY = 'omniscope:airports:v1';
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

interface CachedAirports {
  fetchedAt: number;
  airports: Airport[];
}

async function getCached(): Promise<Airport[] | null> {
  try {
    const cached = await get<CachedAirports>(CACHE_KEY);
    if (!cached) return null;
    if (Date.now() - cached.fetchedAt > CACHE_TTL_MS) return null;
    return cached.airports;
  } catch {
    return null;
  }
}

async function setCached(airports: Airport[]): Promise<void> {
  try {
    await set(CACHE_KEY, { fetchedAt: Date.now(), airports });
  } catch {
    // IndexedDB write failure is non-critical — we just re-fetch next session.
  }
}

/**
 * Fetch the raw CSV body, browser-direct first and via a public CORS proxy as a
 * fallback. The proxy attempt is skipped when the request was aborted.
 *
 * @throws If both the direct and proxied fetches fail
 */
async function fetchCsvText(signal?: AbortSignal): Promise<string> {
  try {
    const direct = await fetch(AIRPORTS_URL, { signal });
    if (direct.ok) return await direct.text();
    throw new Error(`${direct.status} ${direct.statusText}`);
  } catch (directErr) {
    if (signal?.aborted) throw directErr;
    const proxied = await fetch(`${CORS_PROXY}${encodeURIComponent(AIRPORTS_URL)}`, { signal });
    if (!proxied.ok) {
      const reason = directErr instanceof Error ? directErr.message : String(directErr);
      throw new Error(
        `Airports fetch failed (direct: ${reason}; proxy: ${proxied.status} ${proxied.statusText})`,
      );
    }
    return await proxied.text();
  }
}

/**
 * Fetch + normalize the OurAirports dataset into typed {@link Airport}s.
 *
 * Backed by an IndexedDB cache (30-day TTL) so the ~12 MB / ~80k-row CSV is
 * downloaded + parsed once and reused across sessions until the TTL lapses or
 * the `v1` key is bumped. The fetch tries the upstream host directly and falls
 * back to a public CORS proxy if that throws.
 *
 * Degrades gracefully: a 0-row parse (CSV shape changed, or a proxy returned an
 * HTML error page) yields an empty array that is NOT cached, so a later enable
 * re-attempts rather than pinning an empty set for 30 days. The layer renders
 * nothing for an empty result without crashing.
 *
 * @param signal - Optional AbortSignal for cancellation
 * @returns Array of normalized, coordinate-valid airfields (possibly empty)
 * @throws If both the direct and proxied fetches fail
 */
export async function fetchAirports(signal?: AbortSignal): Promise<Airport[]> {
  const cached = await getCached();
  if (cached) return cached;

  const csvText = await fetchCsvText(signal);
  const airports = parseAirportsCsv(csvText);

  if (airports.length === 0) {
    if (import.meta.env.DEV) {
      console.info('[airports] dataset produced 0 rows — not caching');
    }
    return [];
  }

  if (import.meta.env.DEV) {
    console.info(`[airports] loaded ${airports.length} airfields`);
  }

  await setCached(airports);

  return airports;
}
