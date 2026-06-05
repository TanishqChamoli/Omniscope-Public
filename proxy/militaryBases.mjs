// proxy/militaryBases.mjs
//
// Server-side fetch + parse + cache for the "Military Bases" layer, backed by
// OpenStreetMap via the Overpass API:
//
//   POST https://overpass-api.de/api/interpreter   (no CORS → proxy)
//   fallback mirrors: https://overpass.kumi.systems/api/interpreter
//                     https://overpass.openstreetmap.fr/api/interpreter
//
// Overpass needs a server-side request (no CORS) and a meaningful User-Agent,
// and it rate-limits / times out aggressively, so this is a deliberate polite
// client: one bounded query, a 7-day cache (military sites are static for render
// purposes), serve-stale on 429/timeout/5xx, and a fallback mirror before giving
// up. The query is intentionally scoped to military tags only:
//
//   [out:json][timeout:120];
//   ( nwr[military=base]; nwr[military=airfield]; nwr[military=naval_base];
//     nwr[military=barracks]; nwr[landuse=military]; );
//   out center tags;
//
// `out center tags` gives ways/relations a single `center` lat/lon (centroid) so
// we don't have to render full polygons; nodes carry lat/lon directly. Each
// element is normalized to { id, name?, kind, lat, lon }; the `kind` is the
// `military=*` value, or "military" for `landuse=military`.
//
// DURABILITY + NEVER-EMPTY (the reason this module is more than a memory cache):
// Overpass is routinely rate-limited / unreachable from server/datacenter IPs, so
// a successful fetch can be rare or never happen in a given process. Two layers
// make the layer reliably non-empty regardless:
//   1. DURABLE Postgres cache (military_bases_cache): a successful fetch is
//      persisted as one JSONB snapshot and re-hydrated into this in-memory cache
//      on startup, so a SINGLE lucky success populates the layer permanently and
//      survives restarts (served on every request, refreshed only on the 7-day
//      TTL). Wired via setMilitaryBasesPool() + hydrateMilitaryBasesFromDb().
//   2. STATIC FALLBACK (militaryBasesFallback.mjs): a curated GeoJSON of ~80 major
//      installations, served by getMilitaryBasesData() whenever no live/durable
//      result exists yet — so the layer is NEVER silently empty. `fetchedAt` is
//      null while the fallback is in effect, which both keeps the cold-retry
//      cadence active (we keep trying Overpass) and lets the frontend avoid
//      caching the fallback in place of real data.
//
// Precedence on read: live (this process) / durable (DB) snapshot  >  static
// fallback. The durable cache only ever holds REAL upstream data — never the
// fallback or the empty/cold state.
//
// Fail-safe / polite-client semantics mirror sanctions.mjs + ports.mjs.
//
// License: ODbL — © OpenStreetMap contributors. Fallback coordinates are public
// record (approximate site centroids for global-scale rendering only).

import { fetchTextPost, parseRetryAfter } from './httpFetch.mjs';
import { MILITARY_BASES_FALLBACK_GEOJSON } from './militaryBasesFallback.mjs';
import { readMilitaryBasesCache, writeMilitaryBasesCache } from './db/queries.mjs';

/** Overpass interpreter endpoints, tried in order (primary then fallback mirrors). */
export const OVERPASS_ENDPOINTS = [
  process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.openstreetmap.fr/api/interpreter',
];

/**
 * Bounded Overpass QL: military-tagged nodes/ways/relations worldwide, returning
 * centroids for areas. `nwr` = node + way + relation.
 */
export const OVERPASS_QUERY = `[out:json][timeout:120];
(
  nwr[military=base];
  nwr[military=airfield];
  nwr[military=naval_base];
  nwr[military=barracks];
  nwr[landuse=military];
);
out center tags;`;

/** Refresh cadence / staleness horizon — 7 days (military sites are static for us). */
export const MILITARY_BASES_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Minimum gap between fetch ATTEMPTS after a failure (Overpass is touchy). */
const MILITARY_BASES_ERROR_RETRY_MS = 60 * 60 * 1000;

/**
 * Shorter retry gap while the cache is still COLD (no successful fetch yet).
 * Datacenter IPs are often throttled on the first attempts, so before we have
 * ANY data we re-attempt every few minutes (rather than the hourly warm-cache
 * cadence) to populate the layer as soon as Overpass lets a request through.
 * An explicit 429 `Retry-After` backoff still takes precedence over this.
 */
export const MILITARY_BASES_COLD_RETRY_MS = 3 * 60 * 1000;

/** Upstream timeout — Overpass's own [timeout:120] plus compute/transfer headroom. */
const MILITARY_BASES_TIMEOUT_MS = 180_000;

/** Default 429 backoff when no parseable Retry-After is present. */
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 60 * 60 * 1000;

/** Meaningful User-Agent — Overpass rejects requests without one. */
const MILITARY_BASES_USER_AGENT =
  'omniscope-proxy/1.0 (military-bases layer; OSM Overpass; non-commercial globe)';

/**
 * @typedef {object} MilitaryBase
 * @property {string} id - Globally-unique id, "<type>/<osmId>" (e.g. "way/12345").
 * @property {string|null} name - tags.name (or name:en), or null.
 * @property {string} kind - military=* value, or "military" for landuse=military.
 * @property {number} lat - Latitude in degrees (finite, [-90, 90]).
 * @property {number} lon - Longitude in degrees (finite, [-180, 180]).
 */

/**
 * @typedef {object} MilitaryBasesResult
 * @property {MilitaryBase[]} bases - Normalized bases (coordinate-valid, military-tagged).
 * @property {number|null} fetchedAt - Epoch ms of the last successful fetch, or null.
 */

// ---------------------------------------------------------------------------
// Pure normalization (no network / no module state — unit-tested)
// ---------------------------------------------------------------------------

/** Convert a value that may be a number or numeric string into a finite number, else null. */
function toFiniteNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Derive the base "kind" from an element's tags: the `military=*` value when
 * present (base/airfield/naval_base/barracks/…), else "military" for
 * `landuse=military`, else null (not a recognized military feature → dropped).
 *
 * @param {Record<string, unknown>|undefined} tags
 * @returns {string|null}
 */
export function deriveKind(tags) {
  if (!tags || typeof tags !== 'object') return null;
  const mil = tags.military;
  if (typeof mil === 'string' && mil.trim() !== '') return mil.trim();
  if (tags.landuse === 'military') return 'military';
  return null;
}

/**
 * Normalize a single Overpass element into a {@link MilitaryBase}, or null when
 * it has no usable coordinate or no military tag. Nodes carry `lat`/`lon`
 * directly; ways/relations carry a `center: { lat, lon }` centroid (from
 * `out center`). Pure.
 *
 * @param {any} el - One element of an Overpass `elements[]` array.
 * @returns {MilitaryBase|null}
 */
export function normalizeOverpassElement(el) {
  if (!el || typeof el !== 'object') return null;

  const tags = el.tags && typeof el.tags === 'object' ? el.tags : {};
  const kind = deriveKind(tags);
  if (!kind) return null;

  // Node: lat/lon directly. Way/relation: center centroid from `out center`.
  const lat = toFiniteNumber(el.lat ?? el.center?.lat);
  const lon = toFiniteNumber(el.lon ?? el.center?.lon);
  if (lat === null || lon === null) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;

  const type = typeof el.type === 'string' && el.type ? el.type : 'node';
  const id = el.id != null ? `${type}/${el.id}` : `${type}/unknown`;
  const name = (typeof tags.name === 'string' && tags.name.trim() !== '' && tags.name) ||
    (typeof tags['name:en'] === 'string' && tags['name:en'].trim() !== '' && tags['name:en']) ||
    null;

  return { id, name: name || null, kind, lat, lon };
}

/**
 * Normalize a full Overpass JSON response into the base list. Accepts the
 * response object (`{ elements: [...] }`) or a bare elements array; drops
 * elements without coordinates or a military tag, and de-duplicates by id. Pure
 * — exercised directly by the tests (incl. the way-centroid path).
 *
 * @param {any} json - Overpass response object or elements array.
 * @returns {{bases: MilitaryBase[]}}
 */
export function normalizeOverpassResponse(json) {
  const elements = Array.isArray(json)
    ? json
    : Array.isArray(json?.elements)
      ? json.elements
      : [];
  /** @type {MilitaryBase[]} */
  const bases = [];
  const seen = new Set();
  for (const el of elements) {
    const base = normalizeOverpassElement(el);
    if (!base) continue;
    if (seen.has(base.id)) continue;
    seen.add(base.id);
    bases.push(base);
  }
  return { bases };
}

/**
 * Normalize the static fallback GeoJSON FeatureCollection
 * ({@link MILITARY_BASES_FALLBACK_GEOJSON}) into the same {@link MilitaryBase}[]
 * shape as the Overpass path. Each Point Feature carries `[lon, lat]` coordinates
 * and `properties.{name,kind}`; features missing a usable id/kind/coordinate are
 * dropped and ids are de-duplicated. Pure — exercised directly by the tests.
 *
 * @param {any} geojson - A GeoJSON FeatureCollection (or anything with a `features` array).
 * @returns {MilitaryBase[]}
 */
export function normalizeFallbackGeoJson(geojson) {
  const features = Array.isArray(geojson?.features) ? geojson.features : [];
  /** @type {MilitaryBase[]} */
  const bases = [];
  const seen = new Set();
  for (const ft of features) {
    if (!ft || typeof ft !== 'object') continue;
    const coords = ft.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const lon = toFiniteNumber(coords[0]);
    const lat = toFiniteNumber(coords[1]);
    if (lat === null || lon === null) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;

    const props = ft.properties && typeof ft.properties === 'object' ? ft.properties : {};
    const kind = typeof props.kind === 'string' && props.kind.trim() !== '' ? props.kind.trim() : null;
    if (!kind) continue;
    const id = typeof ft.id === 'string' && ft.id.trim() !== '' ? ft.id : null;
    if (!id) continue;
    if (seen.has(id)) continue;
    seen.add(id);

    const name = typeof props.name === 'string' && props.name.trim() !== '' ? props.name : null;
    bases.push({ id, name: name || null, kind, lat, lon });
  }
  return bases;
}

/**
 * Curated static fallback bases, normalized once at module load. Served by
 * {@link getMilitaryBasesData} whenever no live/durable Overpass result exists
 * yet, so the layer is never silently empty.
 *
 * @type {MilitaryBase[]}
 */
export const FALLBACK_BASES = normalizeFallbackGeoJson(MILITARY_BASES_FALLBACK_GEOJSON);

// ---------------------------------------------------------------------------
// Module state + fetch (impure; transport is injectable for tests)
// ---------------------------------------------------------------------------

/** Last GOOD result. Only a successful fetch (or DB hydrate) overwrites it; failures keep it. */
let basesCache = { bases: [], fetchedAt: null };
let basesCacheTime = 0;
let basesFetchPromise = null;
let basesLastAttempt = 0;
let basesRateLimitedUntil = 0;

/**
 * Postgres pool for the durable cache, injected on startup via
 * {@link setMilitaryBasesPool}. Null until the DB is ready (or in unit tests),
 * in which case persistence/hydration are simply skipped — the layer still works
 * from the in-memory cache + static fallback.
 *
 * @type {import('pg').Pool|null}
 */
let dbPool = null;

/**
 * Default transport: POST the Overpass QL (form-encoded `data=`) to one
 * endpoint. Swappable in tests via {@link __setMilitaryBasesFetcherForTest}.
 *
 * @param {string} endpointUrl
 * @param {string} query
 * @returns {Promise<import('./httpFetch.mjs').TextResponse>}
 */
function defaultFetcher(endpointUrl, query) {
  return fetchTextPost(endpointUrl, {
    body: `data=${encodeURIComponent(query)}`,
    headers: { 'User-Agent': MILITARY_BASES_USER_AGENT, Accept: 'application/json' },
    timeoutMs: MILITARY_BASES_TIMEOUT_MS,
  });
}

let fetcher = defaultFetcher;

/**
 * Fetch + parse military bases, trying each Overpass mirror in turn. NEVER
 * throws — serve-stale on any failure; a 429 (from any mirror, when none
 * succeed) arms a Retry-After backoff window.
 *
 * @returns {Promise<MilitaryBasesResult>}
 */
async function doFetch() {
  const now = Date.now();
  basesLastAttempt = now;

  if (now < basesRateLimitedUntil) {
    console.warn(
      `[military-bases] 429 backoff active (${Math.round((basesRateLimitedUntil - now) / 1000)}s left) — ` +
        `serving cached (${basesCache.bases.length} bases)`,
    );
    return basesCache;
  }

  let sawRateLimit = false;
  let rateLimitBackoffMs = DEFAULT_RATE_LIMIT_BACKOFF_MS;
  let lastReason = 'no-endpoints';

  for (const endpoint of OVERPASS_ENDPOINTS) {
    let resp;
    try {
      resp = await fetcher(endpoint, OVERPASS_QUERY);
    } catch (err) {
      lastReason = `transport:${err.message}`;
      continue; // try the next mirror
    }

    if (resp.statusCode === 429) {
      sawRateLimit = true;
      rateLimitBackoffMs = parseRetryAfter(resp.headers?.['retry-after']) ?? DEFAULT_RATE_LIMIT_BACKOFF_MS;
      lastReason = 'http-429';
      continue;
    }
    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      lastReason = `http-${resp.statusCode}`;
      continue;
    }

    let json;
    try {
      json = JSON.parse(resp.text);
    } catch (err) {
      lastReason = `parse:${err.message}`;
      continue;
    }

    const { bases } = normalizeOverpassResponse(json);
    if (bases.length === 0) {
      lastReason = 'empty';
      continue;
    }

    const fetchedAt = Date.now();
    basesCache = { bases, fetchedAt };
    basesCacheTime = fetchedAt;
    basesRateLimitedUntil = 0;
    console.info(
      `[military-bases] cached ${bases.length} bases from ${endpoint} at ${new Date(fetchedAt).toISOString()}`,
    );
    // Persist this success durably so a single lucky fetch survives restarts and
    // is served forever (until the 7-day TTL refreshes it). Fire-and-forget +
    // guarded: a DB hiccup must never fail the fetch — the in-memory cache is
    // already warm. Skipped when no pool is wired yet (covered on startup by
    // persistMilitaryBasesIfWarm once the pool is set).
    if (dbPool) {
      writeMilitaryBasesCache(dbPool, bases, fetchedAt)
        .then((n) => {
          if (n > 0) console.info(`[military-bases] persisted ${bases.length} bases to durable DB cache`);
        })
        .catch((err) =>
          console.warn('[military-bases] DB persist failed (in-memory cache still warm):', err.message),
        );
    }
    return basesCache;
  }

  // Every mirror failed → serve stale; arm a backoff window if we saw a 429.
  if (sawRateLimit) {
    basesRateLimitedUntil = Date.now() + rateLimitBackoffMs;
    console.warn(
      `[military-bases] HTTP 429 across mirrors — backing off ${Math.round(rateLimitBackoffMs / 1000)}s, ` +
        `serving cached (${basesCache.bases.length} bases)`,
    );
  } else {
    console.warn(
      `[military-bases] all mirrors failed (${lastReason}) — serving last good cache ` +
        `(${basesCache.bases.length} bases)`,
    );
  }
  return basesCache;
}

function fetchOnce() {
  if (basesFetchPromise) return basesFetchPromise;
  basesFetchPromise = doFetch().finally(() => {
    basesFetchPromise = null;
  });
  return basesFetchPromise;
}

/**
 * Whether the cache is empty or older than {@link MILITARY_BASES_CACHE_TTL_MS}.
 *
 * @returns {boolean}
 */
export function isMilitaryBasesCacheStale() {
  return basesCache.fetchedAt === null || Date.now() - basesCacheTime >= MILITARY_BASES_CACHE_TTL_MS;
}

function maybeBackgroundRefresh() {
  const now = Date.now();
  if (basesFetchPromise) return;
  if (now < basesRateLimitedUntil) return;
  if (!isMilitaryBasesCacheStale()) return;
  // Cold cache (no data yet) retries on a short cadence so a transient startup
  // throttle doesn't leave the layer empty for a full hour; a warm-but-stale
  // cache refreshes on the gentler hourly cadence (it already serves last-good).
  const retryGap =
    basesCache.fetchedAt === null ? MILITARY_BASES_COLD_RETRY_MS : MILITARY_BASES_ERROR_RETRY_MS;
  if (now - basesLastAttempt < retryGap) return;
  void fetchOnce();
}

/**
 * Synchronous, non-blocking cache read for `GET /api/military-bases`. Returns
 * the last good snapshot immediately (live this process, or durable from the DB
 * hydrate) and lazily kicks off a background refresh when the cache is stale
 * (older than the 7-day TTL).
 *
 * NEVER-EMPTY: before any live/durable result exists the in-memory cache is empty,
 * so we substitute the static {@link FALLBACK_BASES} (with `fetchedAt: null`) — the
 * layer is therefore never silently empty, while `fetchedAt === null` keeps the
 * cold-retry cadence active and signals the frontend not to cache the fallback in
 * place of real data.
 *
 * @returns {MilitaryBasesResult}
 */
export function getMilitaryBasesData() {
  maybeBackgroundRefresh();
  if (basesCache.bases.length === 0) {
    return { bases: FALLBACK_BASES, fetchedAt: null };
  }
  return basesCache;
}

/**
 * Force a refresh and prime the shared cache (startup warm-up). Coalesces onto
 * any in-flight refresh. Never throws.
 *
 * @returns {Promise<MilitaryBasesResult>}
 */
export async function refreshMilitaryBasesData() {
  return fetchOnce();
}

// ---------------------------------------------------------------------------
// Durable DB cache wiring (startup hydrate + persist). All no-ops without a pool.
// ---------------------------------------------------------------------------

/**
 * Inject the Postgres pool used for the durable cache. Call once on startup
 * (after the schema is bootstrapped) before {@link hydrateMilitaryBasesFromDb}.
 * Passing null disables persistence/hydration (the layer still serves from the
 * in-memory cache + static fallback).
 *
 * @param {import('pg').Pool|null} pool
 */
export function setMilitaryBasesPool(pool) {
  dbPool = pool ?? null;
}

/**
 * Re-hydrate the in-memory cache from the durable Postgres snapshot on startup,
 * so a single past Overpass success keeps the layer populated across restarts.
 * Only adopts the DB snapshot when memory has no live/real result yet
 * (`fetchedAt === null`) — a fresh success this process always wins over a
 * possibly-older durable snapshot. Never throws.
 *
 * @param {import('pg').Pool} [pool] - Defaults to the pool from {@link setMilitaryBasesPool}.
 * @returns {Promise<boolean>} True when a durable snapshot was adopted.
 */
export async function hydrateMilitaryBasesFromDb(pool) {
  const p = pool ?? dbPool;
  if (!p) return false;
  try {
    const cached = await readMilitaryBasesCache(p);
    if (cached && Array.isArray(cached.bases) && cached.bases.length > 0) {
      if (basesCache.fetchedAt === null) {
        basesCache = { bases: cached.bases, fetchedAt: cached.fetchedAt };
        basesCacheTime = cached.fetchedAt;
        console.info(
          `[military-bases] hydrated ${cached.bases.length} bases from durable DB cache ` +
            `(fetchedAt ${new Date(cached.fetchedAt).toISOString()})`,
        );
        return true;
      }
    }
  } catch (err) {
    console.warn(
      '[military-bases] DB hydrate failed (serving fallback until Overpass succeeds):',
      err.message,
    );
  }
  return false;
}

/**
 * Persist the current in-memory snapshot to the durable cache IF it holds a real
 * (live/durable) result. Closes the startup race where a live fetch succeeds
 * before {@link setMilitaryBasesPool} runs (so {@link doFetch}'s own persist was
 * skipped). A no-op while only the cold/fallback state is in effect (the durable
 * cache must never hold the fallback). Never throws.
 *
 * @param {import('pg').Pool} [pool] - Defaults to the pool from {@link setMilitaryBasesPool}.
 * @returns {Promise<number>} Rows written (1 on persist, 0 when skipped).
 */
export async function persistMilitaryBasesIfWarm(pool) {
  const p = pool ?? dbPool;
  if (!p) return 0;
  if (basesCache.fetchedAt === null || basesCache.bases.length === 0) return 0;
  try {
    return await writeMilitaryBasesCache(p, basesCache.bases, basesCache.fetchedAt);
  } catch (err) {
    console.warn('[military-bases] startup DB persist failed:', err.message);
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Test-only seams
// ---------------------------------------------------------------------------

/**
 * Swap the upstream fetcher for tests: `(endpointUrl, query) => Promise<TextResponse>`.
 * Pass null to restore the real fetcher.
 *
 * @param {((endpointUrl: string, query: string) => Promise<import('./httpFetch.mjs').TextResponse>)|null} fn
 */
export function __setMilitaryBasesFetcherForTest(fn) {
  fetcher = fn ?? defaultFetcher;
}

/** Reset all module cache state so tests start clean. */
export function __resetMilitaryBasesCacheForTest() {
  basesCache = { bases: [], fetchedAt: null };
  basesCacheTime = 0;
  basesFetchPromise = null;
  basesLastAttempt = 0;
  basesRateLimitedUntil = 0;
  dbPool = null;
}
