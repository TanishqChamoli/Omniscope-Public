// proxy/ports.mjs
//
// Server-side fetch + parse + cache for the "Seaports" layer, backed by the NGA
// World Port Index (WPI) — published by the US National Geospatial-Intelligence
// Agency (public domain, ~3,700 commercial ports worldwide).
//
//   https://msi.nga.mil/api/publications/download?...WPI...   (403 in browser → proxy)
//
// The NGA site returns 403 to browsers (no CORS), so the frontend cannot fetch
// it directly. The dataset is essentially STATIC (NGA updates WPI roughly
// annually), so it is fetched at most once a week and served from one shared
// in-memory cache.
//
// The WPI has historically shipped as a pipe-delimited CSV (header row) and the
// modern NGA MSI API can also serve JSON, so the parser accepts BOTH: it tries
// JSON first (array, `{data|ports:[…]}`, or a GeoJSON FeatureCollection) and
// otherwise parses delimited text, auto-detecting pipe vs comma from the header.
// Each record is normalized to { id, name, lat, lon, harborSize, harborType,
// country }; records without a valid coordinate are dropped.
//
// Fail-safe / polite-client semantics mirror sanctions.mjs + launches.mjs:
// one shared cache, in-flight coalescing, never-throw doFetch (serve-stale on
// error/non-2xx/429), an identifying User-Agent, and lazy-refresh-on-stale on
// the read path (7-day TTL, no fast poller).

import { fetchText, parseRetryAfter } from './httpFetch.mjs';

/**
 * WPI source URL. Overridable via PORTS_WPI_URL. The default is the live NGA MSI
 * "world-port-index" API, which returns gzipped JSON `{ ports: [...] }` (~3k
 * ports) with DMS coordinate strings (handled by {@link parseCoordinate}).
 */
export const WPI_URL =
  process.env.PORTS_WPI_URL ||
  'https://msi.nga.mil/api/publications/world-port-index?output=json';

/** Refresh cadence / staleness horizon — 7 days (WPI is ~annual; static for us). */
export const PORTS_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Minimum gap between fetch ATTEMPTS after a failure. */
const PORTS_ERROR_RETRY_MS = 60 * 60 * 1000;

/** Upstream timeout. */
const PORTS_TIMEOUT_MS = 60_000;

/** Default 429 backoff when no parseable Retry-After is present. */
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 60 * 60 * 1000;

/**
 * Identifying User-Agent. The "compatible;" bot convention plus an honest token
 * — some gov sites reject obviously-empty UAs, so we identify clearly.
 */
const PORTS_USER_AGENT = 'Mozilla/5.0 (compatible; omniscope-proxy/1.0; +seaports WPI layer)';

/**
 * @typedef {object} Port
 * @property {string} id - Stable port id (WPI number when present, else synthesized).
 * @property {string|null} name - Port name.
 * @property {number} lat - Latitude in degrees (finite, [-90, 90]).
 * @property {number} lon - Longitude in degrees (finite, [-180, 180]).
 * @property {string|null} harborSize - WPI harbor-size code (V/S/M/L) or null.
 * @property {string|null} harborType - WPI harbor-type code (C/CB/CN/CT/…) or null.
 * @property {string|null} country - Country code/name or null.
 */

/**
 * @typedef {object} PortsResult
 * @property {Port[]} ports - Normalized ports (coordinate-valid).
 * @property {number|null} fetchedAt - Epoch ms of the last successful fetch, or null.
 */

// ---------------------------------------------------------------------------
// Pure parsing + normalization (no network / no module state — unit-tested)
// ---------------------------------------------------------------------------

/**
 * Split a single delimited line into fields, honoring double-quoted segments
 * (with `""` escaping) so a quoted field may contain the delimiter. Line-based:
 * WPI fields never contain embedded newlines.
 *
 * @param {string} line
 * @param {string} delimiter - Single-character delimiter ("|" or ",").
 * @returns {string[]}
 */
function splitDelimitedLine(line, delimiter) {
  const out = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQuotes) {
      if (c === '"') {
        if (line[i + 1] === '"') { field += '"'; i++; } else { inQuotes = false; }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === delimiter) {
      out.push(field); field = '';
    } else {
      field += c;
    }
  }
  out.push(field);
  return out;
}

/**
 * Detect the delimiter of a delimited header line: pipe if present (WPI's
 * traditional format), otherwise comma.
 *
 * @param {string} headerLine
 * @returns {'|'|','}
 */
export function detectDelimiter(headerLine) {
  return String(headerLine ?? '').includes('|') ? '|' : ',';
}

/**
 * Parse delimited text (pipe- or comma-separated, with a header row) into an
 * array of record objects keyed by the (trimmed) header names. Blank lines are
 * skipped. Pure.
 *
 * @param {string} text
 * @param {string} delimiter
 * @returns {Record<string, string>[]}
 */
export function parseDelimitedRecords(text, delimiter) {
  const lines = String(text ?? '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length < 2) return [];
  const header = splitDelimitedLine(lines[0], delimiter).map((h) => h.trim());
  const records = [];
  for (let i = 1; i < lines.length; i++) {
    const fields = splitDelimitedLine(lines[i], delimiter);
    /** @type {Record<string, string>} */
    const rec = {};
    for (let j = 0; j < header.length; j++) {
      rec[header[j]] = fields[j] !== undefined ? fields[j] : '';
    }
    records.push(rec);
  }
  return records;
}

/**
 * Parse a WPI coordinate into decimal degrees. The live NGA MSI API ships
 * coordinates as DMS strings with a hemisphere letter (e.g. `30°20'00"N`,
 * `58°25'00"W`), while CSV/GeoJSON variants may carry plain decimals — so this
 * accepts BOTH: a finite number / decimal string is returned as-is, and a DMS
 * string is converted (deg + min/60 + sec/3600, negated for S/W). Returns null
 * when the value is missing or unparseable. Pure.
 *
 * @param {unknown} v
 * @returns {number|null}
 */
export function parseCoordinate(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (s === '') return null;
  // Plain decimal degrees (e.g. "51.95", "-33.87", "129.04").
  if (/^[+-]?\d+(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  // DMS form: pull the ordered numeric groups (deg, min, sec) + hemisphere.
  const hemi = (s.match(/[NSEW]/i) || [''])[0].toUpperCase();
  const nums = s.match(/\d+(?:\.\d+)?/g);
  if (!nums || nums.length === 0) return null;
  const deg = parseFloat(nums[0]);
  const min = nums.length > 1 ? parseFloat(nums[1]) : 0;
  const sec = nums.length > 2 ? parseFloat(nums[2]) : 0;
  if (!Number.isFinite(deg) || !Number.isFinite(min) || !Number.isFinite(sec)) return null;
  let val = deg + min / 60 + sec / 3600;
  if (hemi === 'S' || hemi === 'W') val = -val;
  return Number.isFinite(val) ? val : null;
}

/** Trim a string to a non-empty value, else null. */
function textOrNull(v) {
  if (v == null) return null;
  const t = String(v).trim();
  return t === '' ? null : t;
}

/**
 * Case-insensitive multi-candidate field getter: returns the first
 * candidate key whose value is present and non-empty, else undefined.
 *
 * @param {Record<string, unknown>} rec
 * @param {string[]} names
 * @returns {unknown}
 */
function pick(rec, names) {
  for (const name of names) {
    const v = rec[name];
    if (v != null && String(v).trim() !== '') return v;
  }
  const lower = {};
  for (const k of Object.keys(rec)) lower[k.toLowerCase()] = rec[k];
  for (const name of names) {
    const v = lower[name.toLowerCase()];
    if (v != null && String(v).trim() !== '') return v;
  }
  return undefined;
}

const NAME_KEYS = ['MAIN_PORT_NAME', 'PORT_NAME', 'portName', 'name'];
const LAT_KEYS = ['LATITUDE', 'LAT', 'latitude', 'lat', 'ycoord', 'YCOORD', 'DECIMAL_LATITUDE'];
const LON_KEYS = ['LONGITUDE', 'LON', 'LONG', 'longitude', 'lon', 'lng', 'xcoord', 'XCOORD', 'DECIMAL_LONGITUDE'];
const HSIZE_KEYS = ['HARBOR_SIZE', 'harborSize', 'HARBORSIZE'];
const HTYPE_KEYS = ['HARBOR_TYPE', 'harborType', 'HARBORTYPE'];
const COUNTRY_KEYS = ['COUNTRY_CODE', 'COUNTRY', 'country', 'countryCode', 'COUNTRY_NAME'];
const ID_KEYS = [
  'PORT_NUMBER', 'INDEX_NO', 'INDEX_NUMBER', 'WORLD_PORT_INDEX_NUMBER',
  'WPI_NUMBER', 'PORT_INDEX_NUMBER', 'portNumber', 'id',
];

/**
 * Normalize one WPI record (from JSON or a delimited row) into a {@link Port},
 * or null when it lacks a usable coordinate (cannot be placed on the globe).
 * Pure.
 *
 * @param {Record<string, unknown>} rec
 * @param {number} index - Fallback ordinal for synthesizing an id.
 * @returns {Port|null}
 */
export function normalizePortRecord(rec, index = 0) {
  if (!rec || typeof rec !== 'object') return null;
  const lat = parseCoordinate(pick(rec, LAT_KEYS));
  const lon = parseCoordinate(pick(rec, LON_KEYS));
  if (lat === null || lon === null) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;

  const idVal = pick(rec, ID_KEYS);
  const id = idVal != null && String(idVal).trim() !== '' ? String(idVal).trim() : `wpi:${index}`;

  return {
    id,
    name: textOrNull(pick(rec, NAME_KEYS)),
    lat,
    lon,
    harborSize: textOrNull(pick(rec, HSIZE_KEYS)),
    harborType: textOrNull(pick(rec, HTYPE_KEYS)),
    country: textOrNull(pick(rec, COUNTRY_KEYS)),
  };
}

/** Convert a GeoJSON Point feature into a flat record (injecting lat/lon from geometry). */
function geoJsonFeatureToRecord(feature) {
  const props = feature && typeof feature.properties === 'object' && feature.properties ? feature.properties : {};
  const coords = feature?.geometry?.coordinates;
  if (Array.isArray(coords) && coords.length >= 2) {
    return { ...props, lon: coords[0], lat: coords[1] };
  }
  return { ...props };
}

/**
 * Extract an array of raw port records from a payload that may be: an array, a
 * `{ data|ports: [...] }` wrapper, a GeoJSON FeatureCollection, a JSON string of
 * any of those, or delimited text (pipe/comma) with a header row. Pure.
 *
 * @param {unknown} input
 * @returns {Record<string, unknown>[]}
 */
export function extractPortRecords(input) {
  if (Array.isArray(input)) return input;
  if (input && typeof input === 'object') {
    if (Array.isArray(input.ports)) return input.ports;
    if (Array.isArray(input.data)) return input.data;
    if (Array.isArray(input.features)) return input.features.map(geoJsonFeatureToRecord);
    return [];
  }
  const text = String(input ?? '').trim();
  if (text === '') return [];
  if (text[0] === '{' || text[0] === '[') {
    try {
      return extractPortRecords(JSON.parse(text));
    } catch {
      /* not JSON after all — fall through to delimited parsing */
    }
  }
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  return parseDelimitedRecords(text, detectDelimiter(firstLine));
}

/**
 * Parse + normalize a WPI payload (JSON, GeoJSON, or delimited text) into the
 * normalized port list. Pure — exercised directly by the tests with both a
 * pipe-delimited fixture and a JSON fixture.
 *
 * @param {unknown} input
 * @returns {Port[]}
 */
export function normalizePorts(input) {
  const records = extractPortRecords(input);
  const ports = [];
  for (let i = 0; i < records.length; i++) {
    const p = normalizePortRecord(records[i], i);
    if (p) ports.push(p);
  }
  return ports;
}

// ---------------------------------------------------------------------------
// Module state + fetch (impure; transport is injectable for tests)
// ---------------------------------------------------------------------------

/** Last GOOD result. Only a successful fetch overwrites it; failures keep it. */
let portsCache = { ports: [], fetchedAt: null };
let portsCacheTime = 0;
let portsFetchPromise = null;
let portsLastAttempt = 0;
let portsRateLimitedUntil = 0;

/**
 * Default transport: GET the WPI download via the shared text fetcher.
 *
 * @returns {Promise<import('./httpFetch.mjs').TextResponse>}
 */
function defaultFetcher() {
  return fetchText(WPI_URL, {
    headers: { 'User-Agent': PORTS_USER_AGENT, Accept: 'text/csv, application/json, text/plain, */*' },
    timeoutMs: PORTS_TIMEOUT_MS,
  });
}

let fetcher = defaultFetcher;

/**
 * Fetch + parse the WPI and update module state. NEVER throws — serve-stale on
 * any failure.
 *
 * @returns {Promise<PortsResult>}
 */
async function doFetch() {
  const now = Date.now();
  portsLastAttempt = now;

  if (now < portsRateLimitedUntil) {
    console.warn(
      `[ports] 429 backoff active (${Math.round((portsRateLimitedUntil - now) / 1000)}s left) — ` +
        `serving cached (${portsCache.ports.length} ports)`,
    );
    return portsCache;
  }

  let resp;
  try {
    resp = await fetcher();
  } catch (err) {
    console.warn(`[ports] upstream fetch error — serving last good cache (${portsCache.ports.length} ports): ${err.message}`);
    return portsCache;
  }

  if (resp.statusCode === 429) {
    const backoffMs = parseRetryAfter(resp.headers?.['retry-after']) ?? DEFAULT_RATE_LIMIT_BACKOFF_MS;
    portsRateLimitedUntil = Date.now() + backoffMs;
    console.warn(`[ports] HTTP 429 — backing off ${Math.round(backoffMs / 1000)}s, serving cached (${portsCache.ports.length} ports)`);
    return portsCache;
  }

  if (resp.statusCode < 200 || resp.statusCode >= 300) {
    console.warn(`[ports] HTTP ${resp.statusCode} — serving last good cache (${portsCache.ports.length} ports)`);
    return portsCache;
  }

  const ports = normalizePorts(resp.text);
  if (ports.length === 0) {
    console.warn(`[ports] parsed 0 ports — serving last good cache (${portsCache.ports.length} ports)`);
    return portsCache;
  }

  const fetchedAt = Date.now();
  portsCache = { ports, fetchedAt };
  portsCacheTime = fetchedAt;
  portsRateLimitedUntil = 0;
  console.info(`[ports] cached ${ports.length} ports at ${new Date(fetchedAt).toISOString()}`);
  return portsCache;
}

function fetchOnce() {
  if (portsFetchPromise) return portsFetchPromise;
  portsFetchPromise = doFetch().finally(() => {
    portsFetchPromise = null;
  });
  return portsFetchPromise;
}

/**
 * Whether the cache is empty or older than {@link PORTS_CACHE_TTL_MS}.
 *
 * @returns {boolean}
 */
export function isPortsCacheStale() {
  return portsCache.fetchedAt === null || Date.now() - portsCacheTime >= PORTS_CACHE_TTL_MS;
}

function maybeBackgroundRefresh() {
  const now = Date.now();
  if (portsFetchPromise) return;
  if (now < portsRateLimitedUntil) return;
  if (!isPortsCacheStale()) return;
  if (now - portsLastAttempt < PORTS_ERROR_RETRY_MS) return;
  void fetchOnce();
}

/**
 * Synchronous, non-blocking cache read for `GET /api/ports`. Returns the last
 * good snapshot immediately and lazily kicks off a background refresh when the
 * cache is stale (older than the 7-day TTL). Before the first successful fetch
 * it returns `{ ports: [], fetchedAt: null }`.
 *
 * @returns {PortsResult}
 */
export function getPortsData() {
  maybeBackgroundRefresh();
  return portsCache;
}

/**
 * Force a refresh and prime the shared cache (startup warm-up). Coalesces onto
 * any in-flight refresh. Never throws.
 *
 * @returns {Promise<PortsResult>}
 */
export async function refreshPortsData() {
  return fetchOnce();
}

// ---------------------------------------------------------------------------
// Test-only seams
// ---------------------------------------------------------------------------

/**
 * Swap the upstream fetcher for tests. Pass null to restore the real fetcher.
 *
 * @param {(() => Promise<import('./httpFetch.mjs').TextResponse>)|null} fn
 */
export function __setPortsFetcherForTest(fn) {
  fetcher = fn ?? defaultFetcher;
}

/** Reset all module cache state so tests start clean. */
export function __resetPortsCacheForTest() {
  portsCache = { ports: [], fetchedAt: null };
  portsCacheTime = 0;
  portsFetchPromise = null;
  portsLastAttempt = 0;
  portsRateLimitedUntil = 0;
}
