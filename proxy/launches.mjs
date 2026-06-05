// proxy/launches.mjs
//
// Server-side fetch + normalize + cache for the "Space Launches" layer, backed
// by The Space Devs' Launch Library 2 (LL2) public API.
//
//   upcoming: https://ll.thespacedevs.com/2.2.0/launch/upcoming/?limit=50&mode=detailed
//   previous: https://ll.thespacedevs.com/2.2.0/launch/previous/?limit=20&mode=detailed
//
// ⚠  RATE LIMIT — LL2's free tier (no API key) is throttled to ~15 requests per
//    HOUR. So this MUST be server-cached: a single registry collector polls every
//    15 minutes (2 upstream calls/cycle = ~8 req/hr, comfortably under the cap)
//    and EVERY user shares the one cached snapshot. The `/api/launches` HTTP route
//    is a PURE in-memory cache read — it never triggers its own upstream fetch.
//
// Fail-safe: doFetch() NEVER throws. On any network error, non-2xx, 429
// rate-limit, or parse/shape error it LOGS and keeps the last good cache, so the
// route always serves the freshest successful snapshot. Until the first fetch
// succeeds the cache is `{ launches: [], fetchedAt: null }`. A 429 additionally
// arms a backoff window (honoring Retry-After) during which the upstream is not
// touched at all — defensive even if an admin lowers the poll interval.
//
// Politeness mirrors the VesselFinder source module (vesselfinderSource.mjs):
//   • one shared module-level cache (route + collector read the same snapshot),
//   • an in-flight promise guard coalescing concurrent refreshers,
//   • an identifying User-Agent header,
//   • fail-safe, never-throwing semantics.

import https from 'node:https';

import { registerCollector } from './db/registry.mjs';

/** Registry name for the Space Launches collector (admin pause/resume/interval). */
export const LAUNCHES_COLLECTOR_NAME = 'launches';

/** LL2 upcoming launches — detailed mode (rich pad/provider/mission/orbit). */
export const LL2_UPCOMING_URL =
  'https://ll.thespacedevs.com/2.2.0/launch/upcoming/?limit=50&mode=detailed';

/** LL2 previous (recently completed) launches — detailed mode. */
export const LL2_PREVIOUS_URL =
  'https://ll.thespacedevs.com/2.2.0/launch/previous/?limit=20&mode=detailed';

/**
 * Cache TTL / poll cadence — 15 minutes. With two upstream calls per cycle
 * (upcoming + previous) that is ~8 requests/hour, well under LL2's free-tier
 * ~15 req/hr ceiling. Exported so the collector and tests agree on one value.
 */
export const LAUNCHES_CACHE_TTL_MS = 15 * 60 * 1000;

/** Upstream request timeout — mirrors the proxy's other upstream fetch helpers. */
const LAUNCHES_TIMEOUT_MS = 30_000;

/**
 * Default 429 backoff when the response carries no parseable `Retry-After`.
 * LL2's quota is per-hour, so a 1-hour cool-off is the safe, polite default.
 */
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 60 * 60 * 1000;

/** Identifying, honest User-Agent (LL2 asks clients to identify themselves). */
const LAUNCHES_USER_AGENT = 'omniscope-proxy/1.0 (space-launches layer)';

/**
 * @typedef {object} Launch
 * @property {string} id - LL2 launch UUID (stable key).
 * @property {string|null} name - Full launch name, e.g. "Falcon 9 Block 5 | Starlink…".
 * @property {string|null} netIso - Launch time (`net`) as an ISO 8601 string, or null if TBD.
 * @property {{name: string|null, abbrev: string|null}} status - Launch status (e.g. "Go for Launch" / "Go").
 * @property {number} padLat - Launch pad latitude (degrees, finite).
 * @property {number} padLon - Launch pad longitude (degrees, finite).
 * @property {string|null} padName - Launch pad name, e.g. "Space Launch Complex 40".
 * @property {string|null} provider - Launch service provider name, e.g. "SpaceX".
 * @property {string|null} missionName - Mission name, or null when no mission is attached.
 * @property {string|null} missionType - Mission type, e.g. "Communications".
 * @property {string|null} orbit - Target orbit name, e.g. "Low Earth Orbit".
 * @property {string|null} image - Launch image URL (CC BY-NC), or null.
 */

/**
 * @typedef {object} LaunchesResult
 * @property {Launch[]} launches - Normalized launches (deduped by id, pad-coordinate present).
 * @property {number|null} fetchedAt - Epoch ms of the last successful fetch, or null if none yet.
 */

// ---------------------------------------------------------------------------
// Pure helpers + normalizer (no network, no module state — unit-tested directly)
// ---------------------------------------------------------------------------

/**
 * Coerce a value that may be a number OR a numeric string (LL2 serves pad
 * latitude/longitude as STRINGS) into a finite number, else null.
 *
 * @param {unknown} v
 * @returns {number|null}
 */
function toFiniteNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Trim a string to a non-empty value, else null.
 *
 * @param {unknown} v
 * @returns {string|null}
 */
function textOrNull(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length === 0 ? null : t;
}

/**
 * Parse a date-ish value into a canonical ISO 8601 string, else null.
 *
 * @param {unknown} v
 * @returns {string|null}
 */
function toIso(v) {
  if (typeof v !== 'string' || v.trim() === '') return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Extract an image URL from LL2's `image` field, which is a plain URL string in
 * the 2.2.0 API but an object (`{ image_url | url }`) in newer (2.3.0+) versions.
 *
 * @param {unknown} image
 * @returns {string|null}
 */
function extractImageUrl(image) {
  if (typeof image === 'string') return textOrNull(image);
  if (image && typeof image === 'object') {
    return textOrNull(image.image_url) ?? textOrNull(image.url) ?? null;
  }
  return null;
}

/**
 * Normalize a single raw LL2 launch object into the compact {@link Launch}
 * shape the globe layer consumes. Returns null (so the caller drops it) when the
 * launch lacks a usable id or a valid pad coordinate — a launch with no pad
 * lat/lon cannot be placed on the globe.
 *
 * Pure and defensive: tolerates missing/null nested objects (mission, orbit,
 * status, provider) and LL2's string-typed pad coordinates.
 *
 * @param {any} raw - One element of an LL2 `results[]` array.
 * @returns {Launch|null}
 */
export function normalizeLaunch(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const id = textOrNull(raw.id);
  if (!id) return null;

  const padLat = toFiniteNumber(raw.pad?.latitude);
  const padLon = toFiniteNumber(raw.pad?.longitude);
  // No pad coordinate → cannot place on the globe → drop.
  if (padLat === null || padLon === null) return null;
  if (padLat < -90 || padLat > 90 || padLon < -180 || padLon > 180) return null;

  return {
    id,
    name: textOrNull(raw.name),
    netIso: toIso(raw.net),
    status: {
      name: textOrNull(raw.status?.name),
      abbrev: textOrNull(raw.status?.abbrev),
    },
    padLat,
    padLon,
    padName: textOrNull(raw.pad?.name),
    provider: textOrNull(raw.launch_service_provider?.name),
    missionName: textOrNull(raw.mission?.name),
    missionType: textOrNull(raw.mission?.type),
    orbit: textOrNull(raw.mission?.orbit?.name),
    image: extractImageUrl(raw.image),
  };
}

/**
 * Normalize and merge one or more LL2 payloads (the upcoming and previous
 * responses) into a single deduped launch list. Each payload may be a full LL2
 * response object (`{ results: [...] }`), a bare `results` array, or null/absent
 * (skipped). Drops launches without a pad coordinate and dedupes by id (the same
 * launch can momentarily appear in both feeds around its net time).
 *
 * Pure — exercised directly by the unit test with real-shaped fixtures.
 *
 * @param {...(any)} payloads - LL2 response objects, arrays, or null.
 * @returns {Launch[]}
 */
export function normalizeLaunches(...payloads) {
  /** @type {Launch[]} */
  const out = [];
  const seen = new Set();

  for (const payload of payloads) {
    const results = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.results)
        ? payload.results
        : [];
    for (const raw of results) {
      const norm = normalizeLaunch(raw);
      if (!norm) continue;
      if (seen.has(norm.id)) continue;
      seen.add(norm.id);
      out.push(norm);
    }
  }

  return out;
}

/**
 * Parse an HTTP `Retry-After` header (delta-seconds OR an HTTP date) into a
 * backoff in milliseconds, capped at 1 hour. Returns null when unparseable.
 *
 * @param {string|undefined} value
 * @returns {number|null}
 */
export function parseRetryAfter(value) {
  if (value == null || value === '') return null;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(secs, 3600) * 1000;
  }
  const dateMs = Date.parse(value);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    return delta > 0 ? Math.min(delta, DEFAULT_RATE_LIMIT_BACKOFF_MS) : 0;
  }
  return null;
}

/**
 * @typedef {object} HttpJsonResponse
 * @property {number} statusCode - HTTP status code.
 * @property {object} headers - Response headers (lowercased keys, Node style).
 * @property {any} json - Parsed JSON body (only for 2xx; null otherwise).
 */

/**
 * Pure decision function: given the current cached result and the two upstream
 * responses (each {@link HttpJsonResponse}, or null on transport failure),
 * decide the next cached result and any rate-limit backoff. NEVER throws.
 *
 * Behaviour (fail-safe — preserves the last good cache):
 *   • 429 on either feed  → keep `current`, return backoffMs (Retry-After/default).
 *   • upcoming missing/non-2xx/bad-shape → keep `current` (serve stale), no backoff.
 *   • upcoming OK → normalize upcoming + (best-effort) previous into a fresh result.
 *
 * @param {LaunchesResult} current - The current cached result (served on failure).
 * @param {HttpJsonResponse|null} upcoming - The `/upcoming/` response (required feed).
 * @param {HttpJsonResponse|null} previous - The `/previous/` response (best-effort feed).
 * @param {number} [nowMs] - Timestamp stamped onto a successful result's `fetchedAt`.
 * @returns {{result: LaunchesResult, backoffMs: number, reason: string}}
 */
export function reduceLaunchesFetch(current, upcoming, previous, nowMs = Date.now()) {
  // A 429 from either feed → respect it: serve stale + signal a backoff window.
  const rateLimited = [upcoming, previous].find((r) => r && r.statusCode === 429);
  if (rateLimited) {
    const backoffMs = parseRetryAfter(rateLimited.headers?.['retry-after']) ?? DEFAULT_RATE_LIMIT_BACKOFF_MS;
    return { result: current, backoffMs, reason: 'rate-limited' };
  }

  // Upcoming is the required feed.
  if (!upcoming || upcoming.statusCode < 200 || upcoming.statusCode >= 300) {
    return { result: current, backoffMs: 0, reason: `upcoming-http-${upcoming?.statusCode ?? 'none'}` };
  }
  // Distinguish a genuine empty feed (`results: []`) from a shape regression
  // (no results array): the latter must NOT silently zero out a good cache.
  if (!upcoming.json || !Array.isArray(upcoming.json.results)) {
    return { result: current, backoffMs: 0, reason: 'upcoming-bad-shape' };
  }

  // Previous is best-effort — proceed with upcoming only if it failed.
  const prevJson = previous && previous.statusCode >= 200 && previous.statusCode < 300
    ? previous.json
    : null;

  const launches = normalizeLaunches(upcoming.json, prevJson);
  return { result: { launches, fetchedAt: nowMs }, backoffMs: 0, reason: 'ok' };
}

// ---------------------------------------------------------------------------
// Module state + HTTP (the impure layer; transport is injectable for tests)
// ---------------------------------------------------------------------------

/** Last GOOD result. Only successful fetches overwrite it; failures keep it. */
let launchesCache = { launches: [], fetchedAt: null };
/** Epoch ms the cache was last successfully refreshed (0 until first success). */
let launchesCacheTime = 0;
/** In-flight refresh promise — coalesces concurrent callers (route + collector). */
let launchesFetchPromise = null;
/** Epoch ms until which the upstream is in 429 backoff (0 = none). */
let rateLimitedUntil = 0;

/**
 * HTTPS GET returning `{ statusCode, headers, json }`. IPv4-forced and
 * timeout-guarded, mirroring the proxy's other upstream fetch helpers. JSON is
 * parsed only for 2xx responses; a 2xx body that fails to parse rejects.
 *
 * @param {string} url
 * @returns {Promise<HttpJsonResponse>}
 */
function httpsGetJson(url) {
  return new Promise((resolve, reject) => {
    const headers = { 'User-Agent': LAUNCHES_USER_AGENT, Accept: 'application/json' };
    const req = https.get(url, { headers, timeout: LAUNCHES_TIMEOUT_MS, family: 4 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const statusCode = res.statusCode ?? 0;
        let json = null;
        if (statusCode >= 200 && statusCode < 300) {
          try {
            json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch (err) {
            reject(new Error(`LL2 JSON parse failed (${url}): ${err.message}`));
            return;
          }
        }
        resolve({ statusCode, headers: res.headers, json });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error(`LL2 GET timeout after ${LAUNCHES_TIMEOUT_MS}ms: ${url}`)));
  });
}

/** Active fetcher (swappable in tests via {@link __setLaunchesFetcherForTest}). */
let fetcher = httpsGetJson;

/**
 * Fetch both feeds, reduce against the current cache, and update module state.
 * NEVER throws — on any failure it logs and returns the last good cache.
 *
 * @returns {Promise<LaunchesResult>}
 */
async function doFetch() {
  const now = Date.now();

  // Honor an active 429 backoff: do not touch the upstream, serve stale.
  if (now < rateLimitedUntil) {
    console.warn(
      `[launches] 429 backoff active (${Math.round((rateLimitedUntil - now) / 1000)}s left) — ` +
        `serving cached (${launchesCache.launches.length} launches)`,
    );
    return launchesCache;
  }

  let upcoming = null;
  let previous = null;
  try {
    [upcoming, previous] = await Promise.all([
      fetcher(LL2_UPCOMING_URL),
      fetcher(LL2_PREVIOUS_URL),
    ]);
  } catch (err) {
    console.warn(
      `[launches] upstream fetch error — serving last good cache ` +
        `(${launchesCache.launches.length} launches): ${err.message}`,
    );
    return launchesCache;
  }

  const { result, backoffMs, reason } = reduceLaunchesFetch(launchesCache, upcoming, previous, Date.now());

  if (backoffMs > 0) {
    rateLimitedUntil = Date.now() + backoffMs;
    console.warn(
      `[launches] HTTP 429 — backing off ${Math.round(backoffMs / 1000)}s, ` +
        `serving cached (${launchesCache.launches.length} launches)`,
    );
    return launchesCache;
  }

  if (reason !== 'ok') {
    console.warn(`[launches] ${reason} — serving last good cache (${launchesCache.launches.length} launches)`);
    return launchesCache;
  }

  launchesCache = result;
  launchesCacheTime = result.fetchedAt;
  rateLimitedUntil = 0; // clear any prior backoff on success
  console.info(
    `[launches] cached ${result.launches.length} launches at ${new Date(result.fetchedAt).toISOString()}`,
  );
  return launchesCache;
}

/**
 * Start (or join) the shared in-flight refresh. The promise is cleared when it
 * settles so the next refresh after the cache expires fetches fresh.
 *
 * @returns {Promise<LaunchesResult>}
 */
function fetchOnce() {
  if (launchesFetchPromise) return launchesFetchPromise;
  launchesFetchPromise = doFetch().finally(() => {
    launchesFetchPromise = null;
  });
  return launchesFetchPromise;
}

/**
 * Pure, synchronous, non-blocking cache read for the `GET /api/launches` route.
 * Returns the last good snapshot, or `{ launches: [], fetchedAt: null }` before
 * the first successful fetch. NEVER triggers an upstream fetch (the collector
 * owns refresh) — this is what keeps the route safely under the LL2 rate limit.
 *
 * @returns {LaunchesResult}
 */
export function getLaunchesData() {
  return launchesCache;
}

/**
 * Force a refresh and prime the shared cache. Used by the collector each cycle.
 * Coalesces onto any in-flight fetch. Never throws (returns the last good cache
 * on failure). Honors the 429 backoff window internally.
 *
 * @returns {Promise<LaunchesResult>}
 */
export async function refreshLaunchesData() {
  return fetchOnce();
}

/**
 * Whether the cache is older than {@link LAUNCHES_CACHE_TTL_MS}. Exposed for the
 * collector/diagnostics; the route does not gate on it (it is a pure read).
 *
 * @returns {boolean}
 */
export function isLaunchesCacheStale() {
  return launchesCache.fetchedAt === null || Date.now() - launchesCacheTime >= LAUNCHES_CACHE_TTL_MS;
}

// ---------------------------------------------------------------------------
// Collector
// ---------------------------------------------------------------------------

/**
 * Create and register the Space Launches collector.
 *
 * Registration hands the poll lifecycle (interval, overlap guard, stats, admin
 * pause/resume) to the collector registry — identical to the GDELT/VesselFinder
 * collectors. No DB/pool required: it refreshes the shared in-memory cache the
 * `/api/launches` route serves. The 15-minute interval = LAUNCHES_CACHE_TTL_MS
 * keeps the cache warm at ~8 upstream requests/hour, under LL2's ~15/hr cap.
 *
 * @returns {{stop: () => void}} No-op stop handle (the registry owns the timer).
 */
export function createLaunchesCollector() {
  async function poll() {
    // refreshLaunchesData never throws — it returns the last good cache on error.
    const data = await refreshLaunchesData();
    return { newSnapshots: Array.isArray(data?.launches) ? data.launches.length : 0 };
  }

  registerCollector({
    name: LAUNCHES_COLLECTOR_NAME,
    intervalMs: LAUNCHES_CACHE_TTL_MS,
    enabled: true,
    poll,
  });

  return { stop() { /* registry owns the interval; nothing extra to tear down */ } };
}

// ---------------------------------------------------------------------------
// Test-only seams (no production caller)
// ---------------------------------------------------------------------------

/**
 * Swap the upstream fetcher so tests can drive doFetch() with synthetic
 * responses (real-shaped fixtures) without touching the network. Pass null to
 * restore the real HTTPS fetcher.
 *
 * @param {((url: string) => Promise<HttpJsonResponse>)|null} fn
 */
export function __setLaunchesFetcherForTest(fn) {
  fetcher = fn ?? httpsGetJson;
}

/** Reset all module cache state so tests start from a clean slate. */
export function __resetLaunchesCacheForTest() {
  launchesCache = { launches: [], fetchedAt: null };
  launchesCacheTime = 0;
  launchesFetchPromise = null;
  rateLimitedUntil = 0;
}
