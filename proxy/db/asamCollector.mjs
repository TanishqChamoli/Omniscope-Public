// NGA Maritime Safety ASAM (Anti-Shipping Activity Messages) collector.
//
// ASAM are NGA Maritime Safety Information reports of piracy / armed-robbery /
// suspicious-approach incidents against shipping worldwide. This collector polls
// the NGA MSI ASAM feed, normalizes each incident, and writes it DIRECTLY into
// the unified `events` store with source = 'asam', so piracy replays through
// /api/events/window alongside ACLED/GDACS/GDELT — inheriting the 5-day playback
// scrubber and the central retention prune for free, with no new table.
//
// WHY no dedicated table (mirrors ACLED/GDACS, not GDELT): there is no per-source
// LIVE route for ASAM in scope, so — exactly like the ACLED/GDACS persist path in
// eventsRoutes.mjs — incidents go straight into `events` via the shared
// upsertEvents(). (GDELT has a dedicated gdelt_events table only because it ALSO
// serves a live /api/events/gdelt route; ASAM needs neither.)
//
// DEDUP: the stable ASAM `reference` (e.g. "2024-058") is globally unique, so it
// is the dedup key — (source, source_event_id) = ('asam', reference). The shared
// `events` PRIMARY KEY + ON CONFLICT DO NOTHING in upsertEvents() dedupes across
// polls; parseAsamFeed() additionally de-dupes within a single batch so a
// repeated reference never collides inside one INSERT.
//
// RETENTION: the unified events store is pruned centrally by pruneEvents() on the
// gdelt collector's hourly TTL timer — a single full-table DELETE keyed on
// ingested_at that already covers EVERY source incl. 'asam'. This collector
// therefore owns NO TTL timer of its own (adding a second identical full-table
// prune would be redundant), matching how ACLED/GDACS rely on that same prune.
//
// ENDPOINT: the official NGA MSI ASAM JSON feed, env-overridable via ASAM_URL.
// NOTE (verified 2026-06-02): the documented path
// https://msi.nga.mil/api/publications/asam?output=json returned HTTP 404 from
// the dev host (the MSI API appears to have been restructured and its OpenAPI
// spec + site are behind Akamai bot protection), so the LIVE fetch could not be
// confirmed in-env. The collector is fully fail-safe — any network error,
// non-2xx, or unparseable body is logged and the cycle skips (returns 0) without
// crashing — and the normalize/dedup/map logic is proven by unit tests against
// real-shaped ASAM fixtures plus a DB round-trip. Ops can repoint ASAM_URL at the
// current official endpoint (or a GeoJSON mirror) without any code change; the
// parser already tolerates the documented MSI JSON shape, a bare array, and
// GeoJSON/Esri `features` envelopes.
//
// Poll interval is 6 hours (ASAM updates slowly — typically a handful of new
// incidents per day), overridable from the admin dashboard via the registry.

import https from 'node:https';
import { registerCollector } from './registry.mjs';
import { upsertEvents } from './queries.mjs';

/** Registry name for the ASAM maritime-piracy collector. */
export const ASAM_COLLECTOR_NAME = 'asam-piracy';

/**
 * NGA MSI ASAM feed URL. Defaults to the official documented JSON endpoint and
 * is overridable via the ASAM_URL env var (see the header note re: the 404 — ops
 * can point this at the current official endpoint without a code change).
 */
export const ASAM_URL =
  process.env.ASAM_URL ?? 'https://msi.nga.mil/api/publications/asam?output=json';

const POLL_INTERVAL_MS = 6 * 60 * 60 * 1_000; // 6 hours — ASAM updates slowly
const HTTP_TIMEOUT_MS = 30_000;

// Numeric epoch-ms floor (1990-01-01T00:00:00Z) used to reject implausible date
// numbers (e.g. 0) that would otherwise map to 1970. Real ASAM occurrence dates
// are never before this; Esri-style `DateOfOcc` epoch-ms values are well above it.
const MIN_PLAUSIBLE_EPOCH_MS = Date.UTC(1990, 0, 1);

// ---------------------------------------------------------------------------
// Pure parsing/normalization helpers (exported for offline unit testing — no DB,
// no network). The accessors are intentionally tolerant of the small key-casing
// / envelope differences between the MSI JSON feed, a bare array, and GeoJSON /
// Esri `features` so a feed-shape tweak does not silently drop every incident.
// ---------------------------------------------------------------------------

/** Coerce a value to a finite number, or NaN (accepts numeric strings). */
function num(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}

/** Trim a value to a non-empty string, or null. */
function text(v) {
  if (v == null) return null;
  const t = String(v).trim();
  return t.length === 0 ? null : t;
}

/** First non-empty stringified value among the candidate keys, or null. */
function pick(rec, keys) {
  for (const k of keys) {
    const t = text(rec[k]);
    if (t != null) return t;
  }
  return null;
}

/**
 * Parse an ASAM occurrence date to Unix ms (UTC), tolerating the formats the
 * various ASAM feeds use:
 *   - `YYYY-MM-DD`            (MSI JSON; the common case) → 00:00:00Z of that day
 *   - `YYYY-MM-DD[ T]HH:MM[:SS]` (timezone-less datetime) → treated as UTC
 *   - `MM/DD/YYYY`            (some MSI exports)          → 00:00:00Z of that day
 *   - a finite epoch-ms number (Esri `DateOfOcc`)        → passed through
 * Anything else (or an implausibly small number) yields NaN so the row is
 * dropped — it cannot be placed on the playback timeline.
 *
 * @param {string|number|null|undefined} value
 * @returns {number} Unix ms, or NaN when absent/unparseable
 */
export function parseAsamDateMs(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= MIN_PLAUSIBLE_EPOCH_MS ? value : NaN;
  }
  if (typeof value !== 'string') return NaN;
  const s = value.trim();
  if (s.length === 0) return NaN;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Date.parse(`${s}T00:00:00Z`);
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) {
    return Date.parse(`${s.replace(' ', 'T')}Z`);
  }
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s)) {
    const [mm, dd, yyyy] = s.split('/').map(Number);
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) return Date.UTC(yyyy, mm - 1, dd);
    return NaN;
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : NaN;
}

/**
 * Extract (lat, lon) from an ASAM record, tolerating the feed variants:
 *   - explicit `latitude`/`longitude` (MSI JSON; also lat/lon/lng aliases)
 *   - GeoJSON `geometry.coordinates` as [lon, lat]
 *   - Esri `geometry` as { x: lon, y: lat }
 *
 * @param {Record<string, unknown>} rec
 * @returns {{lat: number, lon: number}} NaN components when unresolventable
 */
function extractLatLon(rec) {
  let lat = num(rec.latitude ?? rec.lat ?? rec.Latitude ?? rec.LATITUDE);
  let lon = num(rec.longitude ?? rec.lon ?? rec.lng ?? rec.Longitude ?? rec.LONGITUDE);
  if ((!Number.isFinite(lat) || !Number.isFinite(lon)) && rec.geometry && typeof rec.geometry === 'object') {
    const g = rec.geometry;
    if (Array.isArray(g.coordinates) && g.coordinates.length >= 2) {
      lon = num(g.coordinates[0]);
      lat = num(g.coordinates[1]);
    } else if (g.x != null && g.y != null) {
      lon = num(g.x);
      lat = num(g.y);
    }
  }
  return { lat, lon };
}

/**
 * Build the incident narrative. MSI JSON carries a single `description`; some
 * ASAM exports (e.g. the Esri mirror) split a long narrative across
 * Descript/Desc1..Desc6 — join those, dropping the single-space placeholders.
 *
 * @param {Record<string, unknown>} rec
 * @returns {string|null}
 */
function extractDescription(rec) {
  const single = pick(rec, ['description', 'Description', 'desc', 'narrative']);
  if (single) return single;
  const parts = ['Descript', 'Desc1', 'Desc2', 'Desc3', 'Desc4', 'Desc5', 'Desc6']
    .map((k) => text(rec[k]))
    .filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : null;
}

/**
 * Normalize ONE raw ASAM record into the unified `events` STORE shape (source,
 * sourceEventId, ts, lat/lon, category, title, summary, severity, url, raw).
 *
 * Returns null — so the row is silently skipped — when it lacks a stable
 * reference id, has no usable coordinates (missing/non-numeric/out-of-range/null
 * island), or has an unparseable occurrence date. These are the rows that cannot
 * be deduped or placed on the playback map/timeline.
 *
 * @param {Record<string, unknown>} rec - A raw ASAM record (MSI JSON / GeoJSON props / Esri attributes)
 * @returns {object|null} Store-shape event, or null when unusable
 */
export function asamRecordToStoreEvent(rec) {
  if (!rec || typeof rec !== 'object') return null;

  const reference = pick(rec, ['reference', 'Reference', 'referenceNumber', 'id', 'ID']);
  if (!reference) return null; // no stable dedup id → cannot store

  const { lat, lon } = extractLatLon(rec);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  if (lat === 0 && lon === 0) return null; // null island = bad geocode

  const ts = parseAsamDateMs(
    rec.date ?? rec.Date ?? rec.dateOfOccurrence ?? rec.DateOfOcc ?? rec.occurrenceDate,
  );
  if (!Number.isFinite(ts)) return null;

  const hostility = pick(rec, ['hostility', 'Hostility']);
  const victim = pick(rec, ['victim', 'Victim']);
  const aggressor = pick(rec, ['aggressor', 'Aggressor']);
  const navArea = pick(rec, ['navArea', 'navarea', 'NavArea']);
  const subreg = pick(rec, ['subreg', 'SubReg', 'subRegion']);
  const description = extractDescription(rec);

  // Title: "<hostility> — <victim>" (e.g. "Boarding — Bulk carrier"); fall back
  // to the reference so a sparse record still gets a human label.
  const title = [hostility, victim].filter(Boolean).join(' — ') || `ASAM ${reference}`;

  return {
    source: 'asam',
    sourceEventId: String(reference),
    ts,
    lat,
    lon,
    category: hostility, // incident type (Boarding/Robbery/Hijacking…) — frontend can colour by this
    title,
    summary: description,
    severity: null, // ASAM carries no numeric magnitude/intensity
    url: null,
    raw: {
      navArea: navArea ?? null,
      subreg: subreg ?? null,
      hostility: hostility ?? null,
      victim: victim ?? null,
      aggressor: aggressor ?? null,
    },
  };
}

/**
 * Pull the array of raw ASAM records out of a parsed feed body, tolerating the
 * documented MSI JSON envelope `{ asam: [...] }`, a bare top-level array, a
 * `{ data: [...] }` envelope, and GeoJSON / Esri `{ features: [...] }` (whose
 * per-feature attributes live under `properties`/`attributes` with geometry
 * alongside — flattened here so {@link asamRecordToStoreEvent} sees one record).
 *
 * @param {unknown} json - Parsed feed body
 * @returns {Array<Record<string, unknown>>}
 */
export function extractAsamRecords(json) {
  if (Array.isArray(json)) return json;
  if (json && typeof json === 'object') {
    if (Array.isArray(json.asam)) return json.asam;
    if (Array.isArray(json.features)) {
      return json.features.map((f) => ({
        ...((f && (f.properties ?? f.attributes)) ?? {}),
        geometry: f ? f.geometry : undefined,
      }));
    }
    if (Array.isArray(json.data)) return json.data;
  }
  return [];
}

/**
 * Parse + normalize a full ASAM feed body into insert-ready store events,
 * de-duplicating by ASAM reference so the caller can batch-insert without
 * intra-batch primary-key collisions. Pure — exercised directly by the offline
 * unit tests with real-shaped fixtures.
 *
 * @param {unknown} json - Parsed feed body (object envelope or bare array)
 * @returns {Array<ReturnType<typeof asamRecordToStoreEvent>>} Valid, deduped store events
 */
export function parseAsamFeed(json) {
  const records = extractAsamRecords(json);
  const out = [];
  const seen = new Set();
  for (const rec of records) {
    const ev = asamRecordToStoreEvent(rec);
    if (!ev) continue;
    if (seen.has(ev.sourceEventId)) continue;
    seen.add(ev.sourceEventId);
    out.push(ev);
  }
  return out;
}

// ---------------------------------------------------------------------------
// HTTP fetch (https — IPv4-forced + timeout-guarded, mirroring the proxy's other
// upstream fetch helpers).
// ---------------------------------------------------------------------------

/**
 * HTTPS GET returning `{ statusCode, body: Buffer }`.
 *
 * @param {string} url
 * @param {Record<string, string>} [headers]
 * @returns {Promise<{statusCode: number, body: Buffer}>}
 */
function httpsGet(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers, timeout: HTTP_TIMEOUT_MS, family: 4 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ statusCode: res.statusCode, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error(`HTTPS GET timeout: ${url}`)));
  });
}

// ---------------------------------------------------------------------------
// Collector
// ---------------------------------------------------------------------------

/**
 * Create and register the ASAM maritime-piracy collector against a Postgres pool.
 *
 * Mirrors the gdelt collector: registration hands the poll lifecycle (interval,
 * overlap guard, stats, admin pause/resume) to the registry. Unlike gdelt it owns
 * NO TTL timer — the unified `events` store is pruned centrally by pruneEvents()
 * on the gdelt collector's hourly timer, which already covers the 'asam' source.
 *
 * The poll is fail-safe: a network error, non-2xx response, or unparseable body
 * is logged and the cycle returns 0 (never throws) so a flaky/firewalled upstream
 * never marks the collector unhealthy. Only a DB upsert failure is rethrown, so
 * the registry records a genuine persistence problem as a failed cycle.
 *
 * @param {import('pg').Pool} pool
 * @returns {{stop: () => void}} No-op stop (kept for API symmetry with the other collectors)
 */
export function createAsamCollector(pool) {
  async function poll() {
    let resp;
    try {
      resp = await httpsGet(ASAM_URL, {
        Accept: 'application/json, */*',
        'User-Agent': 'omniscope-proxy/1.0',
      });
    } catch (err) {
      console.warn('[asam] feed fetch failed:', err.message);
      return { newSnapshots: 0 };
    }

    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      console.warn(`[asam] feed returned HTTP ${resp.statusCode} (${ASAM_URL})`);
      return { newSnapshots: 0 };
    }

    let json;
    try {
      json = JSON.parse(resp.body.toString('utf8'));
    } catch (err) {
      console.warn('[asam] feed JSON parse failed:', err.message);
      return { newSnapshots: 0 };
    }

    const events = parseAsamFeed(json);

    let inserted;
    try {
      inserted = await upsertEvents(pool, events);
    } catch (err) {
      // Surface DB/insert failures (with stack) then rethrow so the registry
      // records the cycle as a failure (dashboard-visible).
      console.error(`[asam] upsert failed (${events.length} parsed):`, err.stack ?? err.message);
      throw err;
    }

    console.info(`[asam] ${events.length} incident(s) parsed, ${inserted} new event(s) inserted into events store`);
    return { newSnapshots: inserted };
  }

  registerCollector({
    name: ASAM_COLLECTOR_NAME,
    intervalMs: POLL_INTERVAL_MS,
    enabled: true,
    poll,
  });

  return {
    stop() {
      /* no independent timers to clear — retention is handled by the shared events prune */
    },
  };
}
