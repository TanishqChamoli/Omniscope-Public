import { get, set } from 'idb-keyval';
import {
  type GpsJamHex,
  parseGpsJamCsv,
  csvRowToHex,
  MIN_BAD_PCT_THRESHOLD,
  liveJammingResponseSchema,
  liveRowToHex,
} from './types';

const PROXY_BASE = '/api/gpsjam/';
const H3_RESOLUTION = 4;
const CACHE_KEY = 'omniscope-gpsjam-hexes';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

/** How many days back to try when the most recent data isn't published yet. */
const MAX_LOOKBACK_DAYS = 4;

interface CachedData {
  hexes: GpsJamHex[];
  fetchedAt: number;
  date: string;
}

/**
 * Format a Date as YYYY-MM-DD (UTC) — the format GPSJam uses in its filenames.
 */
function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Get the date `daysAgo` days before today, in YYYY-MM-DD format (UTC).
 */
function dateDaysAgo(daysAgo: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return formatDate(d);
}

/**
 * Build the proxied GPSJam CSV URL for a given date.
 *
 * Example: `buildGpsJamUrl('2026-05-28')` → `/api/gpsjam/2026-05-28-h3_4.csv`,
 * which the proxy forwards to `https://gpsjam.org/data/2026-05-28-h3_4.csv`.
 *
 * @param date - Date string in YYYY-MM-DD format
 * @returns Same-origin proxied URL for the gzipped CSV tile
 */
export function buildGpsJamUrl(date: string): string {
  return `${PROXY_BASE}${date}-h3_${H3_RESOLUTION}.csv`;
}

/**
 * Check if cached data is still valid (within the 6-hour TTL).
 */
function isCacheValid(cached: CachedData | undefined): cached is CachedData {
  if (!cached) return false;
  return Date.now() - cached.fetchedAt <= CACHE_TTL_MS;
}

/**
 * Fetch GPS jamming hexagons from GPSJam via our same-origin CORS proxy.
 *
 * GPSJam publishes daily H3 tiles with a lag — today's (and sometimes
 * yesterday's) file 404s until processing completes. We therefore start at
 * yesterday and walk backwards up to {@link MAX_LOOKBACK_DAYS} days, returning
 * the first date that has data so the layer always shows the most recent
 * available day.
 *
 * Returns only hexes at or above {@link MIN_BAD_PCT_THRESHOLD} for rendering
 * performance.
 *
 * @param signal - Optional AbortSignal for cancellation
 * @returns Hexes (badPct >= threshold) and the date they came from
 * @throws If no recent date returns data, or on a persistent network error
 */
export async function fetchGpsJamHexes(
  signal?: AbortSignal,
): Promise<{ hexes: GpsJamHex[]; date: string }> {
  const cached = await get<CachedData>(CACHE_KEY);
  if (isCacheValid(cached)) {
    return { hexes: cached.hexes, date: cached.date };
  }

  const triedDates: string[] = [];
  let lastErr: Error | null = null;

  for (let daysAgo = 1; daysAgo <= MAX_LOOKBACK_DAYS; daysAgo++) {
    if (signal?.aborted) throw new Error('aborted');

    const date = dateDaysAgo(daysAgo);
    const url = buildGpsJamUrl(date);
    triedDates.push(date);

    if (import.meta.env.DEV) {
      console.debug(`[gpsjam] fetching ${url}`);
    }

    let response: Response;
    try {
      response = await fetch(url, { signal });
    } catch (err) {
      if (signal?.aborted) throw err;
      // Transient network error — record it and try the next older date.
      lastErr = err instanceof Error ? err : new Error(String(err));
      continue;
    }

    // Data for this day isn't published yet — fall back to the previous day.
    if (response.status === 404) continue;

    if (!response.ok) {
      lastErr = new Error(`GPSJam API error: ${response.status} ${response.statusText}`);
      continue;
    }

    const csvText = await response.text();
    const rows = parseGpsJamCsv(csvText);

    const hexes = rows
      .map(csvRowToHex)
      .filter(
        (h): h is GpsJamHex => h !== null && h.badPct >= MIN_BAD_PCT_THRESHOLD,
      );

    if (import.meta.env.DEV) {
      console.debug(
        `[gpsjam] ${date}: ${rows.length} rows → ${hexes.length} hexes ≥ ${MIN_BAD_PCT_THRESHOLD}%`,
      );
    }

    const cacheEntry: CachedData = { hexes, fetchedAt: Date.now(), date };
    await set(CACHE_KEY, cacheEntry);

    return { hexes, date };
  }

  throw new Error(
    lastErr
      ? `GPSJam fetch failed (tried ${triedDates.join(', ')}): ${lastErr.message}`
      : `GPSJam: no data for the last ${MAX_LOOKBACK_DAYS} days (tried ${triedDates.join(', ')})`,
  );
}

/** Default rolling-window length requested from the live endpoint (minutes). */
const LIVE_WINDOW_MINUTES = 15;

/**
 * Fetch live GPS-jamming hexes from our proxy's `/api/gpsjam/live` endpoint.
 *
 * Unlike {@link fetchGpsJamHexes} (the external GPSJam.org daily feed) there is
 * no IndexedDB cache — this data is live and polled on a short interval. The
 * proxy computes it from aircraft NIC/NACp aggregated by H3 hex over a rolling
 * window and pre-filters to jammed hexes only, so every returned row is mapped
 * straight to the shared {@link GpsJamHex} and rendered through the same path
 * as external hexes.
 *
 * @param minutes - Maximum data age to accept (proxy clamps to [1,60])
 * @param signal - Optional AbortSignal for cancellation
 * @returns Hexes and the collector's last-success timestamp (ISO 8601, or null)
 * @throws On network error, non-OK response, or an unexpected response shape
 */
export async function fetchLiveJammingHexes(
  minutes: number = LIVE_WINDOW_MINUTES,
  signal?: AbortSignal,
): Promise<{ hexes: GpsJamHex[]; updatedAt: string | null }> {
  const url = `/api/gpsjam/live?minutes=${encodeURIComponent(String(minutes))}`;

  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`live GPS-jamming API error: ${response.status} ${response.statusText}`);
  }

  const json = await response.json();
  const parsed = liveJammingResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error('live GPS-jamming API returned an unexpected shape');
  }

  const hexes = parsed.data.hexes
    .map(liveRowToHex)
    .filter((h): h is GpsJamHex => h !== null);

  if (import.meta.env.DEV) {
    console.debug(`[gpsjam-live] ${parsed.data.hexes.length} rows → ${hexes.length} hexes`);
  }

  return { hexes, updatedAt: parsed.data.updatedAt ?? null };
}
