// proxy/airspace.mjs
//
// Server-side fetch + normalize + cache for the "Restricted / Special-Use
// Airspace" intel layer, backed by the OpenAIP Core API:
//
//   https://api.core.openaip.net/api/airspaces   (paginated)
//
// This is the PERMANENT, slow-changing airspace structure (Restricted /
// Prohibited / Danger / CTR / TMA / military areas …) — distinct from the
// dynamic FAA TFR layer (proxy/tfr.mjs). It changes on an AIRAC cycle (~28
// days), so it is cached with a long TTL (24 h) and refreshed by a registry
// collector; the /api/airspace HTTP route is a PURE in-memory cache read.
//
// AUTH (key-gated) — OpenAIP requires a free API key, sent in the
// `x-openaip-api-key` header (OpenAIP also accepts an `apiKey` query param; the
// header is used here so the key never lands in upstream access logs). The key
// is read at refresh time from the OPENAIP_API_KEY env var. If it is ABSENT the
// layer degrades gracefully: refresh logs a one-line notice and the route serves
// `{ airspaces: [], fetchedAt: null }` — it NEVER crashes and never makes an
// (inevitably 401) upstream call. Document the key in .env.example.
//
// LICENSING — OpenAIP data is CC BY-NC 4.0; an attribution link to
// https://www.openaip.net is required wherever this data is shown.
//
// Fail-safe (mirrors launches.mjs): doFetch() NEVER throws. On any network
// error / non-2xx / parse error it LOGS and keeps the last good cache (serve
// stale). Until the first successful fetch the cache is
// `{ airspaces: [], fetchedAt: null }`.

import { fetchText } from './httpFetch.mjs';
import { registerCollector } from './db/registry.mjs';

/** Registry name for the airspace collector (admin pause/resume/interval). */
export const AIRSPACE_COLLECTOR_NAME = 'airspace';

/** OpenAIP Core API airspaces endpoint (paginated). */
export const OPENAIP_AIRSPACES_URL = 'https://api.core.openaip.net/api/airspaces';

/**
 * Cache TTL / poll cadence — 24 h. Permanent airspace changes on the ~28-day
 * AIRAC cycle, so a daily refresh is ample. Exported so the collector, the
 * server's startup log, and tests agree on one value.
 */
export const AIRSPACE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/** Items per page when paginating the OpenAIP list (its documented default/max). */
const AIRSPACE_PAGE_LIMIT = 1000;

/** Safety cap on paginated pages — bounds a runaway/looping upstream. */
const AIRSPACE_MAX_PAGES = 100;

/** Upstream request timeout (ms) — mirrors the proxy's other upstream fetchers. */
const AIRSPACE_TIMEOUT_MS = 30_000;

/** Identifying, honest User-Agent. */
const AIRSPACE_USER_AGENT = 'omniscope-proxy/1.0 (restricted-airspace layer)';

// OpenAIP enum → label maps (from the OpenAIP Core API airspace schema).

/** Airspace `type` code → human label (OpenAIP airspace types 0–36). */
const AIRSPACE_TYPE_LABELS = {
  0: 'Other', 1: 'Restricted', 2: 'Danger', 3: 'Prohibited',
  4: 'CTR', 5: 'TMZ', 6: 'RMZ', 7: 'TMA', 8: 'TRA', 9: 'TSA',
  10: 'FIR', 11: 'UIR', 12: 'ADIZ', 13: 'ATZ', 14: 'MATZ', 15: 'Airway',
  16: 'MTR', 17: 'Alert Area', 18: 'Warning Area', 19: 'Protected Area',
  20: 'HTZ', 21: 'Gliding Sector', 22: 'TRP', 23: 'TIZ', 24: 'TIA',
  25: 'MTA', 26: 'CTA', 27: 'ACC Sector', 28: 'Aerial Sporting/Recreational',
  29: 'Low Altitude Overflight Restriction', 30: 'MRT', 31: 'TFR',
  32: 'VFR Sector', 33: 'FIS Sector', 34: 'LTA', 35: 'UTA', 36: 'MCTR',
};

/** ICAO `icaoClass` code → class letter (8 = Unclassified / Special-Use). */
const ICAO_CLASS_LABELS = { 0: 'A', 1: 'B', 2: 'C', 3: 'D', 4: 'E', 5: 'F', 6: 'G', 8: 'SUA' };

/** Vertical-limit `unit` code → label. */
const LIMIT_UNIT_LABELS = { 0: 'm', 1: 'ft', 6: 'FL' };

/** Vertical-limit `referenceDatum` code → label. */
const LIMIT_DATUM_LABELS = { 0: 'GND', 1: 'MSL', 2: 'STD' };

/**
 * @typedef {object} AltLimit
 * @property {number} value - Numeric altitude value.
 * @property {string|null} unit - 'm' | 'ft' | 'FL' (flight level), or null.
 * @property {string|null} referenceDatum - 'GND' | 'MSL' | 'STD', or null.
 * @property {string} label - Human label, e.g. "FL195", "GND", "4500 ft MSL".
 */

/**
 * @typedef {object} Airspace
 * @property {string} id - OpenAIP document id (`_id`).
 * @property {string|null} name - Airspace name, e.g. "PARIS TMA".
 * @property {string} type - Human type label, e.g. "Restricted" | "Prohibited" | "TMA".
 * @property {number|null} typeCode - Raw OpenAIP numeric type code (0–36), or null.
 * @property {string|null} class - ICAO class letter ("A".."G", "SUA"), or null.
 * @property {number|null} icaoClass - Raw OpenAIP numeric ICAO class code, or null.
 * @property {AltLimit|null} lowerAlt - Lower vertical limit, or null.
 * @property {AltLimit|null} upperAlt - Upper vertical limit, or null.
 * @property {string|null} country - ISO 3166-1 alpha-2 country code, or null.
 * @property {object} geometry - GeoJSON Polygon (`{ type:'Polygon', coordinates }`).
 */

/**
 * @typedef {object} AirspaceResult
 * @property {Airspace[]} airspaces - Normalized airspaces (id + polygon present).
 * @property {number|null} fetchedAt - Epoch ms of the last successful fetch, or null.
 */

// ---------------------------------------------------------------------------
// Pure helpers + normalizer (no network, no module state — unit-tested directly)
// ---------------------------------------------------------------------------

/** Trim a value to a non-empty string, else null. */
function textOrNull(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length === 0 ? null : t;
}

/**
 * Normalize an OpenAIP vertical limit (`{ value, unit, referenceDatum }`, all
 * numeric codes) into an {@link AltLimit} with a human label. Returns null when
 * the value is absent/non-finite.
 *
 * @param {any} limit
 * @returns {AltLimit|null}
 */
export function normalizeAltLimit(limit) {
  if (!limit || typeof limit !== 'object') return null;
  const value = Number(limit.value);
  if (!Number.isFinite(value)) return null;

  const unit = LIMIT_UNIT_LABELS[limit.unit] ?? null;
  const datum = LIMIT_DATUM_LABELS[limit.referenceDatum] ?? null;

  let label;
  if (limit.unit === 6) {
    label = `FL${value}`; // flight level, e.g. FL195
  } else if (value === 0 && limit.referenceDatum === 0) {
    label = 'GND'; // ground/surface
  } else {
    label = [`${value}${unit ? ` ${unit}` : ''}`, datum].filter(Boolean).join(' ');
  }

  return { value, unit, referenceDatum: datum, label };
}

/**
 * Validate + pass through an OpenAIP GeoJSON geometry. OpenAIP airspaces are
 * always `Polygon`; returns the geometry unchanged when it is a Polygon with a
 * non-empty coordinates array, else null (an airspace with no polygon cannot be
 * drawn and is dropped by the caller).
 *
 * @param {any} geometry
 * @returns {object|null}
 */
export function normalizeGeometry(geometry) {
  if (!geometry || typeof geometry !== 'object') return null;
  if (geometry.type !== 'Polygon') return null;
  if (!Array.isArray(geometry.coordinates) || geometry.coordinates.length === 0) return null;
  const firstRing = geometry.coordinates[0];
  if (!Array.isArray(firstRing) || firstRing.length === 0) return null;
  return geometry;
}

/**
 * Normalize an ISO country value (OpenAIP allows a string OR an array of codes)
 * to a single ISO 3166-1 alpha-2 string, else null.
 *
 * @param {unknown} c
 * @returns {string|null}
 */
function normalizeCountry(c) {
  if (typeof c === 'string') return textOrNull(c);
  if (Array.isArray(c) && c.length > 0) return textOrNull(c[0]);
  return null;
}

/**
 * Normalize a single raw OpenAIP airspace object into the compact
 * {@link Airspace} shape the globe layer consumes. Returns null (caller drops
 * it) when it lacks an id or a usable Polygon geometry — an airspace with no
 * polygon cannot be placed on the globe.
 *
 * Pure and defensive: tolerates missing limits/class/type (mapped to null /
 * "Other") and OpenAIP's numeric enum codes.
 *
 * @param {any} raw - One element of an OpenAIP `items[]` array.
 * @returns {Airspace|null}
 */
export function normalizeAirspace(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const id = textOrNull(raw._id) ?? textOrNull(raw.id);
  if (!id) return null;

  const geometry = normalizeGeometry(raw.geometry);
  if (!geometry) return null; // no polygon → cannot render → drop

  const typeCode = Number.isInteger(raw.type) ? raw.type : null;
  const icaoClass = Number.isInteger(raw.icaoClass) ? raw.icaoClass : null;

  return {
    id,
    name: textOrNull(raw.name),
    type: AIRSPACE_TYPE_LABELS[typeCode] ?? 'Other',
    typeCode,
    class: icaoClass === null ? null : (ICAO_CLASS_LABELS[icaoClass] ?? null),
    icaoClass,
    lowerAlt: normalizeAltLimit(raw.lowerLimit),
    upperAlt: normalizeAltLimit(raw.upperLimit),
    country: normalizeCountry(raw.country),
    geometry,
  };
}

/**
 * Normalize + dedupe an OpenAIP airspaces payload (a bare `items` array, a full
 * paginated response `{ items: [...] }`, or the accumulated items from several
 * pages) into an {@link Airspace}[]. Drops airspaces without an id or polygon and
 * dedupes by id. Pure — exercised directly by the unit test with real-shaped
 * fixtures.
 *
 * @param {any} payload - OpenAIP response object, `items` array, or null.
 * @returns {Airspace[]}
 */
export function normalizeAirspaces(payload) {
  const items = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.items)
      ? payload.items
      : [];

  const out = [];
  const seen = new Set();
  for (const raw of items) {
    const norm = normalizeAirspace(raw);
    if (!norm) continue;
    if (seen.has(norm.id)) continue;
    seen.add(norm.id);
    out.push(norm);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Module state + HTTP (the impure layer; transport is injectable for tests)
// ---------------------------------------------------------------------------

/** Last GOOD result. Only successful fetches overwrite it; failures keep it. */
let airspaceCache = { airspaces: [], fetchedAt: null };
/** Epoch ms the cache was last successfully refreshed (0 until first success). */
let airspaceCacheTime = 0;
/** In-flight refresh promise — coalesces concurrent callers (route + collector). */
let airspaceFetchPromise = null;
/** One-shot guard so the "no key" notice is logged once, not every cycle. */
let warnedNoKey = false;

/**
 * Read the OpenAIP API key from the environment at call time (so tests and
 * runtime config changes are honored). Returns '' when unset/blank.
 *
 * @returns {string}
 */
function readApiKey() {
  return (process.env.OPENAIP_API_KEY ?? '').trim();
}

/**
 * Fetch one page of the OpenAIP airspaces list, returning `{ statusCode, text }`.
 * Sends the API key in the `x-openaip-api-key` header. Thin wrapper over the
 * shared {@link fetchText} helper. Swappable in tests via
 * {@link __setAirspaceFetcherForTest}.
 *
 * @param {string} url - Fully-formed page URL.
 * @param {string} key - OpenAIP API key.
 * @returns {Promise<{ statusCode: number, text: string }>}
 */
async function defaultAirspaceFetch(url, key) {
  const { statusCode, text } = await fetchText(url, {
    headers: {
      'User-Agent': AIRSPACE_USER_AGENT,
      Accept: 'application/json',
      'x-openaip-api-key': key,
    },
    timeoutMs: AIRSPACE_TIMEOUT_MS,
  });
  return { statusCode, text };
}

let airspaceFetcher = defaultAirspaceFetch;

/**
 * Fetch ALL airspaces by walking the paginated OpenAIP list until `nextPage` is
 * exhausted (or the page safety cap is hit). Throws on any non-2xx or parse
 * failure so the caller (doFetch) can serve stale.
 *
 * @param {string} key - OpenAIP API key.
 * @returns {Promise<any[]>} Accumulated raw airspace items across all pages.
 */
async function fetchAllAirspaces(key) {
  const all = [];
  for (let page = 1; page <= AIRSPACE_MAX_PAGES; page++) {
    const url = `${OPENAIP_AIRSPACES_URL}?page=${page}&limit=${AIRSPACE_PAGE_LIMIT}`;
    const resp = await airspaceFetcher(url, key);
    if (!resp || resp.statusCode < 200 || resp.statusCode >= 300) {
      throw new Error(`OpenAIP HTTP ${resp?.statusCode ?? 'none'} on page ${page}`);
    }
    const json = JSON.parse(resp.text);
    const items = Array.isArray(json?.items) ? json.items : [];
    all.push(...items);
    // Stop when the API signals no further page, or a short page came back.
    if (!json?.nextPage || items.length === 0) break;
  }
  return all;
}

/**
 * Fetch + normalize all airspaces and update the module cache. NEVER throws.
 *
 *   • No API key  → log a one-line notice (once) and serve { airspaces: [],
 *                    fetchedAt: null } (no upstream call is made).
 *   • Fetch/parse error → log and KEEP the last good cache (serve stale).
 *   • Success → replace the cache with the fresh snapshot.
 *
 * @returns {Promise<AirspaceResult>}
 */
async function doFetch() {
  const key = readApiKey();
  if (!key) {
    if (!warnedNoKey) {
      console.info(
        '[airspace] OPENAIP_API_KEY not set — /api/airspace serving empty list ' +
          '(set the key to enable permanent restricted-airspace polygons)',
      );
      warnedNoKey = true;
    }
    airspaceCache = { airspaces: [], fetchedAt: null };
    airspaceCacheTime = 0;
    return airspaceCache;
  }

  try {
    const rawItems = await fetchAllAirspaces(key);
    const airspaces = normalizeAirspaces(rawItems);
    airspaceCache = { airspaces, fetchedAt: Date.now() };
    airspaceCacheTime = airspaceCache.fetchedAt;
    warnedNoKey = false; // a later key removal should warn again
    console.info(
      `[airspace] cached ${airspaces.length} airspaces at ${new Date(airspaceCache.fetchedAt).toISOString()}`,
    );
    return airspaceCache;
  } catch (err) {
    console.warn(
      `[airspace] fetch failed — serving last good cache ` +
        `(${airspaceCache.airspaces.length} airspaces): ${err.message}`,
    );
    return airspaceCache;
  }
}

/**
 * Start (or join) the shared in-flight refresh. The promise is cleared when it
 * settles so the next refresh after the cache expires fetches fresh.
 *
 * @returns {Promise<AirspaceResult>}
 */
function fetchOnce() {
  if (airspaceFetchPromise) return airspaceFetchPromise;
  airspaceFetchPromise = doFetch().finally(() => {
    airspaceFetchPromise = null;
  });
  return airspaceFetchPromise;
}

/**
 * Pure, synchronous, non-blocking cache read for the `GET /api/airspace` route.
 * Returns the last good snapshot, or `{ airspaces: [], fetchedAt: null }` before
 * the first successful fetch (and whenever no API key is configured). NEVER
 * triggers an upstream fetch (the collector owns refresh).
 *
 * @returns {AirspaceResult}
 */
export function getAirspaceData() {
  return airspaceCache;
}

/**
 * Force a refresh and prime the shared cache. Used by the collector each cycle.
 * Coalesces onto any in-flight fetch. Never throws (returns the last good cache,
 * or the empty key-absent result, on failure).
 *
 * @returns {Promise<AirspaceResult>}
 */
export async function refreshAirspaceData() {
  return fetchOnce();
}

/**
 * Whether the cache is older than {@link AIRSPACE_CACHE_TTL_MS}. Diagnostic; the
 * route does not gate on it (it is a pure read).
 *
 * @returns {boolean}
 */
export function isAirspaceCacheStale() {
  return airspaceCache.fetchedAt === null || Date.now() - airspaceCacheTime >= AIRSPACE_CACHE_TTL_MS;
}

// ---------------------------------------------------------------------------
// Collector
// ---------------------------------------------------------------------------

/**
 * Create and register the airspace collector.
 *
 * Like the launches/cyclones collectors it needs no DB/pool: it refreshes the
 * shared in-memory cache the `/api/airspace` route serves, on a 24 h cadence
 * (= AIRSPACE_CACHE_TTL_MS). When no API key is configured each cycle is a cheap
 * no-op that keeps the cache as the empty key-absent result.
 *
 * @returns {{ stop: () => void }} No-op stop handle (the registry owns the timer).
 */
export function createAirspaceCollector() {
  async function poll() {
    const data = await refreshAirspaceData(); // never throws
    return { newSnapshots: Array.isArray(data?.airspaces) ? data.airspaces.length : 0 };
  }

  registerCollector({
    name: AIRSPACE_COLLECTOR_NAME,
    intervalMs: AIRSPACE_CACHE_TTL_MS,
    enabled: true,
    poll,
  });

  return { stop() { /* registry owns the interval; nothing extra to tear down */ } };
}

// ---------------------------------------------------------------------------
// Test-only seams (no production caller)
// ---------------------------------------------------------------------------

/**
 * Swap the upstream page-fetcher so tests can drive doFetch() with synthetic
 * paginated responses (real-shaped fixtures) without touching the network. Pass
 * null to restore the real fetcher.
 *
 * @param {((url: string, key: string) => Promise<{ statusCode: number, text: string }>)|null} fn
 */
export function __setAirspaceFetcherForTest(fn) {
  airspaceFetcher = fn ?? defaultAirspaceFetch;
}

/** Reset all module cache state so tests start from a clean slate. */
export function __resetAirspaceCacheForTest() {
  airspaceCache = { airspaces: [], fetchedAt: null };
  airspaceCacheTime = 0;
  airspaceFetchPromise = null;
  warnedNoKey = false;
}
