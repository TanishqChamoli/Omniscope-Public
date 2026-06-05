// proxy/server.mjs
// Node 20+ HTTP backend for Omniscope.
// Run with: node proxy/server.mjs (default port 8787)
//
// Responsibilities:
//   1. Flight data backend — owns a Postgres store of flight snapshots, runs a
//      continuous collector against adsb.lol, and serves /api/flights/* from it.
//   2. CORS proxy — forwards a few CORS-blocked upstreams the frontend still
//      calls directly:
//        /api/gpsjam/* -> https://gpsjam.org/data/
//        /api/faa/*    -> https://tfr.faa.gov/tfrapi/
//        /api/cables/* -> https://www.submarinecablemap.com/api/v3/

import http, { createServer } from 'node:http';
import https from 'node:https';
import { setDefaultResultOrder } from 'node:dns';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { gzip as zlibGzip } from 'node:zlib';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { WebSocketServer, WebSocket as WS } from 'ws';
import { unzipSync } from 'fflate';

import { createPool, connectWithRetry, bootstrapSchema } from './db/pool.mjs';
import { createFlightCollector, getLiveAircraft } from './db/collector.mjs';
import { createJammingCollector, JAMMING_COLLECTOR_NAME } from './db/jammingCollector.mjs';
import { createGdeltCollector } from './db/gdeltCollector.mjs';
import { createAsamCollector } from './db/asamCollector.mjs';
import { createLiveuamapCollector } from './db/liveuamapCollector.mjs';
import { createVesselfinderCollector } from './db/vesselfinderCollector.mjs';
import {
  createRollupForwardCollector,
  createRollupBackfillCollector,
  isBackfillComplete,
  ROLLUP_BACKFILL_NAME,
} from './db/rollupBackfill.mjs';
import { ROLLUP_RETENTION_HOURS } from './db/rollupConfig.mjs';
import { HISTORY_RETENTION_DAYS } from './config.mjs';
import {
  createShipsCollector,
  getShipCache,
  computeShipType,
  getShipsStatus,
  SHIPS_COLLECTOR_NAME,
} from './db/shipsCollector.mjs';
import {
  setRegistryPool,
  loadConfigFromDb,
  startAllCollectors,
  deregisterCollector,
  listCollectorStates,
  getCollectorState,
  pauseCollector,
  resumeCollector,
  setCollectorInterval,
  getAdminDbStats,
} from './db/registry.mjs';
import {
  getStateAt,
  getHistory,
  getTrails,
  getDownsampledTrails,
  getDbStats,
  getLatestJammingWindows,
  rowsToAircraftResponse,
  getShipHistory,
  getShipStateAt,
  getFlightWindow,
  getShipWindow,
  getShipDownsampledTrails,
  parseBboxParams,
  pointInBbox,
  parseTimeParam,
  effectiveBucketSec,
  getTfrActive,
  getTfrWindow,
  tfrRowToWire,
} from './db/queries.mjs';
import { haversineMeters } from './db/geo.mjs';
import { registerEventsRoutes } from './eventsRoutes.mjs';
import {
  getVesselFinderData,
  getVesselFinderViewport,
  parseViewportBbox,
} from './vesselfinderSource.mjs';
import { getLaunchesData, createLaunchesCollector, LAUNCHES_CACHE_TTL_MS } from './launches.mjs';
import { getCyclonesData, createCyclonesCollector, CYCLONES_CACHE_TTL_MS } from './cyclones.mjs';
import { getAirspaceData, createAirspaceCollector, AIRSPACE_CACHE_TTL_MS } from './airspace.mjs';
import { createTfrCollector, TFR_POLL_INTERVAL_MS } from './tfr.mjs';
import { getSanctionsData, refreshSanctionsData, SANCTIONS_CACHE_TTL_MS } from './sanctions.mjs';
import { getPortsData, refreshPortsData, PORTS_CACHE_TTL_MS } from './ports.mjs';
import { getMilitaryBasesData, refreshMilitaryBasesData, setMilitaryBasesPool, hydrateMilitaryBasesFromDb, persistMilitaryBasesIfWarm, MILITARY_BASES_CACHE_TTL_MS } from './militaryBases.mjs';
import {
  createLightningRelay,
  getRecentStrikes,
  getLightningStatus,
  LIGHTNING_WINDOW_MS,
} from './lightningRelay.mjs';
import { checkRateLimit, isRateLimitedPath } from './rateLimit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Force IPv4 first — undici (Node fetch) sometimes prefers IPv6 unreachable routes
setDefaultResultOrder('ipv4first');

const PORT = process.env.PROXY_PORT ?? 8787;
const HOST = process.env.PROXY_HOST ?? '0.0.0.0';

const UPSTREAM_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const UPSTREAM_TIMEOUT_MS = 30_000;

// Upstream the flight collector polls for the full global aircraft set.
const ADSB_LOL_GLOBAL_URL = 'https://api.adsb.lol/v2/point/0/0/10000';

// Caps the /api/flights/history lookback window to the configured history
// retention (HISTORY_RETENTION_DAYS, default 1 day) — there is no data older
// than what the collectors retain.
const MAX_HISTORY_MINUTES = HISTORY_RETENTION_DAYS * 24 * 60;

const ROUTES = {
  '/api/gpsjam/': 'https://gpsjam.org/data/',
  '/api/faa/': 'https://tfr.faa.gov/tfrapi/',
  '/api/cables/': 'https://www.submarinecablemap.com/api/v3/',
};

// ---------------------------------------------------------------------------
// Structured HTTP access log (no deps — hand-rolled)
// ---------------------------------------------------------------------------

/** Query-param names whose values are redacted from access-log output. */
const REDACT_PARAMS = new Set([
  'key', 'apikey', 'api_key', 'password', 'passwd',
  'token', 'secret', 'access_token',
]);

/**
 * Return the request path with sensitive query-string values replaced by
 * "[redacted]".  The path component is never modified.
 *
 * @param {URL} parsedUrl
 * @returns {string}
 */
function redactPath(parsedUrl) {
  if (!parsedUrl.search) return parsedUrl.pathname;
  const params = new URLSearchParams(parsedUrl.search);
  let hadSecrets = false;
  for (const key of params.keys()) {
    if (REDACT_PARAMS.has(key.toLowerCase())) {
      params.set(key, '[redacted]');
      hadSecrets = true;
    }
  }
  return hadSecrets
    ? parsedUrl.pathname + '?' + params.toString()
    : parsedUrl.pathname + parsedUrl.search;
}

// ---------------------------------------------------------------------------
// Deep health-check helpers
// ---------------------------------------------------------------------------

/**
 * Ping the DB pool with SELECT 1, 2-second timeout.
 * Returns `{ok:true}` or `{ok:false, error: string}`.
 *
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
async function checkDbPing() {
  if (!pool) return { ok: false, error: 'pool not initialized' };
  let client;
  try {
    client = await Promise.race([
      pool.connect(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('connect timeout')), 2_000),
      ),
    ]);
    await client.query('SELECT 1');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    try { client?.release(); } catch { /* already released or broken */ }
  }
}

/**
 * Check in-memory collector states for staleness (> 3× their interval since
 * last success).  Disabled collectors are skipped; collectors that have never
 * succeeded are reported as stale only if they have been running long enough
 * that they should have succeeded (> 3× intervalMs since process start).
 *
 * Uses in-memory state (mirrors the `collectors` DB table) — no extra query.
 *
 * @returns {Array<{name:string, enabled:boolean, lastSuccessAt:string|null, stale:boolean, intervalMs:number}>}
 */
function checkCollectors() {
  const now = Date.now();
  return listCollectorStates().map((s) => {
    let stale = false;
    if (s.enabled) {
      if (s.lastSuccessAt) {
        stale = (now - new Date(s.lastSuccessAt).getTime()) > s.intervalMs * 3;
      } else if (s.running) {
        // Never succeeded yet — only flag stale once 3 intervals have elapsed
        // since the process started (give it time on first boot).
        stale = (now - PROCESS_START_MS) > s.intervalMs * 3;
      }
    }
    return {
      name: s.name,
      enabled: s.enabled,
      intervalMs: s.intervalMs,
      lastSuccessAt: s.lastSuccessAt ?? null,
      stale,
    };
  });
}

/** Unix-ms timestamp of process start — used by the stale-collector watchdog. */
const PROCESS_START_MS = Date.now();

// ---------------------------------------------------------------------------
// McCants classified TLE cache
// ---------------------------------------------------------------------------

const MCCANTS_ZIP_URL = 'https://www.mmccants.org/tles/classfd.zip';
const MCCANTS_CACHE_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

/** @type {string | null} */
let mccantsCachedTle = null;
let mccantsCacheTime = 0;

/**
 * Fetch classfd.zip from McCants, unzip it in-memory, and return the raw TLE text.
 * Results are cached for MCCANTS_CACHE_TTL_MS; on upstream failure the stale
 * cache is served (if available) so the rest of the app keeps working.
 *
 * @returns {Promise<string>} Raw TLE text (3-line format)
 */
async function fetchMcCantsClassfd() {
  const now = Date.now();
  if (mccantsCachedTle !== null && (now - mccantsCacheTime) < MCCANTS_CACHE_TTL_MS) {
    return mccantsCachedTle;
  }

  let resp;
  try {
    resp = await httpsGet(MCCANTS_ZIP_URL, { 'User-Agent': UPSTREAM_USER_AGENT });
  } catch (err) {
    console.warn('[mccants] fetch failed:', err.message);
    if (mccantsCachedTle !== null) {
      console.warn('[mccants] serving stale cache after fetch error');
      return mccantsCachedTle;
    }
    throw err;
  }

  if (resp.statusCode < 200 || resp.statusCode >= 300) {
    const msg = `McCants returned HTTP ${resp.statusCode}`;
    console.warn('[mccants]', msg);
    if (mccantsCachedTle !== null) {
      console.warn('[mccants] serving stale cache after non-2xx response');
      return mccantsCachedTle;
    }
    throw new Error(msg);
  }

  let tleText;
  try {
    const files = unzipSync(resp.body);
    const tleKey = Object.keys(files).find((k) => k.endsWith('.tle')) ?? Object.keys(files)[0];
    if (!tleKey) throw new Error('No files found in classfd.zip');
    tleText = new TextDecoder('utf-8').decode(files[tleKey]);
  } catch (err) {
    console.warn('[mccants] unzip/decode failed:', err.message);
    if (mccantsCachedTle !== null) {
      console.warn('[mccants] serving stale cache after unzip error');
      return mccantsCachedTle;
    }
    throw err;
  }

  mccantsCachedTle = tleText;
  mccantsCacheTime = now;
  console.info(`[mccants] refreshed cache — ${tleText.length} bytes`);
  return tleText;
}

// ---------------------------------------------------------------------------
// Admin dashboard config
// ---------------------------------------------------------------------------

// Basic-auth credentials gating ALL /admin/* routes.
// Override ADMIN_USERNAME / ADMIN_PASSWORD in .env before public deployment.
// Falls back to admin/admin when unset (safe for local dev) and logs a warning.
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin';

// Internal pgweb sidecar (no host port published). Reached over the compose
// network; /admin/db/* reverse-proxies here.
const PGWEB_HOST = process.env.PGWEB_HOST || 'pgweb';
const PGWEB_PORT = Number(process.env.PGWEB_PORT || 8081);

const ADMIN_DIR = path.join(__dirname, 'admin');

// Static dashboard assets, served only to authenticated admins.
const ADMIN_STATIC = {
  '/admin/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/admin/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/admin/admin.css': { file: 'admin.css', type: 'text/css; charset=utf-8' },
  '/admin/admin.js': { file: 'admin.js', type: 'application/javascript; charset=utf-8' },
};

// ---------------------------------------------------------------------------
// Database + collector wiring
// ---------------------------------------------------------------------------

let pool = null;
let dbReady = false;
let flightCollector = null;
let jammingCollector = null;
let shipsCollector = null;
let gdeltCollector = null;
let asamCollector = null;
let liveuamapCollector = null;
let vesselfinderCollector = null;
let launchesCollector = null;
let cyclonesCollector = null;
let airspaceCollector = null;
let tfrCollector = null;
let rollupForwardCollector = null;
let rollupBackfillCollector = null;
let lightningRelay = null;

/**
 * Fetch and parse the full adsb.lol global aircraft set for the collector.
 * Reuses the node:https path (more reliable than fetch on IPv6/TLS-quirky hosts).
 *
 * @returns {Promise<object>} Parsed adsb.lol `/v2` JSON payload
 * @throws {Error} On non-2xx upstream status or JSON parse failure
 */
async function fetchGlobalAircraft() {
  const upstream = await httpsGet(ADSB_LOL_GLOBAL_URL, upstreamHeaders('/api/flights/'));
  if (upstream.statusCode < 200 || upstream.statusCode >= 300) {
    throw new Error(`adsb.lol HTTP ${upstream.statusCode}`);
  }
  return JSON.parse(upstream.body.toString('utf8'));
}

/**
 * Connect to Postgres (with retry), bootstrap the schema, and start the
 * collector. Non-fatal: if the DB never comes up the proxy still serves
 * /health and the remaining CORS proxy routes; /api/flights/* returns 503.
 */
async function initDatabase() {
  pool = createPool();
  pool.on('error', (err) => console.error('[db] idle client error:', err.message));
  try {
    await connectWithRetry(pool);
    await bootstrapSchema(pool);
    dbReady = true;
    setRegistryPool(pool);
    // Military Bases durable cache: wire the pool, then re-hydrate the in-memory
    // cache from the persisted snapshot so a single past Overpass success keeps
    // the layer populated across restarts. persistMilitaryBasesIfWarm covers the
    // startup race where the DB-independent warm fetch (kicked off below in the
    // listen callback) already succeeded before the pool was set. All no-throw.
    setMilitaryBasesPool(pool);
    await hydrateMilitaryBasesFromDb(pool);
    await persistMilitaryBasesIfWarm(pool);
    // Register the flight collector (also starts its independent TTL cleanup),
    // load persisted enabled/interval config, then start enabled collectors.
    flightCollector = createFlightCollector(pool, fetchGlobalAircraft);
    jammingCollector = createJammingCollector(pool);
    // Ships collector opens one always-on AIS WebSocket, populates shipCache,
    // and registers a 30s DB-write poll. Starts immediately regardless of
    // whether a browser client is connected — this is what prevents the
    // "starts at 49 on reload" problem.
    shipsCollector = createShipsCollector(pool, AISSTREAM_API_KEY);
    // GDELT events collector: polls the GDELT 15-min raw CSV every 7 minutes,
    // filters to geolocated conflict events, and upserts new rows (deduped on
    // GLOBALEVENTID). Serves /api/events/gdelt from gdelt_events.
    gdeltCollector = createGdeltCollector(pool);
    // ASAM maritime-piracy collector: every 6h it fetches the NGA MSI ASAM feed
    // (Anti-Shipping Activity Messages) and writes each incident DIRECTLY into the
    // unified `events` store (source='asam', deduped on the ASAM reference), so
    // piracy replays through /api/events/window across the 5-day scrubber. No
    // dedicated table + no TTL timer of its own — the gdelt collector's hourly
    // events-store prune already covers 'asam'.
    asamCollector = createAsamCollector(pool);
    // Liveuamap conflict-news collector: every 12 min it scrapes the embedded
    // base64 marker blob from liveuamap.com and writes each marker DIRECTLY into
    // the unified `events` store (source='liveuamap', deduped on the marker id),
    // so conflict news replays through /api/events/window. Liveuamap is a
    // live-only feed (no history endpoint), so this collector ACCRETES its own
    // backlog and owns a source-scoped rolling 7-day prune each cycle.
    liveuamapCollector = createLiveuamapCollector(pool);
    // VesselFinder snapshot collector: every ~110 s it fetches a global
    // VesselFinder snapshot and MERGES the decoded vessels into the SAME
    // shipCache the AIS stream populates, so /api/ships/global serves the
    // union (AIS ∪ VesselFinder) for all users. No DB writes — VF data is
    // live-cache-only and ages out via the rolling-union window.
    vesselfinderCollector = createVesselfinderCollector();
    // Space Launches collector: every 15 min it fetches LL2 (thespacedevs)
    // upcoming + previous launches and caches the normalized result in-memory,
    // so /api/launches serves one shared snapshot to all users. LL2's free tier
    // is ~15 req/hr — this cadence (~8 req/hr) stays safely under it. No DB.
    launchesCollector = createLaunchesCollector();
    // Tropical Cyclones collector: every 15 min it fetches NOAA NHC's
    // CurrentStorms.json (active Atlantic/E-Pacific storms — often EMPTY, which
    // is normal), then best-effort enriches each storm's forecast cone +
    // forecast track from its NHC KMZ GIS file (unzipped via fflate). Caches the
    // normalized result in-memory so /api/cyclones serves one shared snapshot.
    // No DB. Fail-safe: serves the last good cache on any upstream error.
    cyclonesCollector = createCyclonesCollector();
    // Restricted/Special-Use Airspace collector: every 24 h it fetches OpenAIP's
    // permanent airspace polygons (key-gated via OPENAIP_API_KEY) and caches the
    // normalized result in-memory, so /api/airspace serves one shared snapshot.
    // No DB. Key-absent → serves { airspaces: [], fetchedAt: null } gracefully.
    airspaceCollector = createAirspaceCollector();
    // FAA TFR collector: every ~15 min it fetches the FAA TFR list and UPSERTs
    // each NOTAM into tfr_events, accreting the 5-day replay history the live feed
    // lacks. Serves /api/tfr/{active,window} from the DB; a 5-day retention prune
    // runs on an independent hourly timer.
    tfrCollector = createTfrCollector(pool);
    // Rollup maintenance keeps the *_1m rollups as a TRUE DOWNSAMPLE FROM RAW via
    // TWO collectors with distinct lifecycles (both bounded, non-blocking — NEVER a
    // giant synchronous scan of the 24M+ raw rows):
    //   • rollup-forward  — CONTINUOUS forward populate of new data; runs forever.
    //   • rollup-backfill — FINITE backward walk that fills history one small chunk
    //     per tick, then RETIRES itself (deregisters → dormant) once it reaches the
    //     ROLLUP_RETENTION_HOURS (24h) horizon, instead of polling every 5s forever.
    // Registered last so loadConfigFromDb() seeds their collectors rows too.
    rollupForwardCollector = createRollupForwardCollector(pool);
    rollupBackfillCollector = createRollupBackfillCollector(pool);
    await loadConfigFromDb();
    // If a previous run already completed the history backfill, start it dormant:
    // deregister before the timers start so it never spins up a 5s no-op loop.
    if (await isBackfillComplete(pool)) {
      deregisterCollector(ROLLUP_BACKFILL_NAME);
      console.log('[rollup-backfill] already complete on startup — starting dormant (collector not started)');
    }
    startAllCollectors();
    console.log('[db] ready — collector registry running');
  } catch (err) {
    console.error('[db] initialization failed; /api/flights/* will return 503 until DB is reachable:', err.message);
  }
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

/**
 * Build the upstream request headers for a given route prefix.
 *
 * @param {string} _prefix - The matched route prefix (reserved for per-route headers)
 * @returns {Record<string, string>} Headers to send to the upstream API
 */
function upstreamHeaders(_prefix) {
  return {
    'User-Agent': UPSTREAM_USER_AGENT,
    'Accept': 'application/json',
  };
}

/**
 * Make an HTTPS GET request using node:https directly.
 * Bypasses undici/fetch entirely — more reliable on networks with IPv6/TLS quirks.
 *
 * @param {string} url - Full HTTPS URL to request
 * @param {Record<string, string>} headers - Request headers
 * @returns {Promise<{statusCode: number, headers: object, body: Buffer}>}
 */
function httpsGet(url, headers) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers,
      timeout: UPSTREAM_TIMEOUT_MS,
      family: 4, // force IPv4
    }, (res) => {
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
    req.on('timeout', () => {
      req.destroy(new Error(`timeout after ${UPSTREAM_TIMEOUT_MS}ms`));
    });
  });
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

// Skip compression for tiny payloads — overhead isn't worth it below 1 KB.
const GZIP_MIN_BYTES = 1_024;
// Promisified async gzip — non-blocking for large payloads (e.g. 5 MB ships).
const gzipAsync = promisify(zlibGzip);

/**
 * Write a JSON response, gzip-compressing it when the client accepts gzip and
 * the payload is ≥ GZIP_MIN_BYTES.  Accept-Encoding is read from
 * `res._acceptEncoding`, which the main request handler attaches before
 * dispatching to any sub-handler.
 *
 * Uses promisify(zlib.gzip) (async, non-blocking) so large payloads
 * (e.g. 5 MB ships/global) don't stall the event loop.
 *
 * @param {import('node:http').ServerResponse} res
 * @param {number} statusCode
 * @param {unknown} payload
 */
async function sendJson(res, statusCode, payload) {
  const json = JSON.stringify(payload);
  const acceptEncoding = res._acceptEncoding ?? '';

  if (acceptEncoding.includes('gzip') && json.length >= GZIP_MIN_BYTES) {
    try {
      const compressed = await gzipAsync(Buffer.from(json, 'utf8'));
      res.writeHead(statusCode, {
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip',
        'Content-Length': compressed.length,
      });
      res.end(compressed);
      return;
    } catch (gzipErr) {
      // Fall through to uncompressed on gzip failure.
      console.error('[sendJson] gzip failed, sending uncompressed:', gzipErr.message);
    }
  }

  const buf = Buffer.from(json, 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Content-Length': buf.length,
  });
  res.end(buf);
}

// ---------------------------------------------------------------------------
// Flight API
// ---------------------------------------------------------------------------

// Trail query bounds. `seconds` is the lookback window; `minSpeedKts` floors at
// 1 so a stationary-aircraft filter is always applied (0 is never accepted).
const TRAIL_SECONDS_MIN = 1;
const TRAIL_SECONDS_MAX = 600;
const TRAIL_SECONDS_DEFAULT = 30;
const TRAIL_MIN_SPEED_MIN = 1;
const TRAIL_MIN_SPEED_MAX = 500;
const TRAIL_MIN_SPEED_DEFAULT = 1;

// Downsampled-trail query bounds (bucketMin / windowMin).
// windowMin is capped at 180 (3h) to prevent runaway DB scans.
const TRAIL_BUCKET_MIN_MIN = 1;
const TRAIL_BUCKET_MIN_MAX = 60;
const TRAIL_BUCKET_MIN_DEFAULT = 30;
const TRAIL_WINDOW_MIN_MIN = 1;
const TRAIL_WINDOW_MIN_MAX = 180; // 3h hard cap
const TRAIL_WINDOW_MIN_DEFAULT = 120; // 2h default → ≤ 4 pts/plane at 30-min buckets

// Flight-mode filter accepted by /api/flights/trails. Mirrors the frontend's
// FlightMode union; anything else falls back to 'global'.
const TRAIL_MODES = new Set(['global', 'military', 'viewport']);
const TRAIL_VIEWPORT_RADIUS_DEFAULT_NM = 250;

// ---------------------------------------------------------------------------
// Ship trail endpoint bounds (/api/ships/trails)
// ---------------------------------------------------------------------------

// Ships move slowly and AIS is sparse — use second-granularity buckets and a
// longer default window than flights.  bucketSec default 60 s; windowMin
// default 180 (3h).  No mandatory speed filter (anchored vessels included by
// default; callers may pass minSog to restrict to moving vessels).
const SHIP_TRAIL_BUCKET_SEC_MIN = 10;
const SHIP_TRAIL_BUCKET_SEC_MAX = 3600; // 1h — coarsest useful resolution
const SHIP_TRAIL_BUCKET_SEC_DEFAULT = 60; // 60s buckets — fine for sparse AIS
const SHIP_TRAIL_WINDOW_MIN_MIN = 10;
const SHIP_TRAIL_WINDOW_MIN_MAX = 360; // 6h hard cap
const SHIP_TRAIL_WINDOW_MIN_DEFAULT = 180; // 3h default

// Upper bound for the optional `limit` on /api/ships/global. Bounds worst-case
// payload size in very dense viewports; well above the frontend's SHIP_FETCH_LIMIT.
const SHIP_GLOBAL_MAX_LIMIT = 10000;

// ---------------------------------------------------------------------------
// Time-window playback endpoint bounds (/api/flights/window, /api/ships/window)
// ---------------------------------------------------------------------------

// Hard cap validated at the HTTP layer before hitting the DB. Tied to
// ROLLUP_RETENTION_HOURS (rollupConfig): wide windows route to the per-entity
// rollup (flight_snapshots_1m 2-min / ship_snapshots_1m 5-min), which is pruned
// to exactly this horizon — so the playback cap and the rollup retention are one
// and the same number (you can only scrub back as far as the rollup is kept).
// Raw-snapshot windows don't scale (a global 6h window sorted ~1.2M rows in ~7s,
// a 24h window ~28s, blowing the 10s statement timeout); the rollup keeps one
// representative row per (entity, bucket), so even a full-horizon global window
// sorts only a few hundred buckets/entity. Keep in sync with WINDOW_MAX_DURATION_MS
// in db/queries.mjs (which enforces the same cap as defence-in-depth).
const WINDOW_MAX_DURATION_MS = ROLLUP_RETENTION_HOURS * 60 * 60 * 1000;
const WINDOW_MAX_DURATION_HOURS = WINDOW_MAX_DURATION_MS / 3_600_000;
const WINDOW_BUCKET_SEC_MIN = 5;
const WINDOW_BUCKET_SEC_MAX = 3600; // 1h — coarsest useful resolution
const WINDOW_BUCKET_SEC_DEFAULT = 60;

/**
 * Parse an integer query param with strict validation: absent → `def`; a
 * non-numeric value → `null` (caller responds 400); a numeric value → truncated
 * to an integer and clamped to `[min, max]`.
 *
 * @param {string|null} raw
 * @param {{def:number, min:number, max:number}} bounds
 * @returns {number|null}
 */
function parseIntParam(raw, { def, min, max }) {
  if (raw === null || raw.trim() === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/**
 * Build an adsb.lol-shaped response from the in-memory live aircraft cache.
 * Shape is identical to {@link rowsToAircraftResponse} from queries.mjs so the
 * frontend's existing `airplanesLiveResponseSchema` parser handles it unchanged.
 *
 * @param {((a: object) => boolean) | null} [filter] - Optional predicate; only
 *   aircraft for which it returns true are included (null = include all).
 * @returns {{ac: object[], msg: string, now: number, ctime: number, ptime: number, total: number}}
 */
function liveAircraftToResponse(filter) {
  const cache = getLiveAircraft();
  const nowMs = Date.now();
  const ac = [];
  for (const a of cache.values()) {
    if (filter && !filter(a)) continue;
    const aircraft = {
      hex: a.hex,
      lat: Math.round(a.lat * 1e5) / 1e5,
      lon: Math.round(a.lon * 1e5) / 1e5,
      alt_baro: a.alt,
      dbFlags: a.dbFlags ?? 0,
      seen: 0,
    };
    if (a.callsign) aircraft.flight = a.callsign;
    if (a.registration) aircraft.r = a.registration;
    if (a.type) aircraft.t = a.type;
    if (a.gs != null) aircraft.gs = a.gs;
    if (a.track != null) aircraft.track = a.track;
    if (a.baroRate != null) aircraft.baro_rate = a.baroRate;
    if (a.squawk) aircraft.squawk = a.squawk;
    ac.push(aircraft);
  }
  return { ac, msg: 'No error', now: nowMs, ctime: nowMs, ptime: 0, total: ac.length };
}

/**
 * Handle a GET /api/flights/* request.
 *
 * - global / military / viewport: served from the in-memory live cache
 *   (updated every 5 s by the collector's live-fetch loop — no DB needed).
 * - history / trails / at / db-stats: read from Postgres.
 *
 * @param {import('node:http').ServerResponse} res
 * @param {URL} url - Parsed request URL (path + query)
 */
async function handleFlightsApi(res, url) {
  const sub = url.pathname.slice('/api/flights/'.length);
  try {
    // ── Live-cache endpoints (no DB dependency) ──────────────────────────
    switch (sub) {
      case 'global': {
        sendJson(res, 200, liveAircraftToResponse(null));
        return;
      }
      case 'military': {
        sendJson(res, 200, liveAircraftToResponse((a) => (a.dbFlags & 1) !== 0));
        return;
      }
      case 'viewport': {
        const lat = Number.parseFloat(url.searchParams.get('lat'));
        const lon = Number.parseFloat(url.searchParams.get('lon'));
        let radiusNm = Number.parseFloat(url.searchParams.get('radius_nm'));
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
          sendJson(res, 400, { error: 'lat and lon query params are required' });
          return;
        }
        if (!Number.isFinite(radiusNm) || radiusNm <= 0) radiusNm = 250;
        const radiusM = radiusNm * 1852;
        sendJson(res, 200, liveAircraftToResponse((a) => haversineMeters(lat, lon, a.lat, a.lon) <= radiusM));
        return;
      }
    }

    // ── DB-backed endpoints ───────────────────────────────────────────────
    if (!dbReady || !pool) {
      sendJson(res, 503, { error: 'flight database not ready' });
      return;
    }

    switch (sub) {
      case 'history': {
        const hex = (url.searchParams.get('hex') ?? '').trim().toLowerCase();
        if (!hex) {
          sendJson(res, 400, { error: 'hex query param is required' });
          return;
        }
        let minutes = Number.parseInt(url.searchParams.get('minutes') ?? '60', 10);
        if (!Number.isFinite(minutes) || minutes <= 0) minutes = 60;
        minutes = Math.min(minutes, MAX_HISTORY_MINUTES);
        const points = await getHistory(pool, hex, minutes);
        sendJson(res, 200, { hex, points });
        return;
      }
      case 'trails': {
        // Backend-downsampled global trails: one point per aircraft per N-minute
        // bucket over a rolling window.  Returns points oldest→newest per hex so
        // the frontend can draw a single connected polyline without zigzagging.
        const bucketMin = parseIntParam(url.searchParams.get('bucketMin'), {
          def: TRAIL_BUCKET_MIN_DEFAULT, min: TRAIL_BUCKET_MIN_MIN, max: TRAIL_BUCKET_MIN_MAX,
        });
        if (bucketMin === null) {
          sendJson(res, 400, { error: `bucketMin must be an integer in [${TRAIL_BUCKET_MIN_MIN}, ${TRAIL_BUCKET_MIN_MAX}]` });
          return;
        }
        const windowMin = parseIntParam(url.searchParams.get('windowMin'), {
          def: TRAIL_WINDOW_MIN_DEFAULT, min: TRAIL_WINDOW_MIN_MIN, max: TRAIL_WINDOW_MIN_MAX,
        });
        if (windowMin === null) {
          sendJson(res, 400, { error: `windowMin must be an integer in [${TRAIL_WINDOW_MIN_MIN}, ${TRAIL_WINDOW_MIN_MAX}]` });
          return;
        }
        const minSpeedKts = parseIntParam(url.searchParams.get('minSpeedKts'), {
          def: TRAIL_MIN_SPEED_DEFAULT, min: TRAIL_MIN_SPEED_MIN, max: TRAIL_MIN_SPEED_MAX,
        });
        if (minSpeedKts === null) {
          sendJson(res, 400, { error: `minSpeedKts must be an integer in [${TRAIL_MIN_SPEED_MIN}, ${TRAIL_MIN_SPEED_MAX}]` });
          return;
        }
        const trails = await getDownsampledTrails(pool, { bucketMin, windowMin, minSpeedKts });
        sendJson(res, 200, { trails, total: trails.length, bucketMin, windowMin, queriedAt: Date.now() });
        return;
      }
      case 'at': {
        const ts = Number.parseInt(url.searchParams.get('ts') ?? '', 10);
        if (!Number.isFinite(ts)) {
          sendJson(res, 400, { error: 'ts (unix milliseconds) query param is required' });
          return;
        }
        const rows = await getStateAt(pool, ts);
        sendJson(res, 200, rowsToAircraftResponse(rows));
        return;
      }
      case 'db-stats': {
        const stats = await getDbStats(pool);
        const flightsState = getCollectorState('flights');
        stats.last_collector_run = flightsState ? flightsState.lastRunAt : null;
        sendJson(res, 200, stats);
        return;
      }
      case 'window': {
        const startRaw = url.searchParams.get('start');
        const endRaw = url.searchParams.get('end');
        if (!startRaw || !endRaw) {
          sendJson(res, 400, { error: 'start and end query params are required' });
          return;
        }
        const startMs = parseTimeParam(startRaw);
        const endMs = parseTimeParam(endRaw);
        if (startMs === null) {
          sendJson(res, 400, { error: 'invalid start: use ISO 8601 or epoch ms' });
          return;
        }
        if (endMs === null) {
          sendJson(res, 400, { error: 'invalid end: use ISO 8601 or epoch ms' });
          return;
        }
        if (endMs <= startMs) {
          sendJson(res, 400, { error: 'end must be after start' });
          return;
        }
        if (endMs - startMs > WINDOW_MAX_DURATION_MS) {
          sendJson(res, 400, { error: `time window exceeds the ${WINDOW_MAX_DURATION_HOURS}-hour limit` });
          return;
        }
        const rawBucketSec = url.searchParams.get('bucketSec');
        let bucketSec = WINDOW_BUCKET_SEC_DEFAULT;
        if (rawBucketSec !== null && rawBucketSec.trim() !== '') {
          const parsed = Math.trunc(Number(rawBucketSec));
          if (!Number.isFinite(parsed) || parsed < WINDOW_BUCKET_SEC_MIN || parsed > WINDOW_BUCKET_SEC_MAX) {
            sendJson(res, 400, { error: `bucketSec must be an integer in [${WINDOW_BUCKET_SEC_MIN}, ${WINDOW_BUCKET_SEC_MAX}]` });
            return;
          }
          bucketSec = parsed;
        }
        // Playback guardrail (perf audit F1): scale bucketSec UP with the window
        // width so a wide window can never return more than
        // WINDOW_MAX_POINTS_PER_ENTITY points/entity (wider window → coarser
        // bucket). Never lowers a caller's bucket. Echoed below as the effective
        // resolution actually used for the query.
        bucketSec = effectiveBucketSec(endMs - startMs, bucketSec);
        let flightBbox = null;
        try {
          flightBbox = parseBboxParams({
            minLat: url.searchParams.get('minLat'),
            maxLat: url.searchParams.get('maxLat'),
            minLon: url.searchParams.get('minLon'),
            maxLon: url.searchParams.get('maxLon'),
          });
        } catch (bboxErr) {
          sendJson(res, 400, { error: bboxErr.message });
          return;
        }
        const minSpeedKts = parseIntParam(url.searchParams.get('minSpeedKts'), {
          def: 0,
          min: 0,
          max: TRAIL_MIN_SPEED_MAX,
        });
        if (minSpeedKts === null) {
          sendJson(res, 400, { error: 'minSpeedKts must be a non-negative integer' });
          return;
        }
        // Optional flight-type filter: comma-separated enabled category keys.
        // Bit logic mirrors classifyFromDbFlags in src/lib/flights/category.ts:
        //   bit 0 (1) = military, bit 1 (2) = interesting, else = normal.
        const VALID_FLIGHT_CATS = new Set(['military', 'interesting', 'normal']);
        const rawFlags = url.searchParams.get('flags');
        let enabledCategories = null; // null = no filtering
        if (rawFlags !== null && rawFlags.trim() !== '') {
          const parts = rawFlags.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
          const invalid = parts.filter((p) => !VALID_FLIGHT_CATS.has(p));
          if (invalid.length > 0) {
            sendJson(res, 400, { error: `invalid flags value(s): ${invalid.join(', ')}` });
            return;
          }
          enabledCategories = new Set(parts);
        }
        const tracks = await getFlightWindow(pool, {
          startMs, endMs, bucketSec, bbox: flightBbox, minSpeedKts,
        });
        // Apply type filter when caller specified enabled categories.
        const filteredTracks = enabledCategories === null
          ? tracks
          : tracks.filter((t) => {
              const dbf = t.dbFlags ?? 0;
              const cat = (dbf & 1) ? 'military' : (dbf & 2) ? 'interesting' : 'normal';
              return enabledCategories.has(cat);
            });
        sendJson(res, 200, {
          start: new Date(startMs).toISOString(),
          end: new Date(endMs).toISOString(),
          bucketSec,
          bbox: flightBbox,
          total: filteredTracks.length,
          tracks: filteredTracks,
        });
        return;
      }
      default:
        sendJson(res, 404, { error: `unknown flights endpoint: ${sub}` });
    }
  } catch (err) {
    console.error('[flights-api]', sub, 'failed:', err.message);
    sendJson(res, 500, { error: 'internal error', detail: err.message });
  }
}

// GPS-jamming live endpoint bounds (minutes = max acceptable data age).
const JAMMING_MINUTES_MIN = 1;
const JAMMING_MINUTES_MAX = 60;
const JAMMING_MINUTES_DEFAULT = 15;

/**
 * Handle GET /api/gpsjam/live. Serves the latest live GPS-jamming window
 * computed by the gps-jamming-live collector from aircraft NIC/NACp readings,
 * reading exclusively from the `jamming_windows` table.
 *
 * `badPct` is returned as a percentage [0,100] to match the frontend's
 * {@link GpsJamHex} contract (the DB stores it as a fraction [0,1]). An empty
 * `hexes` array is a valid response meaning "no active jamming detected".
 * `updatedAt` is the collector's last successful run (ISO string, or null if it
 * hasn't completed a cycle yet) so the UI can show data freshness even when no
 * jamming is present.
 *
 * @param {import('node:http').ServerResponse} res
 * @param {URL} url - Parsed request URL (path + query)
 */
async function handleGpsJamLive(res, url) {
  if (!dbReady || !pool) {
    sendJson(res, 503, { error: 'flight database not ready' });
    return;
  }

  const minutes = parseIntParam(url.searchParams.get('minutes'), {
    def: JAMMING_MINUTES_DEFAULT, min: JAMMING_MINUTES_MIN, max: JAMMING_MINUTES_MAX,
  });
  if (minutes === null) {
    sendJson(res, 400, { error: `minutes must be an integer in [${JAMMING_MINUTES_MIN}, ${JAMMING_MINUTES_MAX}]` });
    return;
  }

  try {
    const windows = await getLatestJammingWindows(pool, minutes);
    const hexes = windows.map((w) => ({
      hex: w.hex,
      badPct: w.bad_pct * 100, // fraction [0,1] → percentage [0,100] for the frontend
      goodCount: w.good_count,
      badCount: w.bad_count,
      windowStart: new Date(w.window_start).toISOString(),
      windowEnd: new Date(w.window_end).toISOString(),
    }));
    const state = getCollectorState(JAMMING_COLLECTOR_NAME);
    sendJson(res, 200, {
      hexes,
      updatedAt: state?.lastSuccessAt ?? null,
      queriedAt: Date.now(),
    });
  } catch (err) {
    console.error('[gpsjam-live] failed:', err.message);
    sendJson(res, 500, { error: 'internal error', detail: err.message });
  }
}

// ---------------------------------------------------------------------------
// Ships API (/api/ships/*)
// ---------------------------------------------------------------------------

const MAX_SHIP_HISTORY_MINUTES = HISTORY_RETENTION_DAYS * 24 * 60; // capped to HISTORY_RETENTION_DAYS

/**
 * Handle GET /api/ships/* requests.
 *
 * - global: served from the in-memory shipCache (no DB) — this is what
 *   prevents the "starts at 49 on reload" regression.
 * - history: per-vessel position history from ship_snapshots.
 * - at: reconstructed global state at a historical timestamp.
 *
 * @param {import('node:http').ServerResponse} res
 * @param {URL} url - Parsed request URL
 */
async function handleShipsApi(res, url) {
  const sub = url.pathname.slice('/api/ships/'.length);
  try {
    // ── Live-cache endpoint (no DB dependency) ────────────────────────────
    if (sub === 'global') {
      const cache = getShipCache();
      const nowMs = Date.now();

      // Optional viewport scoping (backward-compatible: no params = full global
      // set). `bbox` culls to the visible rectangle; `limit` caps payload size
      // in dense regions. `total` always reflects the full located-vessel count
      // so the stats strip can show "visible / total".
      let shipBbox = null;
      try {
        shipBbox = parseBboxParams({
          minLat: url.searchParams.get('minLat'),
          maxLat: url.searchParams.get('maxLat'),
          minLon: url.searchParams.get('minLon'),
          maxLon: url.searchParams.get('maxLon'),
        });
      } catch (bboxErr) {
        sendJson(res, 400, { error: bboxErr.message });
        return;
      }
      const limit = parseIntParam(url.searchParams.get('limit'), {
        def: 0, min: 0, max: SHIP_GLOBAL_MAX_LIMIT,
      });
      if (limit === null) {
        sendJson(res, 400, { error: `limit must be an integer in [0, ${SHIP_GLOBAL_MAX_LIMIT}]` });
        return;
      }

      const ships = [];
      let total = 0;
      for (const vessel of cache.values()) {
        if (vessel.lat == null || vessel.lon == null) continue;
        total++; // full located-vessel count, independent of bbox/limit
        if (shipBbox && !pointInBbox(vessel.lat, vessel.lon, shipBbox)) continue;
        if (limit > 0 && ships.length >= limit) continue;
        // AIS numeric type code wins; fall back to VesselFinder's pre-classified
        // shipType string when AIS has none (VF-only or not-yet-enriched vessels).
        const aisType = computeShipType(vessel);
        const shipType = aisType === 'other' && vessel.shipType ? vessel.shipType : aisType;
        ships.push({
          mmsi: vessel.mmsi,
          name: vessel.name || '',
          lat: Math.round(vessel.lat * 1e5) / 1e5,
          lon: Math.round(vessel.lon * 1e5) / 1e5,
          sog: Math.round((vessel.sog ?? 0) * 10) / 10,
          cog: Math.round((vessel.cog ?? 0) * 10) / 10,
          heading: Math.round((vessel.heading ?? vessel.cog ?? 0) * 10) / 10,
          navStatus: vessel.navStatus ?? 15,
          shipType,
          // Additive/optional provenance: 'ais' (live AISStream) or 'vesselfinder'
          // (server-side VF snapshot merge). Absent source defaults to 'ais'.
          source: vessel.source ?? 'ais',
          lastUpdate: vessel.lastSeen,
          // Static enrichment — omit null/zero/empty-string junk values.
          ...(vessel.flag                && { flag: vessel.flag }),
          ...(vessel.imo                 && { imo: vessel.imo }),
          ...(vessel.callSign            && { callSign: vessel.callSign }),
          ...(vessel.lengthM    != null  && { lengthM: vessel.lengthM }),
          ...(vessel.widthM     != null  && { widthM: vessel.widthM }),
          ...(vessel.maxDraught != null  && { draughtM: vessel.maxDraught }),
          ...(vessel.destination         && { destination: vessel.destination }),
          ...(vessel.eta        != null  && { eta: vessel.eta }),
          // Anomaly flags (additive, optional) — only present when flagged so the
          // existing response shape is unchanged for normal vessels. Detected
          // server-side in shipsCollector.mjs (impossible-speed + dark-ship).
          ...(vessel.impossibleSpeed     && { impossibleSpeed: true }),
          ...(vessel.impossibleSpeed && vessel.impliedSpeedKn != null && { impliedSpeedKn: vessel.impliedSpeedKn }),
          ...(vessel.wentDark            && { wentDark: true }),
        });
      }
      const state = getCollectorState(SHIPS_COLLECTOR_NAME);
      sendJson(res, 200, {
        ships,
        total,
        returned: ships.length,
        bbox: shipBbox,
        updatedAt: state?.lastSuccessAt ?? null,
        queriedAt: nowMs,
      });
      return;
    }

    // ── VesselFinder supplementary endpoint (unofficial) ─────────────────
    if (sub === 'vesselfinder') {
      const data = await getVesselFinderData();
      sendJson(res, 200, data);
      return;
    }

    // ── VesselFinder on-demand viewport endpoint (unofficial) ────────────
    // Denser, higher-zoom VF fetch for a requested bbox (vs the always-on
    // global zoom=2 snapshot). Per-region cached + rate-limited upstream-side
    // in vesselfinderSource; never throws (serves last-good/empty on error).
    if (sub === 'vesselfinder/viewport') {
      const bboxRaw = url.searchParams.get('bbox');
      if (!bboxRaw) {
        sendJson(res, 400, { error: 'bbox query param is required: bbox=minLon,minLat,maxLon,maxLat' });
        return;
      }
      let vpBbox;
      try {
        vpBbox = parseViewportBbox(bboxRaw);
      } catch (bboxErr) {
        sendJson(res, 400, { error: bboxErr.message });
        return;
      }
      const zoomRaw = url.searchParams.get('zoom');
      let requestedZoom = null;
      if (zoomRaw !== null && zoomRaw.trim() !== '') {
        const z = Number(zoomRaw);
        if (!Number.isFinite(z)) {
          sendJson(res, 400, { error: 'zoom must be a finite number' });
          return;
        }
        requestedZoom = z;
      }
      const data = await getVesselFinderViewport(vpBbox, requestedZoom);
      sendJson(res, 200, data);
      return;
    }

    // ── DB-backed endpoints ──────────────────────────────────────────────
    if (!dbReady || !pool) {
      sendJson(res, 503, { error: 'ship database not ready' });
      return;
    }

    if (sub === 'history') {
      const mmsi = (url.searchParams.get('mmsi') ?? '').trim();
      if (!mmsi) {
        sendJson(res, 400, { error: 'mmsi query param is required' });
        return;
      }
      let minutes = Number.parseInt(url.searchParams.get('minutes') ?? '60', 10);
      if (!Number.isFinite(minutes) || minutes <= 0) minutes = 60;
      minutes = Math.min(minutes, MAX_SHIP_HISTORY_MINUTES);
      const points = await getShipHistory(pool, mmsi, minutes);
      sendJson(res, 200, { mmsi, points, total: points.length });
      return;
    }

    if (sub === 'at') {
      const ts = Number.parseInt(url.searchParams.get('ts') ?? '', 10);
      if (!Number.isFinite(ts)) {
        sendJson(res, 400, { error: 'ts (unix milliseconds) query param is required' });
        return;
      }
      const rows = await getShipStateAt(pool, ts);
      const ships = rows.map((r) => ({
        mmsi: r.mmsi,
        name: r.name || '',
        lat: r.lat,
        lon: r.lon,
        sog: r.sog ?? 0,
        cog: r.cog ?? 0,
        heading: r.heading ?? r.cog ?? 0,
        navStatus: 15,
        shipType: computeShipType({ shipTypeCode: r.ship_type_code, navStatus: 15 }),
        lastUpdate: r.ts,
      }));
      sendJson(res, 200, { ships, total: ships.length, ts });
      return;
    }

    // Status endpoint (for debugging / health checks)
    if (sub === 'status') {
      const status = getShipsStatus();
      const state = getCollectorState(SHIPS_COLLECTOR_NAME);
      sendJson(res, 200, {
        wsConnected: status.connected,
        cacheSize: status.cacheSize,
        collector: state,
      });
      return;
    }

    if (sub === 'window') {
      const startRaw = url.searchParams.get('start');
      const endRaw = url.searchParams.get('end');
      if (!startRaw || !endRaw) {
        sendJson(res, 400, { error: 'start and end query params are required' });
        return;
      }
      const startMs = parseTimeParam(startRaw);
      const endMs = parseTimeParam(endRaw);
      if (startMs === null) {
        sendJson(res, 400, { error: 'invalid start: use ISO 8601 or epoch ms' });
        return;
      }
      if (endMs === null) {
        sendJson(res, 400, { error: 'invalid end: use ISO 8601 or epoch ms' });
        return;
      }
      if (endMs <= startMs) {
        sendJson(res, 400, { error: 'end must be after start' });
        return;
      }
      if (endMs - startMs > WINDOW_MAX_DURATION_MS) {
        sendJson(res, 400, { error: `time window exceeds the ${WINDOW_MAX_DURATION_HOURS}-hour limit` });
        return;
      }
      const rawShipBucketSec = url.searchParams.get('bucketSec');
      let shipBucketSec = WINDOW_BUCKET_SEC_DEFAULT;
      if (rawShipBucketSec !== null && rawShipBucketSec.trim() !== '') {
        const parsed = Math.trunc(Number(rawShipBucketSec));
        if (!Number.isFinite(parsed) || parsed < WINDOW_BUCKET_SEC_MIN || parsed > WINDOW_BUCKET_SEC_MAX) {
          sendJson(res, 400, { error: `bucketSec must be an integer in [${WINDOW_BUCKET_SEC_MIN}, ${WINDOW_BUCKET_SEC_MAX}]` });
          return;
        }
        shipBucketSec = parsed;
      }
      // Playback guardrail (perf audit F1): scale bucketSec UP with the window
      // width so a wide window can never return more than
      // WINDOW_MAX_POINTS_PER_ENTITY points/entity (wider window → coarser
      // bucket). Never lowers a caller's bucket. Echoed below as the effective
      // resolution actually used for the query.
      shipBucketSec = effectiveBucketSec(endMs - startMs, shipBucketSec);
      let shipBbox = null;
      try {
        shipBbox = parseBboxParams({
          minLat: url.searchParams.get('minLat'),
          maxLat: url.searchParams.get('maxLat'),
          minLon: url.searchParams.get('minLon'),
          maxLon: url.searchParams.get('maxLon'),
        });
      } catch (bboxErr) {
        sendJson(res, 400, { error: bboxErr.message });
        return;
      }
      const shipTracks = await getShipWindow(pool, {
        startMs, endMs, bucketSec: shipBucketSec, bbox: shipBbox,
      });
      sendJson(res, 200, {
        start: new Date(startMs).toISOString(),
        end: new Date(endMs).toISOString(),
        bucketSec: shipBucketSec,
        bbox: shipBbox,
        total: shipTracks.length,
        tracks: shipTracks,
      });
      return;
    }

    if (sub === 'trails') {
      // Backend-downsampled global ship trails: one point per vessel per
      // N-second bucket over a rolling window.  Returns points oldest→newest
      // per mmsi so the frontend can draw a single connected polyline.
      const bucketSec = parseIntParam(url.searchParams.get('bucketSec'), {
        def: SHIP_TRAIL_BUCKET_SEC_DEFAULT,
        min: SHIP_TRAIL_BUCKET_SEC_MIN,
        max: SHIP_TRAIL_BUCKET_SEC_MAX,
      });
      if (bucketSec === null) {
        sendJson(res, 400, { error: `bucketSec must be an integer in [${SHIP_TRAIL_BUCKET_SEC_MIN}, ${SHIP_TRAIL_BUCKET_SEC_MAX}]` });
        return;
      }
      const windowMin = parseIntParam(url.searchParams.get('windowMin'), {
        def: SHIP_TRAIL_WINDOW_MIN_DEFAULT,
        min: SHIP_TRAIL_WINDOW_MIN_MIN,
        max: SHIP_TRAIL_WINDOW_MIN_MAX,
      });
      if (windowMin === null) {
        sendJson(res, 400, { error: `windowMin must be an integer in [${SHIP_TRAIL_WINDOW_MIN_MIN}, ${SHIP_TRAIL_WINDOW_MIN_MAX}]` });
        return;
      }
      // minSog is optional — 0 = include all vessels (anchored, moored, etc.)
      const minSog = parseIntParam(url.searchParams.get('minSog'), {
        def: 0, min: 0, max: 100,
      });
      if (minSog === null) {
        sendJson(res, 400, { error: 'minSog must be an integer in [0, 100]' });
        return;
      }
      let trailBbox = null;
      try {
        trailBbox = parseBboxParams({
          minLat: url.searchParams.get('minLat'),
          maxLat: url.searchParams.get('maxLat'),
          minLon: url.searchParams.get('minLon'),
          maxLon: url.searchParams.get('maxLon'),
        });
      } catch (bboxErr) {
        sendJson(res, 400, { error: bboxErr.message });
        return;
      }
      const queriedAt = Date.now();
      const shipTrails = await getShipDownsampledTrails(pool, {
        bucketSec, windowMin, minSog, bbox: trailBbox,
      });
      sendJson(res, 200, {
        trails: shipTrails,
        total: shipTrails.length,
        bucketSec,
        windowMin,
        bbox: trailBbox,
        queriedAt,
      });
      return;
    }

    sendJson(res, 404, { error: `unknown ships endpoint: ${sub}` });
  } catch (err) {
    console.error('[ships-api]', sub, 'failed:', err.message);
    sendJson(res, 500, { error: 'internal error', detail: err.message });
  }
}

// ---------------------------------------------------------------------------
// Admin dashboard (gated by HTTP Basic Auth)
// ---------------------------------------------------------------------------

const sha256 = (s) => createHash('sha256').update(String(s), 'utf8').digest();

/**
 * Constant-time string compare. Hashes both sides to a fixed 32-byte digest
 * first so `timingSafeEqual` never throws on length mismatch and no length
 * information leaks via timing.
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function constantTimeEqual(a, b) {
  return timingSafeEqual(sha256(a), sha256(b));
}

/**
 * Validate the `Authorization: Basic ...` header against ADMIN_USERNAME/ADMIN_PASSWORD.
 * Both user and pass are compared with a timing-safe equal (and both are always
 * evaluated — no short-circuit — to avoid leaking which field mismatched).
 *
 * @param {import('node:http').IncomingMessage} req
 * @returns {boolean}
 */
function isAuthorized(req) {
  const header = req.headers['authorization'];
  if (!header || !header.startsWith('Basic ')) return false;
  let decoded;
  try {
    decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  } catch {
    return false;
  }
  const idx = decoded.indexOf(':');
  if (idx === -1) return false;
  const userOk = constantTimeEqual(decoded.slice(0, idx), ADMIN_USERNAME);
  const passOk = constantTimeEqual(decoded.slice(idx + 1), ADMIN_PASSWORD);
  return userOk && passOk;
}

function sendAuthChallenge(res) {
  res.writeHead(401, {
    'WWW-Authenticate': 'Basic realm="Omniscope Admin"',
    'Content-Type': 'application/json',
  });
  res.end(JSON.stringify({ error: 'authentication required' }));
}

/**
 * Read a request body into a Buffer, capped at `maxBytes`.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {number} [maxBytes]
 * @returns {Promise<Buffer>}
 */
function readBody(req, maxBytes = 1_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Hop-by-hop headers must not be forwarded across a proxy boundary (RFC 7230).
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function filterHopByHop(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    if (!HOP_BY_HOP.has(k.toLowerCase())) out[k] = v;
  }
  return out;
}

/**
 * Reverse-proxy a request to the internal pgweb sidecar. Strips the `/admin/db`
 * prefix (pgweb serves at root and uses RELATIVE asset/API URLs, so mounting it
 * under `/admin/db/` Just Works once the prefix is stripped). The admin
 * basic-auth credential is NOT forwarded — auth is enforced at this boundary.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {URL} url
 */
function proxyToPgweb(req, res, url) {
  let upstreamPath = url.pathname.slice('/admin/db'.length);
  if (upstreamPath === '') upstreamPath = '/';

  const headers = filterHopByHop(req.headers);
  delete headers['authorization']; // do not leak admin creds to pgweb
  headers['host'] = `${PGWEB_HOST}:${PGWEB_PORT}`;

  const upstream = http.request(
    { host: PGWEB_HOST, port: PGWEB_PORT, method: req.method, path: upstreamPath + (url.search || ''), headers },
    (upRes) => {
      res.writeHead(upRes.statusCode || 502, filterHopByHop(upRes.headers));
      upRes.pipe(res);
    },
  );
  upstream.on('error', (err) => {
    console.error('[admin-db] pgweb proxy error:', err.message);
    if (!res.headersSent) sendJson(res, 502, { error: 'pgweb unreachable', detail: err.message });
    else res.end();
  });
  req.pipe(upstream);
}

/**
 * Handle the JSON admin API: collector status + pause/resume/interval control.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {URL} url
 */
async function handleAdminApi(req, res, url) {
  const { pathname } = url;

  if (pathname === '/admin/api/status') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'method not allowed' });
      return;
    }
    if (!dbReady) {
      sendJson(res, 503, { error: 'database not ready' });
      return;
    }
    let db = null;
    try {
      db = await getAdminDbStats();
    } catch (err) {
      db = { error: err.message };
    }
    const shipsStatus = getShipsStatus();
    const lightningStatus = getLightningStatus();
    sendJson(res, 200, {
      collectors: listCollectorStates(),
      db,
      ships: { wsConnected: shipsStatus.connected, cacheSize: shipsStatus.cacheSize },
      lightning: {
        wsConnected: lightningStatus.connected,
        bufferSize: lightningStatus.bufferSize,
        node: lightningStatus.node,
      },
    });
    return;
  }

  const m = pathname.match(/^\/admin\/api\/collectors\/([^/]+)\/(pause|resume|config)$/);
  if (m) {
    const name = decodeURIComponent(m[1]);
    const action = m[2];
    try {
      if (action === 'pause') {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'use POST' });
        sendJson(res, 200, { ok: true, collector: await pauseCollector(name) });
        return;
      }
      if (action === 'resume') {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'use POST' });
        sendJson(res, 200, { ok: true, collector: await resumeCollector(name) });
        return;
      }
      // action === 'config'
      if (req.method !== 'PATCH') return sendJson(res, 405, { error: 'use PATCH' });
      const raw = await readBody(req);
      let body;
      try {
        body = JSON.parse(raw.toString('utf8') || '{}');
      } catch {
        return sendJson(res, 400, { error: 'invalid JSON body' });
      }
      sendJson(res, 200, { ok: true, collector: await setCollectorInterval(name, body.intervalMs) });
      return;
    } catch (err) {
      if (err.code === 'INVALID_INTERVAL') return sendJson(res, 400, { error: err.message });
      if (/^unknown collector/.test(err.message)) return sendJson(res, 404, { error: err.message });
      console.error('[admin-api]', pathname, 'failed:', err.message);
      return sendJson(res, 500, { error: 'internal error', detail: err.message });
    }
  }

  sendJson(res, 404, { error: 'unknown admin api route' });
}

/**
 * Top-level handler for every `/admin/*` request. Enforces basic auth, then
 * dispatches to static assets, the JSON API, or the pgweb reverse proxy.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {URL} url
 */
async function handleAdmin(req, res, url) {
  if (!isAuthorized(req)) {
    sendAuthChallenge(res);
    return;
  }

  const { pathname } = url;

  // pgweb reverse proxy (all HTTP methods). The bare /admin/db needs a trailing
  // slash so pgweb's relative asset paths resolve under /admin/db/.
  if (pathname === '/admin/db') {
    res.writeHead(302, { Location: '/admin/db/' });
    res.end();
    return;
  }
  if (pathname.startsWith('/admin/db/')) {
    proxyToPgweb(req, res, url);
    return;
  }

  if (pathname.startsWith('/admin/api/')) {
    await handleAdminApi(req, res, url);
    return;
  }

  // Static dashboard assets (GET/HEAD only).
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (pathname === '/admin') {
      res.writeHead(302, { Location: '/admin/' });
      res.end();
      return;
    }
    const asset = ADMIN_STATIC[pathname];
    if (asset) {
      try {
        const buf = await readFile(path.join(ADMIN_DIR, asset.file));
        res.writeHead(200, { 'Content-Type': asset.type, 'Cache-Control': 'no-store' });
        res.end(req.method === 'HEAD' ? undefined : buf);
      } catch (err) {
        console.error('[admin] failed to read', asset.file, err.message);
        sendJson(res, 404, { error: 'asset not found' });
      }
      return;
    }
  }

  sendJson(res, 404, { error: 'unknown admin route' });
}

// ---------------------------------------------------------------------------
// Events routes (ACLED + GDACS + GDELT) — registered before createServer
// ---------------------------------------------------------------------------

const handleEventsApi = registerEventsRoutes({ getPool: () => pool });

// ---------------------------------------------------------------------------
// TFR routes — Temporary Flight Restriction replay + live, read from the
// tfr_events Postgres store (populated by the FAA TFR collector).
// ---------------------------------------------------------------------------

/**
 * Handle /api/tfr/* — TFR replay + live reads:
 *
 *   GET /api/tfr/active               → TFRs active right now.
 *   GET /api/tfr/window?t=<ms|ISO>    → TFRs active at instant t (default: now).
 *
 * A TFR is "active at t" when effective_ts <= t <= expire_ts. Empty/stale-safe:
 * returns a 200 { tfrs, count, t, tIso, fetchedAt } envelope even when the DB is
 * not ready or a query fails (never 500). A malformed `t` returns 400. Unknown
 * /api/tfr/* path → 404.
 *
 * @param {import('node:http').ServerResponse} res
 * @param {URL} parsedUrl
 * @returns {Promise<void>}
 */
async function handleTfrApi(res, parsedUrl) {
  const pathname = parsedUrl.pathname;

  if (pathname === '/api/tfr/active' || pathname === '/api/tfr/window') {
    let tMs = Date.now();
    if (pathname === '/api/tfr/window') {
      const raw = parsedUrl.searchParams.get('t');
      if (raw != null && raw !== '') {
        const parsed = parseTimeParam(raw);
        if (parsed === null) {
          sendJson(res, 400, { error: 'invalid t: use epoch ms or ISO 8601' });
          return;
        }
        tMs = parsed;
      }
    }

    const envelope = (extra) => ({
      tfrs: [],
      count: 0,
      t: tMs,
      tIso: new Date(tMs).toISOString(),
      fetchedAt: new Date().toISOString(),
      ...extra,
    });

    if (!pool) {
      sendJson(res, 200, envelope({ error: 'database not ready' }));
      return;
    }

    try {
      const rows = pathname === '/api/tfr/active'
        ? await getTfrActive(pool)
        : await getTfrWindow(pool, tMs);
      const tfrs = rows.map(tfrRowToWire);
      sendJson(res, 200, {
        tfrs,
        count: tfrs.length,
        t: tMs,
        tIso: new Date(tMs).toISOString(),
        fetchedAt: new Date().toISOString(),
      });
    } catch (err) {
      console.error('[tfr] window query failed:', err.message);
      sendJson(res, 200, envelope({ error: err.message }));
    }
    return;
  }

  sendJson(res, 404, { error: 'Unknown TFR route', path: pathname });
}

// ---------------------------------------------------------------------------
// Request handler
// ---------------------------------------------------------------------------

const server = createServer(async (req, res) => {
  for (const [k, v] of Object.entries(corsHeaders())) {
    res.setHeader(k, v);
  }
  // Stash Accept-Encoding so sendJson can compress without needing req in scope.
  res._acceptEncoding = req.headers['accept-encoding'] ?? '';

  const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
  const pathname = parsedUrl.pathname;

  // ── Structured access log ─────────────────────────────────────────────────
  // Emitted on res 'finish' so status + Content-Length are known.
  // Secrets in query params are redacted; Authorization headers are never logged.
  const reqStart = Date.now();
  res.on('finish', () => {
    const dur = Date.now() - reqStart;
    const bytes = res.getHeader('Content-Length') ?? '-';
    console.log(`access ${req.method} ${redactPath(parsedUrl)} ${res.statusCode} ${dur}ms ${bytes}b`);
  });

  // Health route — matched before everything else. Accept any method so
  // busybox/curl/node probes all succeed.
  if (pathname === '/health') {
    // Deep health: DB ping + stale-collector watchdog.
    // Falls back gracefully during startup (pool not yet initialized → 'initializing').
    let dbPingOk = false;
    let dbDetail = 'initializing';
    if (pool) {
      const ping = await checkDbPing();
      dbPingOk = ping.ok;
      dbDetail = ping.ok ? 'ok' : (ping.error ?? 'error');
    }
    const collectors = checkCollectors();
    const staleCollectors = collectors.filter((c) => c.stale);
    // 503 only when DB is actively failing (not just initializing) or a
    // collector is stale. The Docker wget probe just checks HTTP status.
    const healthy = (dbDetail === 'initializing' || dbPingOk) && staleCollectors.length === 0;
    sendJson(res, healthy ? 200 : 503, {
      status: healthy ? 'ok' : 'degraded',
      db: dbDetail,
      collectors,
    });
    return;
  }

  // Admin dashboard — handled before the OPTIONS/GET-only gate so it can serve
  // POST/PATCH (pause/resume/config) and the pgweb reverse proxy. Auth is
  // enforced inside handleAdmin.
  if (pathname === '/admin' || pathname.startsWith('/admin/')) {
    await handleAdmin(req, res, parsedUrl);
    return;
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204).end();
    return;
  }

  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Only GET allowed' });
    return;
  }

  // ── Per-IP rate limit — EXTERNAL-proxy routes ONLY ────────────────────────
  // Scoped via isRateLimitedPath(): only routes that proxy an external/unofficial
  // upstream (VesselFinder, launches, cyclones, lightning, gpsjam tiles, faa,
  // cables, mccants) are limited, to stay a polite client + deter scraping.
  // Internal LOCAL reads — /api/ships/{global,window,...}, /api/flights/*,
  // /api/events/*, /api/gpsjam/live — are EXEMPT: they are cheap DB/cache reads
  // and the playback prefetch legitimately bursts window requests. They can
  // never return 429.
  if (isRateLimitedPath(pathname)) {
    const ip = req.socket.remoteAddress ?? 'unknown';
    const { allowed, retryAfterSec } = checkRateLimit(ip);
    if (!allowed) {
      res.setHeader('Retry-After', String(retryAfterSec));
      sendJson(res, 429, { error: 'rate limit exceeded', retryAfterSec });
      return;
    }
  }

  // Flight API is served from Postgres — handled before the CORS proxy routes.
  if (pathname.startsWith('/api/flights/')) {
    await handleFlightsApi(res, parsedUrl);
    return;
  }

  // Ships API — /api/ships/global served from in-memory cache (no DB round-trip),
  // /api/ships/history and /api/ships/at from Postgres. Must precede CORS proxy.
  if (pathname.startsWith('/api/ships/')) {
    await handleShipsApi(res, parsedUrl);
    return;
  }

  // Space Launches — a pure read of the in-memory cache the launches collector
  // keeps warm from LL2 (thespacedevs) every 15 min. Never fetches upstream on
  // the request path (keeps us under LL2's ~15 req/hr cap); before the first
  // successful poll it serves { launches: [], fetchedAt: null }.
  if (pathname === '/api/launches') {
    sendJson(res, 200, getLaunchesData());
    return;
  }

  // Restricted/Special-Use Airspace — a pure read of the in-memory cache the
  // airspace collector keeps warm from OpenAIP every 24 h (key-gated via
  // OPENAIP_API_KEY). Never fetches upstream on the request path; when no key is
  // configured (or before the first successful poll) it serves
  // { airspaces: [], fetchedAt: null }.
  if (pathname === '/api/airspace') {
    sendJson(res, 200, getAirspaceData());
    return;
  }

  // TFR (Temporary Flight Restrictions) — replay + live reads from the
  // tfr_events Postgres store, populated by the FAA TFR collector every ~15 min.
  //   GET /api/tfr/active            → TFRs active right now.
  //   GET /api/tfr/window?t=<ms|ISO> → TFRs active at instant t.
  // Pool-not-ready / query failure → empty 200 (never 500). Must precede the
  // generic CORS proxy below so it isn't forwarded to tfr.faa.gov.
  if (pathname.startsWith('/api/tfr/')) {
    await handleTfrApi(res, parsedUrl);
    return;
  }

  // Tropical Cyclones — a pure read of the in-memory cache the cyclones
  // collector keeps warm from NOAA NHC's CurrentStorms.json every 15 min (with
  // best-effort forecast cone + track enrichment from NHC KMZ GIS files). Never
  // fetches upstream on the request path. An EMPTY active-storm list is NORMAL
  // (off-season / no active storms) → { storms: [], fetchedAt }, not an error;
  // before the first successful poll it serves { storms: [], fetchedAt: null }.
  if (pathname === '/api/cyclones') {
    sendJson(res, 200, getCyclonesData());
    return;
  }

  // Sanctioned Vessels (OFAC SDN) — a pure read of the in-memory cache, lazily
  // refreshed at most daily from treasury.gov's sdn.csv (~6 MB, no CORS). Never
  // fetches upstream on the request path; before the first successful fetch it
  // serves { vessels: [], byImo: {}, byMmsi: {}, fetchedAt: null }. byImo/byMmsi
  // are lookup indexes for flagging a live ship as sanctioned by IMO/MMSI.
  if (pathname === '/api/sanctions/vessels') {
    sendJson(res, 200, getSanctionsData());
    return;
  }

  // Seaports (NGA World Port Index) — a pure read of the in-memory cache, lazily
  // refreshed at most weekly from NGA MSI (403 in browser → proxied). Static
  // dataset; before the first successful fetch it serves { ports: [], fetchedAt: null }.
  if (pathname === '/api/ports') {
    sendJson(res, 200, getPortsData());
    return;
  }

  // Military Bases (OSM Overpass) — a pure read of the in-memory cache, which is
  // re-hydrated from a durable Postgres snapshot on startup and refreshed at most
  // weekly from Overpass (no CORS; rate-limited → serve-stale on 429/timeout, with
  // fallback mirrors). When no live/durable result exists yet it serves a static
  // fallback of major installations (fetchedAt: null) so the layer is never empty.
  if (pathname === '/api/military-bases') {
    sendJson(res, 200, getMilitaryBasesData());
    return;
  }

  // Lightning — a pure read of the in-memory ring buffer the Blitzortung relay
  // keeps warm from one shared upstream WebSocket. Never touches upstream on the
  // request path. `?since=<epochMs>` returns only strikes newer than that (the
  // frontend passes back the previous response's `now`); omit it to get the full
  // retention window. Fail-safe: empty array before the first strike / while the
  // relay is reconnecting. Never depends on the DB.
  if (pathname === '/api/lightning/recent') {
    const sinceRaw = parsedUrl.searchParams.get('since');
    const sinceNum = sinceRaw == null ? null : Number(sinceRaw);
    const since = Number.isFinite(sinceNum) ? sinceNum : null;
    sendJson(res, 200, getRecentStrikes(since));
    return;
  }

  // McCants classified TLE catalog — fetches classfd.zip from mmccants.org,
  // unzips in-memory, caches for 12 h. CORS-blocked in the browser so must
  // go through here. Must precede the generic CORS proxy route matching.
  if (pathname === '/api/mccants/classfd') {
    try {
      const tleText = await fetchMcCantsClassfd();
      res.writeHead(200, {
        ...corsHeaders(),
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'public, max-age=43200',
      });
      res.end(tleText);
    } catch (err) {
      sendJson(res, 503, { error: 'McCants TLE unavailable', detail: err.message });
    }
    return;
  }

  // Live GPS-jamming detection — served from Postgres (jamming_windows), computed
  // by the gps-jamming-live collector. MUST precede the generic /api/gpsjam/*
  // CORS proxy below, which would otherwise forward this to gpsjam.org/data/live.
  if (pathname === '/api/gpsjam/live') {
    await handleGpsJamLive(res, parsedUrl);
    return;
  }

  // Events API — ACLED conflict + GDACS disaster + GDELT news events.
  if (pathname.startsWith('/api/events/')) {
    await handleEventsApi(res, parsedUrl);
    return;
  }

  const route = Object.entries(ROUTES).find(([prefix]) =>
    req.url?.startsWith(prefix)
  );

  if (!route) {
    sendJson(res, 404, { error: 'Unknown route' });
    return;
  }

  const [prefix, target] = route;
  const upstreamUrl = target + req.url.slice(prefix.length);
  const reqHeaders = upstreamHeaders(prefix);

  try {
    // Primary path: node:https (bypasses undici quirks)
    const upstream = await httpsGet(upstreamUrl, reqHeaders);

    const responseHeaders = {
      'Content-Type': upstream.headers['content-type'] ?? 'application/json',
    };
    // node:https does NOT auto-decompress. Forward the upstream encoding so the
    // browser inflates it (GPSJam serves its CSV tiles pre-gzipped). The fetch()
    // fallback below decompresses transparently, so it must NOT forward this.
    if (upstream.headers['content-encoding']) {
      responseHeaders['Content-Encoding'] = upstream.headers['content-encoding'];
    }
    res.writeHead(upstream.statusCode, responseHeaders);
    res.end(upstream.body);
  } catch (primaryErr) {
    console.error('[proxy] node:https request failed:', primaryErr.message);
    console.error('[proxy]   code:', primaryErr.code, 'name:', primaryErr.name);

    // Fallback: try undici fetch (in case the issue is the other way around)
    try {
      console.log('[proxy] attempting fallback via fetch()...');
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

      const fetchResp = await fetch(upstreamUrl, {
        headers: reqHeaders,
        signal: controller.signal,
      });

      clearTimeout(timeout);

      res.writeHead(fetchResp.status, {
        'Content-Type': fetchResp.headers.get('content-type') ?? 'application/json',
      });
      const body = await fetchResp.arrayBuffer();
      res.end(Buffer.from(body));
    } catch (fallbackErr) {
      console.error('[proxy] fetch() fallback also failed:', fallbackErr.message);
      console.error('[proxy]   cause:', fallbackErr.cause);
      console.error('[proxy]   code:', fallbackErr.code, 'name:', fallbackErr.name);

      sendJson(res, 502, {
        error: `Both request methods failed`,
        primary: primaryErr.message,
        primaryCode: primaryErr.code ?? null,
        fallback: fallbackErr.message,
        fallbackCause: String(fallbackErr.cause ?? ''),
        fallbackCode: fallbackErr.code ?? null,
        upstream: upstreamUrl,
      });
    }
  }
});

// Self-test: verify the collector's adsb.lol upstream is reachable on startup.
// Purely informational — logs results and an actionable hint on failure, but
// NEVER fails the process or affects the /health endpoint.
async function selfTest() {
  const reqHeaders = upstreamHeaders('/api/flights/');
  console.log('  [self-test] checking adsb.lol upstream (collector data source)...');

  const start = Date.now();
  try {
    const resp = await httpsGet(ADSB_LOL_GLOBAL_URL, reqHeaders);
    const elapsed = Date.now() - start;
    const kb = (resp.body.byteLength / 1024).toFixed(1);
    if (resp.statusCode >= 200 && resp.statusCode < 300) {
      console.log(`  ✅ adsb.lol OK — HTTP ${resp.statusCode} (${elapsed} ms, ${kb} KB)`);
      return;
    }
    console.log(`  ⚠️  adsb.lol HTTP ${resp.statusCode} (${elapsed} ms, ${kb} KB)`);
  } catch (err) {
    const elapsed = Date.now() - start;
    console.log(`  ❌ adsb.lol FAILED: ${err.message} (${elapsed} ms)`);
    console.log(`     code: ${err.code ?? 'none'}, name: ${err.name}`);
  }

  console.warn('');
  console.warn('  ⚠️  adsb.lol upstream unreachable. Common causes:');
  console.warn('      - Network outbound restrictions (check security group, VPC routes).');
  console.warn('  The proxy will start anyway; the collector will retry every cycle.');
  console.warn('');
}

// ---------------------------------------------------------------------------
// AIS Stream WebSocket relay  (/api/ais)
// ---------------------------------------------------------------------------
//
// Architecture:
//   Browser --ws--> /api/ais (here) --wss--> stream.aisstream.io
//
// The proxy intercepts the first JSON message from the browser (the subscribe
// payload), injects the server-side AISSTREAM_API_KEY, then forwards it and
// all subsequent messages upstream. All upstream binary/text frames are
// relayed back to the browser unchanged. Each browser client gets its own
// dedicated upstream connection so subscriptions are fully independent.
// ---------------------------------------------------------------------------

const AIS_UPSTREAM_URL = 'wss://stream.aisstream.io/v0/stream';
const AISSTREAM_API_KEY = process.env.AISSTREAM_API_KEY ?? '';

const aisWss = new WebSocketServer({ noServer: true });

/**
 * Inject (or override) the `APIKey` field in an AIS Stream subscribe message.
 * The client omits the key; the proxy owns it and stamps it here.
 *
 * @param {string} msgText - Raw JSON text received from the browser client
 * @param {string} apiKey - Server-side AIS Stream API key
 * @returns {string} Re-serialized JSON with APIKey set
 */
function injectAisApiKey(msgText, apiKey) {
  const msg = JSON.parse(msgText);
  msg.APIKey = apiKey;
  return JSON.stringify(msg);
}

aisWss.on('connection', (browserWs, req) => {
  const clientAddr = req.socket.remoteAddress ?? 'unknown';
  console.log(`[ais-proxy] browser connected from ${clientAddr}`);

  if (!AISSTREAM_API_KEY) {
    console.error('[ais-proxy] AISSTREAM_API_KEY not set — closing browser connection');
    browserWs.close(1011, 'AIS API key not configured');
    return;
  }

  const upstream = new WS(AIS_UPSTREAM_URL);
  let upstreamOpen = false;
  // Buffer messages that arrive before the upstream handshake completes.
  const pending = [];

  upstream.on('open', () => {
    upstreamOpen = true;
    console.log(`[ais-proxy] upstream connected for ${clientAddr}`);
    for (const { data, isBinary } of pending) {
      upstream.send(data, { binary: isBinary });
    }
    pending.length = 0;
  });

  upstream.on('message', (data, isBinary) => {
    if (browserWs.readyState === WS.OPEN) {
      browserWs.send(data, { binary: isBinary });
    }
  });

  upstream.on('error', (err) => {
    console.error(`[ais-proxy] upstream error for ${clientAddr}:`, err.message);
    if (browserWs.readyState === WS.OPEN) browserWs.close(1011, 'Upstream error');
  });

  upstream.on('close', (code, reason) => {
    console.log(`[ais-proxy] upstream closed for ${clientAddr} — code ${code}`);
    if (browserWs.readyState === WS.OPEN) browserWs.close(1001, 'Upstream closed');
  });

  browserWs.on('message', (data, isBinary) => {
    let outData = data;
    // Inject API key into JSON text frames (the subscribe message and any
    // re-subscribe messages). Binary frames are forwarded unchanged.
    if (!isBinary) {
      try {
        outData = injectAisApiKey(data.toString(), AISSTREAM_API_KEY);
      } catch {
        // Not valid JSON — forward as-is and let upstream decide.
      }
    }
    if (upstreamOpen) {
      upstream.send(outData, { binary: isBinary });
    } else {
      pending.push({ data: outData, isBinary });
    }
  });

  browserWs.on('close', () => {
    console.log(`[ais-proxy] browser disconnected from ${clientAddr}`);
    upstream.terminate();
  });

  browserWs.on('error', (err) => {
    console.error(`[ais-proxy] browser WS error from ${clientAddr}:`, err.message);
    upstream.terminate();
  });
});

// Route /api/ais WebSocket upgrades to the relay; reject all other WS paths.
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/api/ais') {
    aisWss.handleUpgrade(req, socket, head, (ws) => {
      aisWss.emit('connection', ws, req);
    });
  } else {
    socket.destroy();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[omniscope-proxy] listening on ${HOST}:${PORT}`);
  console.log(`[omniscope-proxy] flight API ready at http://localhost:${PORT}/api/flights/`);
  console.log(`[omniscope-proxy] ships API ready at http://localhost:${PORT}/api/ships/global`);
  console.log(
    `[omniscope-proxy] launches API ready at http://localhost:${PORT}/api/launches ` +
      `(LL2 cache cadence ${Math.round(LAUNCHES_CACHE_TTL_MS / 60000)} min)`,
  );
  console.log(
    `[omniscope-proxy] cyclones API ready at http://localhost:${PORT}/api/cyclones ` +
      `(NHC cache cadence ${Math.round(CYCLONES_CACHE_TTL_MS / 60000)} min)`,
  );
  console.log(
    `[omniscope-proxy] lightning API ready at http://localhost:${PORT}/api/lightning/recent ` +
      `(Blitzortung relay, ${Math.round(LIGHTNING_WINDOW_MS / 60000)} min window)`,
  );
  console.log(
    `[omniscope-proxy] sanctions API ready at http://localhost:${PORT}/api/sanctions/vessels ` +
      `(OFAC SDN, cache TTL ${Math.round(SANCTIONS_CACHE_TTL_MS / 3600000)} h)`,
  );
  console.log(
    `[omniscope-proxy] ports API ready at http://localhost:${PORT}/api/ports ` +
      `(NGA WPI, cache TTL ${Math.round(PORTS_CACHE_TTL_MS / 86400000)} d)`,
  );
  console.log(
    `[omniscope-proxy] military-bases API ready at http://localhost:${PORT}/api/military-bases ` +
      `(OSM Overpass, cache TTL ${Math.round(MILITARY_BASES_CACHE_TTL_MS / 86400000)} d)`,
  );
  if (!process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD) {
    console.warn(
      '[admin] WARNING: using default admin/admin credentials' +
        ' — set ADMIN_USERNAME/ADMIN_PASSWORD in .env before public deployment',
    );
  }
  // Lightning relay: one shared upstream WebSocket to Blitzortung feeding an
  // in-memory ring buffer that /api/lightning/recent reads. Started here (not in
  // initDatabase) because it has NO DB dependency — it must run, and the endpoint
  // must serve, even when Postgres is down.
  lightningRelay = createLightningRelay();
  // Warm the slow-changing intel/infra caches once on startup (DB-independent,
  // fire-and-forget). These are lazy-refresh-on-stale thereafter (24 h for OFAC,
  // 7 d for ports + military bases) — no fast pollers. refresh* never throws.
  refreshSanctionsData().catch((err) => console.warn('[sanctions] startup warm failed:', err.message));
  refreshPortsData().catch((err) => console.warn('[ports] startup warm failed:', err.message));
  refreshMilitaryBasesData().catch((err) => console.warn('[military-bases] startup warm failed:', err.message));
  // Fire-and-forget upstream check + DB init — must NOT block server readiness.
  selfTest().catch((err) => console.warn('[self-test] upstream check failed:', err.message));
  initDatabase().catch((err) => console.error('[db] init crashed:', err.message));
});
