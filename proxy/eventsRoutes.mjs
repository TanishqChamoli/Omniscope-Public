// proxy/eventsRoutes.mjs
// ACLED conflict event + GDACS disaster event + GDELT news-event routes.
//
// Exports registerEventsRoutes({ getPool }) which returns an async request
// handler that dispatches between:
//   GET /api/events/acled?days=N&limit=M           (live upstream, cached)
//   GET /api/events/gdacs                           (live upstream, cached)
//   GET /api/events/gdelt?days=N&limit=M            (reads gdelt_events)
//   GET /api/events/window?start&end&sources&limit  (playback — reads `events`)
//
// ACLED + GDACS fetch upstream APIs live; GDELT reads from our own Postgres
// store (populated by the gdelt-events collector — the browser never hits GDELT
// directly). The first three cache for 5 minutes and return a consistent
// { events, count, fetchedAt } envelope even when the source fails (empty
// events + an `error` field in that case) — routes never 500.
//
// PERSISTENCE (additive, 2026-06-01): every successful ACLED/GDACS upstream
// fetch (cache-miss) ALSO upserts normalized rows into the unified `events`
// table so those previously-ephemeral sources survive restarts and are queryable
// for time-travel playback via /api/events/window. The persist is fail-safe
// (logged, never thrown) and does not change the live response. GDELT already
// persists (gdelt_events) and the gdelt collector mirrors a normalized row into
// `events` too — so the window endpoint reads ALL three from one table.

import https from 'node:https';
import { gzip as zlibGzip } from 'node:zlib';
import { promisify } from 'node:util';
import { getAcledToken } from './acledAuth.mjs';
import {
  getGdeltEvents,
  upsertEvents,
  getEventsWindow,
  eventRowToWire,
  parseEventSources,
  clampEventsLimit,
  parseTimeParam,
  EVENTS_RETENTION_DAYS,
  EVENTS_WINDOW_MAX_DURATION_MS,
} from './db/queries.mjs';

const ACLED_READ_URL = 'https://acleddata.com/api/acled/read';
const GDACS_MAP_URL  = 'https://www.gdacs.org/gdacsapi/api/events/geteventlist/MAP';

const CACHE_TTL_MS     = 5 * 60 * 1000;  // 5-min response cache
const ACLED_DEFAULT_DAYS  = 30;
const ACLED_MAX_DAYS      = 90;
const ACLED_DEFAULT_LIMIT = 2000;
const ACLED_MAX_LIMIT     = 5000;

const GDELT_DEFAULT_DAYS  = 7;   // matches the gdelt_events TTL window
const GDELT_MAX_DAYS      = 7;
const GDELT_DEFAULT_LIMIT = 5000;
const GDELT_MAX_LIMIT     = 5000;

// ---------------------------------------------------------------------------
// In-memory response caches
// ---------------------------------------------------------------------------

/** @type {{ data: object|null, expiresAt: number }} */
const acledCache = { data: null, expiresAt: 0 };
/** @type {{ data: object|null, expiresAt: number }} */
const gdacsCache = { data: null, expiresAt: 0 };
/** @type {{ data: object|null, expiresAt: number }} */
const gdeltCache = { data: null, expiresAt: 0 };

// ---------------------------------------------------------------------------
// HTTP helpers (IPv4-forced, no undici dependency)
// ---------------------------------------------------------------------------

/**
 * HTTPS GET with custom headers, returns { statusCode, body: Buffer }.
 *
 * @param {string} url
 * @param {Record<string, string>} headers
 */
function httpsGet(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers, timeout: 30_000, family: 4 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ statusCode: res.statusCode, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error(`HTTPS GET timeout: ${url}`)));
  });
}

/** Minimum JSON byte length before gzip compression is applied. */
const GZIP_MIN_BYTES = 1_024;
const gzipAsync = promisify(zlibGzip);

/**
 * Serialize and send a JSON response, gzip-compressing when the client accepts
 * it and the payload is ≥ GZIP_MIN_BYTES.  `res._acceptEncoding` must be set
 * by the upstream request handler (proxy/server.mjs does this centrally).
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
        'Access-Control-Allow-Origin': '*',
        'Content-Encoding': 'gzip',
        'Content-Length': compressed.length,
      });
      res.end(compressed);
      return;
    } catch (gzipErr) {
      console.error('[events/sendJson] gzip failed, sending uncompressed:', gzipErr.message);
    }
  }

  const buf = Buffer.from(json, 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Content-Length': buf.length,
  });
  res.end(buf);
}

// ---------------------------------------------------------------------------
// ACLED helpers
// ---------------------------------------------------------------------------

/**
 * Build the ACLED /read query URL for the last `days` days.
 *
 * @param {number} days
 * @param {number} limit
 */
function buildAcledUrl(days, limit) {
  const since = new Date(Date.now() - days * 86_400_000);
  const isoDate = since.toISOString().slice(0, 10); // YYYY-MM-DD
  const params = new URLSearchParams({
    _format: 'json',
    event_date: `${isoDate}|${new Date().toISOString().slice(0, 10)}`,
    event_date_where: 'BETWEEN',
    limit: String(limit),
  });
  return `${ACLED_READ_URL}?${params.toString()}`;
}

/**
 * Map a raw ACLED API row to our compact Event shape.
 *
 * @param {Record<string, unknown>} row
 * @returns {object|null}
 */
function normalizeAcledRow(row) {
  const lat = parseFloat(row.latitude ?? row.lat ?? '');
  const lon = parseFloat(row.longitude ?? row.lon ?? '');
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  return {
    id: String(row.data_id ?? row.event_id_cnty ?? `${lat}_${lon}_${row.event_date}`),
    lat,
    lon,
    eventType:    String(row.event_type   ?? ''),
    subEventType: String(row.sub_event_type ?? ''),
    actor1:       String(row.actor1 ?? ''),
    actor2:       String(row.actor2 ?? ''),
    fatalities:   parseInt(row.fatalities ?? '0', 10) || 0,
    date:         String(row.event_date ?? ''),
    country:      String(row.country ?? ''),
    location:     String(row.location ?? ''),
    notes:        String(row.notes ?? ''),
    sourceName:   String(row.source ?? ''),
  };
}

/**
 * Fetch and cache ACLED events. On 401, forces a token refresh and retries once.
 *
 * On a cache-miss success it ALSO persists the normalized events into the
 * unified `events` store (fail-safe, additive — see persistEventsSafe). Persist
 * only runs on a real upstream fetch, not on cache hits, so we don't re-upsert
 * the same rows on every request.
 *
 * @param {import('pg').Pool|null} pool
 * @param {number} days
 * @param {number} limit
 * @returns {Promise<{ events: object[], count: number, fetchedAt: string, error?: string }>}
 */
async function fetchAcledEvents(pool, days, limit) {
  if (acledCache.data && Date.now() < acledCache.expiresAt) {
    return acledCache.data;
  }

  try {
    const url   = buildAcledUrl(days, limit);
    const token = await getAcledToken();

    const attempt = async () => httpsGet(url, {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'User-Agent': 'omniscope-proxy/1.0',
    });

    let resp = await attempt();

    // 401: force token refresh then retry once
    if (resp.statusCode === 401) {
      console.warn('[events/acled] got 401 — forcing token refresh');
      // Clear cached token by resetting expiry via a direct password re-auth
      const { getAcledToken: refreshFn } = await import('./acledAuth.mjs');
      // We need to invalidate the cache; simplest approach: just retry after a new token
      // Since getAcledToken already handles this if cache is stale, we wait a moment
      // and re-import won't re-run module code. Instead we force expiry via the cache
      // object. Since we can't reach tokenCache from here, we just call getAcledToken
      // again — if the token expired between the first call and now, it'll refresh.
      const freshToken = await refreshFn();
      resp = await httpsGet(url, {
        Authorization: `Bearer ${freshToken}`,
        Accept: 'application/json',
        'User-Agent': 'omniscope-proxy/1.0',
      });
    }

    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      const bodyText = resp.body.toString('utf8');
      console.warn('[events/acled] upstream ' + resp.statusCode + ' body: ' + bodyText.slice(0, 500));
      const { pathname: _p, search: _q } = new URL(url);
      console.warn('[events/acled] request path: ' + _p + _q);
      throw new Error(`ACLED API returned HTTP ${resp.statusCode}`);
    }

    const json = JSON.parse(resp.body.toString('utf8'));
    const rawRows = Array.isArray(json?.data) ? json.data : (Array.isArray(json) ? json : []);

    const events = rawRows.map(normalizeAcledRow).filter(Boolean);
    const result = { events, count: events.length, fetchedAt: new Date().toISOString() };

    acledCache.data = result;
    acledCache.expiresAt = Date.now() + CACHE_TTL_MS;
    console.info(`[events/acled] cached ${events.length} events`);
    void persistEventsSafe(pool, 'acled', events);
    return result;
  } catch (err) {
    console.error('[events/acled] fetch failed:', err.message);
    return { events: [], count: 0, fetchedAt: new Date().toISOString(), error: err.message };
  }
}

// ---------------------------------------------------------------------------
// GDACS helpers
// ---------------------------------------------------------------------------

/**
 * Map a single GDACS GeoJSON Feature to our compact Event shape.
 *
 * @param {object} feature
 * @returns {object|null}
 */
function normalizeGdacsFeature(feature) {
  if (!feature?.geometry?.coordinates) return null;
  const [lon, lat] = feature.geometry.coordinates;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  const p = feature.properties ?? {};
  return {
    id:          String(p.eventid ?? p.eventId ?? `${p.eventtype}_${lat}_${lon}`),
    lat,
    lon,
    eventType:   String(p.eventtype ?? p.eventType ?? 'UNKNOWN'),
    alertLevel:  String(p.alertlevel ?? p.alertLevel ?? 'Green'),
    name:        String(p.name ?? p.eventname ?? ''),
    description: String(p.description ?? p.htmldescription ?? ''),
    fromDate:    String(p.fromdate ?? p.fromDate ?? ''),
    toDate:      String(p.todate ?? p.toDate ?? ''),
    severity:    p.severitydata ? JSON.stringify(p.severitydata) : '',
  };
}

/**
 * Fetch and cache GDACS events.
 *
 * On a cache-miss success it ALSO persists the normalized events into the
 * unified `events` store (fail-safe, additive).
 *
 * @param {import('pg').Pool|null} pool
 * @returns {Promise<{ events: object[], count: number, fetchedAt: string, error?: string }>}
 */
async function fetchGdacsEvents(pool) {
  if (gdacsCache.data && Date.now() < gdacsCache.expiresAt) {
    return gdacsCache.data;
  }

  try {
    const resp = await httpsGet(GDACS_MAP_URL, {
      Accept: 'application/json, */*',
      'User-Agent': 'omniscope-proxy/1.0',
    });

    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      throw new Error(`GDACS API returned HTTP ${resp.statusCode}`);
    }

    const json = JSON.parse(resp.body.toString('utf8'));
    const features = Array.isArray(json?.features) ? json.features : [];
    const events = features.map(normalizeGdacsFeature).filter(Boolean);
    const result = { events, count: events.length, fetchedAt: new Date().toISOString() };

    gdacsCache.data = result;
    gdacsCache.expiresAt = Date.now() + CACHE_TTL_MS;
    console.info(`[events/gdacs] cached ${events.length} events`);
    void persistEventsSafe(pool, 'gdacs', events);
    return result;
  } catch (err) {
    console.error('[events/gdacs] fetch failed:', err.message);
    return { events: [], count: 0, fetchedAt: new Date().toISOString(), error: err.message };
  }
}

// ---------------------------------------------------------------------------
// GDELT helpers — reads from our own Postgres store, never from GDELT directly.
// The gdelt-events collector ingests + filters; this layer maps DB rows to the
// compact wire shape and caches the response for CACHE_TTL_MS.
// ---------------------------------------------------------------------------

/**
 * Format a GDELT SQLDATE integer (YYYYMMDD) as an ISO date string (YYYY-MM-DD).
 *
 * @param {number|string} sqldate
 * @returns {string} ISO date, or '' when the value is not a valid YYYYMMDD
 */
function formatSqlDate(sqldate) {
  const s = String(sqldate);
  if (!/^\d{8}$/.test(s)) return '';
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/**
 * Map a raw gdelt_events DB row to our compact wire shape. CAMEO root codes and
 * quad classes are passed through as numbers; the frontend maps them to labels
 * and colours (mirrors how GDACS event-type codes are mapped client-side).
 *
 * @param {Record<string, unknown>} row
 * @returns {object|null} Wire-shape event, or null when coordinates are invalid
 */
function normalizeGdeltRow(row) {
  const lat = Number(row.lat);
  const lon = Number(row.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  return {
    id:           String(row.event_id),
    lat,
    lon,
    date:         formatSqlDate(row.sqldate),
    actor1:       String(row.actor1 ?? ''),
    actor2:       String(row.actor2 ?? ''),
    rootCode:     Number(row.event_root_code) || 0,
    quadClass:    Number(row.quad_class) || 0,
    goldstein:    row.goldstein == null ? 0 : Number(row.goldstein),
    numMentions:  Number(row.num_mentions) || 0,
    avgTone:      row.avg_tone == null ? 0 : Number(row.avg_tone),
    locationName: String(row.geo_fullname ?? ''),
    sourceUrl:    String(row.source_url ?? ''),
  };
}

/**
 * Read recent GDELT events from Postgres and cache them for CACHE_TTL_MS.
 *
 * Fail-safe: on any error (or a not-yet-ready pool) it returns an empty event
 * list with an `error` field rather than throwing — the route never 500s.
 *
 * @param {import('pg').Pool|null} pool
 * @param {number} days
 * @param {number} limit
 * @returns {Promise<{ events: object[], count: number, fetchedAt: string, error?: string }>}
 */
async function fetchGdeltEvents(pool, days, limit) {
  if (gdeltCache.data && Date.now() < gdeltCache.expiresAt) {
    return gdeltCache.data;
  }

  if (!pool) {
    return { events: [], count: 0, fetchedAt: new Date().toISOString(), error: 'database not ready' };
  }

  try {
    const rows = await getGdeltEvents(pool, { days, limit });
    const events = rows.map(normalizeGdeltRow).filter(Boolean);
    const result = { events, count: events.length, fetchedAt: new Date().toISOString() };

    gdeltCache.data = result;
    gdeltCache.expiresAt = Date.now() + CACHE_TTL_MS;
    console.info(`[events/gdelt] cached ${events.length} events`);
    return result;
  } catch (err) {
    console.error('[events/gdelt] query failed:', err.message);
    return { events: [], count: 0, fetchedAt: new Date().toISOString(), error: err.message };
  }
}

// ---------------------------------------------------------------------------
// Unified events-store mappers (wire shape → store shape) + fail-safe persist.
//
// ACLED/GDACS are fetched live in the compact WIRE shape above; these pure
// helpers project that into the unified `events` STORE shape (source,
// sourceEventId, ts, lat/lon, category, title, summary, severity, url, raw) for
// playback persistence. Exported for offline unit testing (no DB, no network).
// ---------------------------------------------------------------------------

/**
 * Parse an event-time string to Unix ms, deterministically as UTC.
 *
 * Handles the feeds' formats: date-only `YYYY-MM-DD` (ACLED event_date, GDELT-
 * style dates) → 00:00:00Z; timezone-less datetimes `YYYY-MM-DDTHH:MM[:SS]`
 * (common in GDACS fromdate) → treated as UTC by appending `Z` (avoids the
 * JS "datetime without offset = LOCAL time" trap); anything else falls back to
 * `Date.parse` as-is.
 *
 * @param {string|null|undefined} str
 * @returns {number} Unix ms, or NaN when absent/unparseable
 */
export function parseEventTimeMs(str) {
  if (typeof str !== 'string') return NaN;
  const s = str.trim();
  if (s.length === 0) return NaN;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Date.parse(`${s}T00:00:00Z`);
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) {
    return Date.parse(`${s.replace(' ', 'T')}Z`);
  }
  return Date.parse(s);
}

/**
 * Map an ACLED wire event (see {@link normalizeAcledRow}) to the unified store
 * shape. Returns null when coordinates or the event date are unusable (those
 * rows cannot be placed on the playback timeline).
 *
 * @param {object} wire
 * @returns {object|null}
 */
export function acledWireToStoreEvent(wire) {
  if (!wire || !Number.isFinite(wire.lat) || !Number.isFinite(wire.lon)) return null;
  const ts = parseEventTimeMs(wire.date);
  if (!Number.isFinite(ts)) return null;

  const title =
    [wire.eventType, wire.subEventType].filter(Boolean).join(' — ') ||
    [wire.actor1, wire.actor2].filter(Boolean).join(' vs ') ||
    null;

  return {
    source: 'acled',
    sourceEventId: String(wire.id),
    ts,
    lat: wire.lat,
    lon: wire.lon,
    category: wire.eventType || null,
    title,
    summary: wire.notes || null,
    severity: Number.isFinite(wire.fatalities) ? wire.fatalities : null,
    url: null,
    raw: {
      subEventType: wire.subEventType || null,
      actor1: wire.actor1 || null,
      actor2: wire.actor2 || null,
      country: wire.country || null,
      location: wire.location || null,
      sourceName: wire.sourceName || null,
    },
  };
}

/**
 * Map a GDACS wire event (see {@link normalizeGdacsFeature}) to the unified
 * store shape. GDACS ids are unique only WITHIN an event type, so the dedup key
 * is prefixed with the type (e.g. `EQ:1000123`). Returns null when coordinates
 * or the start date are unusable.
 *
 * @param {object} wire
 * @returns {object|null}
 */
export function gdacsWireToStoreEvent(wire) {
  if (!wire || !Number.isFinite(wire.lat) || !Number.isFinite(wire.lon)) return null;
  let ts = parseEventTimeMs(wire.fromDate);
  if (!Number.isFinite(ts)) ts = parseEventTimeMs(wire.toDate);
  if (!Number.isFinite(ts)) return null;

  // severitydata was JSON-stringified into wire.severity; pull the numeric magnitude.
  let severity = null;
  if (typeof wire.severity === 'string' && wire.severity.length > 0) {
    try {
      const sd = JSON.parse(wire.severity);
      if (Number.isFinite(Number(sd?.severity))) severity = Number(sd.severity);
    } catch { /* not numeric severity data — leave null */ }
  }

  return {
    source: 'gdacs',
    sourceEventId: `${wire.eventType || 'UNKNOWN'}:${wire.id}`,
    ts,
    lat: wire.lat,
    lon: wire.lon,
    category: wire.eventType || null,
    title: wire.name || null,
    summary: wire.description || null,
    severity,
    url: null,
    raw: {
      alertLevel: wire.alertLevel || null,
      toDate: wire.toDate || null,
      severity: wire.severity || null,
    },
  };
}

/**
 * Fail-safe batch persist into the unified `events` table. Maps + upserts the
 * given wire events; NEVER throws (logs + continues) so a DB hiccup can never
 * break a live route. No-ops when the pool is not ready or there is nothing to
 * store.
 *
 * @param {import('pg').Pool|null} pool
 * @param {'acled'|'gdacs'} source
 * @param {object[]} wireEvents
 * @returns {Promise<void>}
 */
async function persistEventsSafe(pool, source, wireEvents) {
  if (!pool || !Array.isArray(wireEvents) || wireEvents.length === 0) return;
  const map = source === 'acled' ? acledWireToStoreEvent : gdacsWireToStoreEvent;
  try {
    const rows = wireEvents.map(map).filter(Boolean);
    const inserted = await upsertEvents(pool, rows);
    if (inserted > 0) console.info(`[events/${source}] persisted ${inserted} new event(s) to events store`);
  } catch (err) {
    console.error(`[events/${source}] persist to events store failed (non-fatal):`, err.message);
  }
}

/**
 * Handle GET /api/events/window — playback read across the unified `events`
 * store. Validates bounds (400 on bad input), then returns events whose
 * event-time `ts` falls in [start, end] for the requested sources.
 *
 * Query params:
 *   - start, end : ISO 8601 or epoch ms (REQUIRED). end must be after start and
 *                  the span may not exceed EVENTS_RETENTION_DAYS.
 *   - sources    : comma-separated subset of acled,gdacs,gdelt,asam (default: all).
 *   - limit      : max events (default 5000, hard cap 20000).
 *
 * Like the other events routes it is fail-safe: validation problems return 400,
 * but a DB error returns a 200 envelope with empty events + an `error` field
 * rather than 500.
 *
 * @param {import('node:http').ServerResponse} res
 * @param {URL} parsedUrl
 * @param {import('pg').Pool|null} pool
 * @returns {Promise<void>}
 */
async function handleEventsWindow(res, parsedUrl, pool) {
  const startRaw = parsedUrl.searchParams.get('start');
  const endRaw = parsedUrl.searchParams.get('end');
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
  if (endMs - startMs > EVENTS_WINDOW_MAX_DURATION_MS) {
    sendJson(res, 400, { error: `time window exceeds the ${EVENTS_RETENTION_DAYS}-day limit` });
    return;
  }

  let sources;
  try {
    sources = parseEventSources(parsedUrl.searchParams.get('sources'));
  } catch (err) {
    sendJson(res, 400, { error: err.message });
    return;
  }

  const limit = clampEventsLimit(parsedUrl.searchParams.get('limit'));

  const envelope = (extra) => ({
    events: [],
    count: 0,
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
    sources,
    limit,
    truncated: false,
    fetchedAt: new Date().toISOString(),
    ...extra,
  });

  if (!pool) {
    sendJson(res, 200, envelope({ error: 'database not ready' }));
    return;
  }

  try {
    const rows = await getEventsWindow(pool, { startMs, endMs, sources, limit });
    const events = rows.map(eventRowToWire);
    sendJson(res, 200, {
      events,
      count: events.length,
      start: new Date(startMs).toISOString(),
      end: new Date(endMs).toISOString(),
      sources,
      limit,
      truncated: events.length >= limit, // result hit the cap — caller should narrow the window
      fetchedAt: new Date().toISOString(),
    });
  } catch (err) {
    // Coded bound errors → 400; anything else → fail-safe empty envelope (never 500).
    if (err.code === 'WINDOW_TOO_LARGE' || err.code === 'WINDOW_EMPTY' || err.code === 'WINDOW_INVALID') {
      sendJson(res, 400, { error: err.message });
      return;
    }
    console.error('[events/window] query failed:', err.message);
    sendJson(res, 200, envelope({ error: err.message }));
  }
}

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

/**
 * Register events routes on the given app object and return a single async
 * dispatch handler for all /api/events/* paths.
 *
 * In the plain Node.js HTTP server pattern used by omniscope-proxy, the return
 * value is stored and called directly:
 *
 *   const handleEventsApi = registerEventsRoutes({ getPool: () => pool });
 *   // in requestListener:
 *   if (pathname.startsWith('/api/events/')) { await handleEventsApi(res, url); return; }
 *
 * @param {{ getPool?: () => (import('pg').Pool|null) }|null} [options]
 *   `getPool` lazily resolves the Postgres pool used by the DB-backed GDELT
 *   route (the pool is created asynchronously after this is wired up).
 * @returns {(res: import('node:http').ServerResponse, url: URL) => Promise<void>}
 */
export function registerEventsRoutes(options) {
  const getPool = typeof options?.getPool === 'function' ? options.getPool : () => null;

  return async function handleEventsRoute(res, parsedUrl) {
    const pathname = parsedUrl.pathname;

    if (pathname === '/api/events/acled') {
      // ACLED live fetch is DISABLED. The upstream ACLED API (acleddata.com)
      // rejects our server-side requests with HTTP 403, so calling it produced
      // only repeated 403 noise in the logs and never returned data. We answer
      // immediately with an empty, well-formed envelope: NO upstream call, NO
      // 403, NO error logs. The frontend ACLED layer + normalizers are
      // untouched (they simply receive zero live events), and any ACLED rows
      // already persisted in the unified `events` table still replay through
      // /api/events/window. Re-enable by restoring the fetchAcledEvents() call
      // once a working ACLED endpoint/credential is available.
      sendJson(res, 200, { events: [], count: 0, fetchedAt: new Date().toISOString(), disabled: true });
      return;
    }

    if (pathname === '/api/events/gdacs') {
      const result = await fetchGdacsEvents(getPool());
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/events/gdelt') {
      let days = parseInt(parsedUrl.searchParams.get('days') ?? '', 10);
      if (!Number.isFinite(days) || days <= 0) days = GDELT_DEFAULT_DAYS;
      days = Math.min(days, GDELT_MAX_DAYS);

      let limit = parseInt(parsedUrl.searchParams.get('limit') ?? '', 10);
      if (!Number.isFinite(limit) || limit <= 0) limit = GDELT_DEFAULT_LIMIT;
      limit = Math.min(limit, GDELT_MAX_LIMIT);

      const result = await fetchGdeltEvents(getPool(), days, limit);
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/events/window') {
      await handleEventsWindow(res, parsedUrl, getPool());
      return;
    }

    sendJson(res, 404, { error: 'Unknown events route', path: pathname });
  };
}
