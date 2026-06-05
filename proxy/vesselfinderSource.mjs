/**
 * proxy/vesselfinderSource.mjs
 *
 * Server-side fetch + decode + merge for VesselFinder's unofficial binary map
 * endpoints. This is the single source of truth for VesselFinder data, shared by:
 *
 *   1. the `/api/ships/vesselfinder` HTTP route (read-through cache), and
 *   2. the always-on `vesselfinder` snapshot collector (force refresh), which
 *      merges the result into the shared AIS ship cache.
 *
 * ⚠  UNOFFICIAL / UNDOCUMENTED SOURCE — reverse-engineered (see notes/vf/ and
 *    proxy/vesselfinderDecoder.mjs). The fetch is deliberately a POLITE CLIENT:
 *      • one shared 2-minute cache so N route hits + the collector never trigger
 *        more than one upstream fetch per ~2 min,
 *      • an in-flight promise guard that coalesces concurrent callers (no
 *        thundering herd on a cold cache),
 *      • fail-safe semantics — it NEVER throws. On any non-2xx / parse / network
 *        error it returns `{ ships: [], error }` and briefly caches that error so
 *        a sick upstream is not hammered.
 *
 * The fetch+merge logic here is byte-for-byte the behaviour that previously lived
 * inline in server.mjs, so the `/api/ships/vesselfinder` response shape is
 * unchanged.
 *
 * Endpoint coverage (global bbox):
 *   SFL  — ~2 186 position-only fixes (no MMSI)         → gap-fill blips
 *   MP2  — ~1 343 identified vessels  (MMSI + name)     → primary set
 *
 * Merge strategy: MP2 is the primary set (ships with MMSI). SFL adds
 * position-only blips that are NOT within ~0.1° (~11 km) of any MP2 vessel.
 */

import https from 'node:https';
import { gunzipSync } from 'node:zlib';

import { decodeSfl, decodeMp2 } from './vesselfinderDecoder.mjs';

/** Global bbox that covers virtually all navigable water. */
const VF_BBOX = '-107994000,-50536380,107994000,53262687';

/** SFL (position-only) endpoint URL. */
export const VF_SFL_URL =
  `https://www.vesselfinder.com/api/pub/sfl?bbox=${VF_BBOX}&zoom=2`;

/** MP2 (identified vessels) endpoint URL. */
export const VF_MP2_URL =
  `https://www.vesselfinder.com/api/pub/mp2?bbox=${VF_BBOX}&zoom=2&mmsi=0&mcbe=1`;

/** Browser-like headers required by VesselFinder's origin check. */
const VF_FETCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  'Accept': '*/*',
  'Accept-Encoding': 'gzip',
  'Referer': 'https://www.vesselfinder.com/',
  'X-Requested-With': 'XMLHttpRequest',
  // DO NOT include the ROUTEID cookie — it routes requests to specific
  // backend shards and causes empty responses on recycled values.
};

const VF_TIMEOUT_MS = 30_000;

/** Server-side cache TTL — one upstream fetch per 2 min, shared route+collector. */
export const VF_CACHE_TTL_MS = 2 * 60 * 1000;

/** Short error-result TTL so a sick upstream is retried sooner than 2 min. */
const VF_ERROR_CACHE_TTL_MS = 10_000;

/** ~0.1° proximity grid factor (1 / 0.1° = 10) for SFL↔MP2 dedup. */
const PROX = 10;

/** @typedef {{ mmsi?: string, name?: string, lat: number, lon: number, sog: number, cog: number, shipType: string, source: 'vesselfinder' }} VfShip */
/** @typedef {{ ships: VfShip[], count: number, fetchedAt: number, source: 'vesselfinder', error?: string }} VfResult */

/**
 * Merge decoded MP2 (identified) + SFL (position-only) sets into one normalised
 * VesselFinder ship list. MP2 is the primary set (real MMSI + name); SFL adds
 * only position-only blips that fall OUTSIDE every MP2 vessel's ~0.1° (~11 km)
 * proximity cell — the identified MP2 entry is always preferred on overlap.
 *
 * Pure (no I/O, no module state) so it is shared by both the global snapshot
 * fetch ({@link doFetch}) and the on-demand viewport fetch, and is unit-testable
 * against the captured binary fixtures without touching the network.
 *
 * @param {Array<{mmsi:string,name:string,lat:number,lon:number,sog:number,cog:number,shipType:string}>} mp2Raw
 *   Decoded MP2 records (from {@link decodeMp2}).
 * @param {Array<{lat:number,lon:number,sog:number,cog:number,shipType:string}>} sflRaw
 *   Decoded SFL records (from {@link decodeSfl}).
 * @returns {{ ships: VfShip[], sflGapFills: number }}
 *   `ships` is the merged set (MP2 first, then accepted SFL gap-fills, each
 *   keyed `vf_sfl_<n>`); `sflGapFills` is the count of SFL blips that survived
 *   the proximity dedup.
 */
export function mergeVesselFinderSets(mp2Raw, sflRaw) {
  // Build a ~0.1° grid of MP2 positions for proximity dedup.
  const mp2Grid = new Set();
  for (const s of mp2Raw) {
    mp2Grid.add(`${Math.round(s.lat * PROX)},${Math.round(s.lon * PROX)}`);
  }

  // MP2 ships (have real MMSI) — the primary, identified set.
  const ships = mp2Raw.map((s) => ({
    mmsi: s.mmsi,
    name: s.name,
    lat: s.lat,
    lon: s.lon,
    sog: s.sog,
    cog: s.cog,
    shipType: s.shipType,
    source: 'vesselfinder',
  }));

  // SFL ships that don't coincide with any MP2 vessel become gap-fill blips.
  let sflGapFills = 0;
  for (const s of sflRaw) {
    const key = `${Math.round(s.lat * PROX)},${Math.round(s.lon * PROX)}`;
    if (mp2Grid.has(key)) continue;
    ships.push({
      mmsi: `vf_sfl_${sflGapFills++}`,
      name: '',
      lat: s.lat,
      lon: s.lon,
      sog: s.sog,
      cog: s.cog,
      shipType: s.shipType,
      source: 'vesselfinder',
    });
  }

  return { ships, sflGapFills };
}

/** @type {VfResult | null} */
let vfCache = null;
let vfCacheTime = 0;
/** Pending fetch promise — coalesces concurrent callers (route + collector). */
let vfFetchPromise = null;

/**
 * HTTPS GET via node:https (IPv4-forced, timeout-guarded). Mirrors the proxy's
 * other upstream fetch helpers and returns the raw response.
 *
 * @param {string} url
 * @param {Record<string, string>} headers
 * @returns {Promise<{statusCode: number, headers: object, body: Buffer}>}
 */
function httpsGet(url, headers) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers, timeout: VF_TIMEOUT_MS, family: 4 }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        statusCode: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error(`VF GET timeout after ${VF_TIMEOUT_MS}ms: ${url}`)));
  });
}

/**
 * Decompress a gzip-encoded Buffer if the response indicated it.
 *
 * @param {Buffer} body
 * @param {object} headers - Node.js http.IncomingMessage headers
 * @returns {Buffer}
 */
function maybeDecompress(body, headers) {
  const enc = (headers['content-encoding'] || '').toLowerCase();
  if (enc === 'gzip' || enc === 'x-gzip') {
    return Buffer.from(gunzipSync(body));
  }
  return body;
}

/**
 * Fetch both VF endpoints, decode, and merge into a normalised ship list.
 * Writes the module cache and NEVER throws — on any error it returns
 * `{ ships: [], error }` (briefly cached) so callers always get a usable value.
 *
 * @returns {Promise<VfResult>}
 */
async function doFetch() {
  const fetchedAt = Date.now();
  try {
    // Fetch both endpoints in parallel.
    const [sflResp, mp2Resp] = await Promise.all([
      httpsGet(VF_SFL_URL, VF_FETCH_HEADERS),
      httpsGet(VF_MP2_URL, VF_FETCH_HEADERS),
    ]);

    if (sflResp.statusCode < 200 || sflResp.statusCode >= 300) {
      throw new Error(`VF SFL HTTP ${sflResp.statusCode}`);
    }
    if (mp2Resp.statusCode < 200 || mp2Resp.statusCode >= 300) {
      throw new Error(`VF MP2 HTTP ${mp2Resp.statusCode}`);
    }

    const sflBuf = maybeDecompress(sflResp.body, sflResp.headers);
    const mp2Buf = maybeDecompress(mp2Resp.body, mp2Resp.headers);

    const sflRaw = decodeSfl(sflBuf);
    const mp2Raw = decodeMp2(mp2Buf);

    if (sflRaw.length === 0 && mp2Raw.length === 0) {
      const err = 'VF: both decoders returned 0 ships (possible format change)';
      console.warn('[vf]', err);
      const result = { ships: [], count: 0, fetchedAt, source: 'vesselfinder', error: err };
      vfCache = result;
      vfCacheTime = fetchedAt;
      return result;
    }

    // Merge MP2 (primary, identified) + SFL (position-only gap-fill) via the
    // shared proximity-dedup helper — same merge the viewport path uses.
    const { ships, sflGapFills } = mergeVesselFinderSets(mp2Raw, sflRaw);

    console.info(
      `[vf] fetched mp2=${mp2Raw.length} sfl=${sflRaw.length} ` +
      `merged=${ships.length} (${sflGapFills} sfl gap-fills)`,
    );

    const result = { ships, count: ships.length, fetchedAt, source: 'vesselfinder' };
    vfCache = result;
    vfCacheTime = fetchedAt;
    return result;
  } catch (err) {
    console.warn('[vf] fetch/decode error:', err.message);
    const result = {
      ships: [],
      count: 0,
      fetchedAt,
      source: 'vesselfinder',
      error: err.message,
    };
    // Cache the error result briefly to avoid hammering VF on repeated polls
    // while the upstream is unhealthy.
    vfCache = result;
    vfCacheTime = fetchedAt - VF_CACHE_TTL_MS + VF_ERROR_CACHE_TTL_MS;
    return result;
  }
}

/**
 * Start (or join) the shared in-flight fetch. The promise is cleared when it
 * settles so the next caller after the cache expires triggers a fresh fetch.
 *
 * @returns {Promise<VfResult>}
 */
function fetchOnce() {
  if (vfFetchPromise) return vfFetchPromise;
  vfFetchPromise = doFetch().finally(() => {
    vfFetchPromise = null;
  });
  return vfFetchPromise;
}

/**
 * Read-through cache accessor used by the `/api/ships/vesselfinder` HTTP route.
 * Returns the cached snapshot when it is younger than {@link VF_CACHE_TTL_MS};
 * otherwise triggers (and coalesces onto) a single upstream fetch. Never throws.
 *
 * @returns {Promise<VfResult>}
 */
export async function getVesselFinderData() {
  const now = Date.now();
  if (vfCache !== null && now - vfCacheTime < VF_CACHE_TTL_MS) return vfCache;
  return fetchOnce();
}

/**
 * Force a fresh upstream fetch and prime the shared cache. Used by the
 * always-on collector each cycle. Coalesces onto any in-flight route fetch so
 * the collector and route never double-fetch. Never throws.
 *
 * @returns {Promise<VfResult>}
 */
export async function refreshVesselFinderData() {
  return fetchOnce();
}

/**
 * Reset the module cache. Test-only helper so unit tests start from a clean
 * slate without reaching the network.
 */
export function __resetVesselFinderCacheForTest() {
  vfCache = null;
  vfCacheTime = 0;
  vfFetchPromise = null;
}

// ===========================================================================
// On-demand viewport fetch — higher-zoom, per-region (ADDITIVE)
// ===========================================================================
//
// The always-on collector pulls ONE global zoom=2 snapshot — broad coverage but
// sparse, so zooming into a region reveals no more vessels. This section adds an
// on-demand fetch for a requested bbox at an appropriate HIGHER zoom (a tighter
// bbox + higher zoom makes VF return MORE vessels for that region), so the
// frontend can request denser vessels for the current view.
//
// It reuses the existing fetch headers (VF_FETCH_HEADERS), HTTPS helper
// (httpsGet), gzip handling (maybeDecompress), decoders, and the shared
// MP2+SFL merge (mergeVesselFinderSets) — and stays a POLITE CLIENT to the
// unofficial endpoint via: a per-region cache (quantized bbox+zoom key, short
// TTL), a global min-interval throttle between upstream calls, a max-concurrent
// cap, and per-key in-flight coalescing. On upstream error/throttle it serves
// the last good cached region (if any) or an empty set — it NEVER throws.

/** Degrees → VesselFinder integer bbox units (same 600 000 scale as positions). */
export const VF_COORD_SCALE = 600_000;

/** VesselFinder public-API base (host + path prefix) for the binary endpoints. */
const VF_API_BASE = 'https://www.vesselfinder.com/api/pub';

/**
 * Viewport zoom clamp. The always-on global snapshot uses zoom=2; a viewport
 * request is by definition zoomed-in, so we floor at 3 (denser than global) and
 * cap at 12 to stay polite (a tiny bbox at very high zoom would over-fetch).
 */
export const VF_VIEWPORT_ZOOM_MIN = 3;
export const VF_VIEWPORT_ZOOM_MAX = 12;

/**
 * Per-region cache TTL. Pan/zoom that quantizes to the same cell within this
 * window reuses the cached fetch instead of hitting upstream (30–60 s band).
 */
export const VF_VIEWPORT_CACHE_TTL_MS = 45_000;

/** Min wall-clock interval between upstream viewport fetches (global throttle). */
export const VF_VIEWPORT_MIN_UPSTREAM_INTERVAL_MS = 1_000;

/** Max concurrent in-flight upstream viewport fetches. */
export const VF_VIEWPORT_MAX_CONCURRENT = 3;

/** Max distinct cached regions retained (oldest-by-time evicted beyond this). */
export const VF_VIEWPORT_CACHE_MAX_ENTRIES = 64;

/** @typedef {{ minLon:number, minLat:number, maxLon:number, maxLat:number }} VpBbox */
/** @typedef {{ ships: VfShip[], count: number, bbox: VpBbox, zoom: number, fetchedAt: number, source: 'vesselfinder', cached?: boolean, throttled?: boolean, error?: string }} VfViewportResult */

/**
 * Parse the `bbox=minLon,minLat,maxLon,maxLat` (degrees) query value into a
 * validated bbox object. `minLon > maxLon` is allowed (antimeridian crossing).
 * Throws an `Error` with a descriptive message on malformed input so the route
 * can answer 400.
 *
 * @param {string} raw - Comma-separated `minLon,minLat,maxLon,maxLat`
 * @returns {VpBbox}
 */
export function parseViewportBbox(raw) {
  const parts = String(raw ?? '').split(',').map((p) => p.trim());
  if (parts.length !== 4) {
    throw new Error('bbox must be "minLon,minLat,maxLon,maxLat"');
  }
  const [minLon, minLat, maxLon, maxLat] = parts.map(Number);
  if (![minLon, minLat, maxLon, maxLat].every(Number.isFinite)) {
    throw new Error('bbox values must be finite numbers');
  }
  if (minLat < -90 || maxLat > 90 || minLat >= maxLat) {
    throw new Error('invalid latitude range: require -90 <= minLat < maxLat <= 90');
  }
  if (minLon < -180 || minLon > 180 || maxLon < -180 || maxLon > 180) {
    throw new Error('invalid longitude range: values must be in [-180, 180]');
  }
  return { minLon, minLat, maxLon, maxLat };
}

/**
 * Clamp/normalise a zoom value to the polite viewport range, truncating to an
 * integer. Non-finite input falls back to {@link VF_VIEWPORT_ZOOM_MIN}.
 *
 * @param {number} zoom
 * @returns {number} integer in [VF_VIEWPORT_ZOOM_MIN, VF_VIEWPORT_ZOOM_MAX]
 */
export function clampViewportZoom(zoom) {
  if (!Number.isFinite(zoom)) return VF_VIEWPORT_ZOOM_MIN;
  return Math.min(VF_VIEWPORT_ZOOM_MAX, Math.max(VF_VIEWPORT_ZOOM_MIN, Math.trunc(zoom)));
}

/**
 * Derive a slippy-map-style zoom from a bbox's angular span. Each integer zoom
 * step roughly halves the visible span: `z ≈ log2(360 / lonSpan)` for longitude
 * and `log2(180 / latSpan)` for latitude. The smaller (more zoomed-out) per-axis
 * value wins so the whole bbox fits, then the result is clamped to the polite
 * viewport range. Longitude spans wrap correctly across the antimeridian.
 *
 * @param {VpBbox} bbox
 * @returns {number} integer zoom in [VF_VIEWPORT_ZOOM_MIN, VF_VIEWPORT_ZOOM_MAX]
 */
export function deriveZoomFromBbox(bbox) {
  let lonSpan = bbox.maxLon - bbox.minLon;
  if (lonSpan <= 0) lonSpan += 360; // antimeridian wrap / degenerate
  lonSpan = Math.max(lonSpan, 1e-6);
  const latSpan = Math.max(bbox.maxLat - bbox.minLat, 1e-6);
  const zoomLon = Math.log2(360 / lonSpan);
  const zoomLat = Math.log2(180 / latSpan);
  return clampViewportZoom(Math.floor(Math.min(zoomLon, zoomLat)));
}

/**
 * Resolve the effective zoom for a viewport request: an explicit caller-supplied
 * zoom is honoured (clamped); otherwise it is derived from the bbox span.
 *
 * @param {VpBbox} bbox
 * @param {number|null|undefined} requestedZoom
 * @returns {number}
 */
export function resolveViewportZoom(bbox, requestedZoom) {
  if (requestedZoom != null && Number.isFinite(requestedZoom)) {
    return clampViewportZoom(requestedZoom);
  }
  return deriveZoomFromBbox(bbox);
}

/**
 * Build the quantized per-region cache key. Each bbox edge is snapped to the
 * zoom's tile grid (tile width = 360 / 2^zoom degrees), with longitude offset by
 * +180 and latitude by +90 so the snapped indices are non-negative integers.
 * Two viewports at the same zoom whose edges snap to the same grid cells share a
 * cache entry — so small pans/zooms within a tile reuse a recent fetch.
 *
 * @param {VpBbox} bbox
 * @param {number} zoom
 * @returns {string}
 */
export function quantizeViewportKey(bbox, zoom) {
  const step = 360 / Math.pow(2, zoom);
  const ix = (lon) => Math.round((lon + 180) / step);
  const iy = (lat) => Math.round((lat + 90) / step);
  return `z${zoom}:${ix(bbox.minLon)},${iy(bbox.minLat)},${ix(bbox.maxLon)},${iy(bbox.maxLat)}`;
}

/**
 * Convert a degrees bbox into VesselFinder's integer bbox string
 * (`minLon,minLat,maxLon,maxLat`, each × {@link VF_COORD_SCALE}) — the same
 * 600 000 scale the position decoders use.
 *
 * @param {VpBbox} bbox
 * @returns {string}
 */
export function bboxToVfParam(bbox) {
  const s = (deg) => Math.round(deg * VF_COORD_SCALE);
  return `${s(bbox.minLon)},${s(bbox.minLat)},${s(bbox.maxLon)},${s(bbox.maxLat)}`;
}

/**
 * Map merged VesselFinder ships (from {@link mergeVesselFinderSets}) onto the
 * same wire shape the global `/api/ships/global` feed emits, so the frontend can
 * merge viewport vessels straight into its in-view ship set. VF carries no true
 * heading or nav-status, so heading falls back to COG and navStatus to 15
 * ('not defined') — matching how the VesselFinder collector normalises entries.
 * Coordinates/kinematics are rounded exactly as the global feed rounds them.
 *
 * @param {VfShip[]} mergedShips
 * @param {number} fetchedAt - Unix-ms fetch time, used as each ship's lastUpdate
 * @returns {Array<object>}
 */
export function normalizeViewportShips(mergedShips, fetchedAt) {
  return mergedShips.map((s) => ({
    mmsi: s.mmsi,
    name: s.name || '',
    lat: Math.round(s.lat * 1e5) / 1e5,
    lon: Math.round(s.lon * 1e5) / 1e5,
    sog: Math.round((s.sog ?? 0) * 10) / 10,
    cog: Math.round((s.cog ?? 0) * 10) / 10,
    heading: Math.round((s.cog ?? 0) * 10) / 10, // VF has no true heading → COG
    navStatus: 15, // VF carries no nav-status → 15 ('not defined')
    shipType: s.shipType,
    source: 'vesselfinder',
    lastUpdate: fetchedAt,
  }));
}

/**
 * Build a viewport endpoint URL. MP2 takes the extra `&mmsi=0&mcbe=1` params the
 * identified-vessel endpoint expects (mirrors {@link VF_MP2_URL}).
 *
 * @param {'sfl'|'mp2'} kind
 * @param {string} vfBbox - Integer bbox string from {@link bboxToVfParam}
 * @param {number} zoom
 * @returns {string}
 */
function buildViewportUrl(kind, vfBbox, zoom) {
  const url = `${VF_API_BASE}/${kind}?bbox=${vfBbox}&zoom=${zoom}`;
  return kind === 'mp2' ? `${url}&mmsi=0&mcbe=1` : url;
}

/**
 * Real upstream viewport fetch: SFL + MP2 for `bbox` at `zoom`, decoded, merged
 * (MP2 primary + SFL gap-fill), and normalised to the global-feed ship shape.
 * Throws on non-2xx / decode-empty so the orchestrator applies the fallback.
 *
 * @param {VpBbox} bbox
 * @param {number} zoom
 * @param {number} fetchedAt
 * @returns {Promise<Array<object>>}
 */
async function defaultViewportUpstreamFetch(bbox, zoom, fetchedAt) {
  const vfBbox = bboxToVfParam(bbox);
  const [sflResp, mp2Resp] = await Promise.all([
    httpsGet(buildViewportUrl('sfl', vfBbox, zoom), VF_FETCH_HEADERS),
    httpsGet(buildViewportUrl('mp2', vfBbox, zoom), VF_FETCH_HEADERS),
  ]);

  if (sflResp.statusCode < 200 || sflResp.statusCode >= 300) {
    throw new Error(`VF SFL HTTP ${sflResp.statusCode}`);
  }
  if (mp2Resp.statusCode < 200 || mp2Resp.statusCode >= 300) {
    throw new Error(`VF MP2 HTTP ${mp2Resp.statusCode}`);
  }

  const sflRaw = decodeSfl(maybeDecompress(sflResp.body, sflResp.headers));
  const mp2Raw = decodeMp2(maybeDecompress(mp2Resp.body, mp2Resp.headers));
  if (sflRaw.length === 0 && mp2Raw.length === 0) {
    throw new Error('VF viewport: both decoders returned 0 ships (possible format change)');
  }

  const { ships } = mergeVesselFinderSets(mp2Raw, sflRaw);
  return normalizeViewportShips(ships, fetchedAt);
}

/** Overridable upstream-fetch impl — replaced by tests to avoid the network. */
let viewportUpstreamFetch = defaultViewportUpstreamFetch;

/** @type {Map<string, { result: VfViewportResult, time: number }>} */
const vpCache = new Map();
/** Per-key in-flight promises — coalesces concurrent identical requests. */
const vpInflight = new Map();
/** Unix-ms start of the most recent upstream viewport fetch (min-interval gate). */
let vpLastUpstreamStart = 0;
/** Count of in-flight upstream viewport fetches (max-concurrent gate). */
let vpConcurrent = 0;

/**
 * Build an empty viewport result (never-throw fallback when nothing is cached).
 *
 * @param {VpBbox} bbox
 * @param {number} zoom
 * @param {number} fetchedAt
 * @param {string} [error]
 * @returns {VfViewportResult}
 */
function emptyViewportResult(bbox, zoom, fetchedAt, error) {
  return {
    ships: [],
    count: 0,
    bbox,
    zoom,
    fetchedAt,
    source: 'vesselfinder',
    ...(error ? { error } : {}),
  };
}

/** Evict oldest-by-time cached regions until within VF_VIEWPORT_CACHE_MAX_ENTRIES. */
function pruneViewportCache() {
  if (vpCache.size <= VF_VIEWPORT_CACHE_MAX_ENTRIES) return;
  const entries = [...vpCache.entries()].sort((a, b) => a[1].time - b[1].time);
  const toEvict = vpCache.size - VF_VIEWPORT_CACHE_MAX_ENTRIES;
  for (let i = 0; i < toEvict; i++) vpCache.delete(entries[i][0]);
}

/**
 * On-demand viewport accessor for the `/api/ships/vesselfinder/viewport` route.
 *
 * Resolves an appropriate zoom (explicit or bbox-derived), then applies the
 * polite-client pipeline:
 *   1. Fresh per-region cache hit (quantized bbox+zoom, < TTL) → served as-is.
 *   2. Identical in-flight fetch → coalesced (await the same promise).
 *   3. Politeness gate (within min-interval since the last upstream call, OR at
 *      the max-concurrent cap) → serve the last good cached region for this key
 *      if present, else an empty set; NEVER fetch.
 *   4. Otherwise fetch upstream; on success cache + return; on error serve the
 *      last good cached region for this key if present, else empty.
 *
 * Never throws.
 *
 * @param {VpBbox} bbox
 * @param {number|null} [requestedZoom]
 * @returns {Promise<VfViewportResult>}
 */
export async function getVesselFinderViewport(bbox, requestedZoom = null) {
  const zoom = resolveViewportZoom(bbox, requestedZoom);
  const key = quantizeViewportKey(bbox, zoom);
  const now = Date.now();

  // 1. Fresh per-region cache hit.
  const cached = vpCache.get(key);
  if (cached && now - cached.time < VF_VIEWPORT_CACHE_TTL_MS) {
    return { ...cached.result, bbox, zoom, cached: true };
  }

  // 2. Coalesce an identical in-flight fetch.
  const inflight = vpInflight.get(key);
  if (inflight) return inflight;

  // 3. Politeness gate — min-interval throttle + max-concurrent cap.
  const withinMinInterval =
    now - vpLastUpstreamStart < VF_VIEWPORT_MIN_UPSTREAM_INTERVAL_MS;
  if (withinMinInterval || vpConcurrent >= VF_VIEWPORT_MAX_CONCURRENT) {
    if (cached) return { ...cached.result, bbox, zoom, cached: true, throttled: true };
    return { ...emptyViewportResult(bbox, zoom, now), throttled: true };
  }

  // 4. Fetch upstream (coalesced by key, counted for max-concurrent).
  vpLastUpstreamStart = now;
  vpConcurrent += 1;
  const promise = (async () => {
    const fetchedAt = Date.now();
    try {
      const ships = await viewportUpstreamFetch(bbox, zoom, fetchedAt);
      const result = {
        ships,
        count: ships.length,
        bbox,
        zoom,
        fetchedAt,
        source: 'vesselfinder',
      };
      vpCache.set(key, { result, time: fetchedAt });
      pruneViewportCache();
      return result;
    } catch (err) {
      console.warn('[vf:viewport] fetch error:', err.message);
      const stale = vpCache.get(key);
      if (stale) return { ...stale.result, bbox, zoom, cached: true, error: err.message };
      return emptyViewportResult(bbox, zoom, fetchedAt, err.message);
    } finally {
      vpConcurrent -= 1;
      vpInflight.delete(key);
    }
  })();
  vpInflight.set(key, promise);
  return promise;
}

/**
 * Override the upstream viewport fetch implementation. Test-only seam so unit
 * tests can exercise the cache / throttle / fallback orchestration without the
 * network. Pass no argument (or null) to restore the real implementation.
 *
 * @param {((bbox: VpBbox, zoom: number, fetchedAt: number) => Promise<Array<object>>) | null} [fn]
 */
export function __setViewportUpstreamFetchForTest(fn) {
  viewportUpstreamFetch = fn ?? defaultViewportUpstreamFetch;
}

/**
 * Reset the viewport cache + rate-limit state (and restore the real upstream
 * fetch). Test-only helper so each test starts from a clean slate.
 */
export function __resetVesselFinderViewportCacheForTest() {
  vpCache.clear();
  vpInflight.clear();
  vpLastUpstreamStart = 0;
  vpConcurrent = 0;
  viewportUpstreamFetch = defaultViewportUpstreamFetch;
}
