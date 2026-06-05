// Liveuamap live conflict-news collector.
//
// Liveuamap (liveuamap.com) is a crowd-curated open-source intelligence map of
// conflict / war news. Each marker is a geolocated, timestamped news item
// (missile strike, troop movement, statement, …) with a permalink and an
// upstream source (often a Telegram/Twitter post). This collector scrapes the
// current marker set on an interval, normalizes every marker, and writes it
// DIRECTLY into the unified `events` store with source = 'liveuamap', so the
// conflict-news layer replays through /api/events/window alongside
// GDELT/GDACS/ASAM — inheriting the playback scrubber for free, with no new
// table (exactly mirroring db/asamCollector.mjs).
//
// ── ENDPOINT (probe result, verified 2026-06) ──────────────────────────────
// Liveuamap has NO official public JSON API. Instead, the homepage and every
// regional subdomain (lebanon., syria., iran., …) EMBED the complete current
// marker dataset in the HTML as a base64-encoded JSON blob assigned to an
// obfuscated, rotating JS variable name:
//
//     var <random> = 'eyJsYXN0Ijo...<thousands of base64 chars>...';
//
// `eyJ` is the base64 prefix of `{"`, so the blob always decodes to a JSON
// object. We locate it by matching the FIRST quoted `eyJ…` run of non-trivial
// length (so we never depend on the rotating variable name), base64-decode it,
// and JSON.parse it. The decoded object is:
//
//     { last, venues: [ …markers… ], fields, datats, amount, globaltime, … }
//
// and each marker (`venue`) carries, among other fields:
//
//     { id, name, lat:"48.42536", lng:"35.00021", timestamp:1780385700 (UNIX
//       SECONDS), time:"23 hour ago", link:"https://liveuamap.com/…",
//       source:"https://t.me/…", location:"…, Ukraine", cat_id, color_id, … }
//
// We fetch with browser-like headers (User-Agent + Referer); without them the
// edge returns a challenge page with no blob. The page URL is env-overridable
// via LIVEUAMAP_URL so ops can repoint at a regional subdomain or a mirror
// without a code change. If the blob is ever absent (markup change / challenge
// page) the cycle logs a single info line and skips — it NEVER throws — so the
// layer simply lights up again whenever the endpoint is reachable.
//
// ── DEDUP ──────────────────────────────────────────────────────────────────
// Liveuamap's numeric `id` is globally unique and stable, so it is the dedup
// key: (source, source_event_id) = ('liveuamap', String(id)). The shared
// `events` PRIMARY KEY + ON CONFLICT DO NOTHING in upsertEvents() dedupes across
// polls; parseLiveuamapVenues() additionally de-dupes within a single batch.
//
// ── RETENTION (source-scoped, rolling HISTORY_RETENTION_DAYS) ───────────────
// Unlike ASAM/GDELT, Liveuamap is a LIVE-ONLY feed: the embedded blob holds
// only the markers currently on the map (a moving recent window), with no
// history endpoint. So we ACCRETE our own history — every poll upserts the
// current markers, and across days the `events` table builds a real backlog we
// can scrub. To keep that bounded we own a SOURCE-SCOPED rolling prune
// (pruneEventsBySource(pool, 'liveuamap', LIVEUAMAP_RETENTION_DAYS)) on every
// cycle, deleting only our own rows older than the central HISTORY_RETENTION_DAYS
// horizon. This is run INLINE each poll, independent of the central full-table
// pruneEvents() the gdelt collector runs on its hourly timer; both now share the
// same configurable horizon but the source-scoped sweep keeps our backlog
// trimmed every cycle without waiting on (or touching) any other source.
//
// Poll interval is 12 minutes (Liveuamap updates continuously but a marker's
// useful granularity is minutes, not seconds), overridable from the admin
// dashboard via the registry.

import https from 'node:https';
import { registerCollector } from './registry.mjs';
import { upsertEvents, pruneEventsBySource } from './queries.mjs';
import { HISTORY_RETENTION_DAYS } from '../config.mjs';

/** Registry name for the Liveuamap conflict-news collector. */
export const LIVEUAMAP_COLLECTOR_NAME = 'liveuamap-conflict';

/**
 * Liveuamap page to scrape. Defaults to the global homepage (Ukraine war) and
 * is overridable via LIVEUAMAP_URL (e.g. a regional subdomain or mirror).
 */
export const LIVEUAMAP_URL = process.env.LIVEUAMAP_URL ?? 'https://liveuamap.com/';

/** Source-scoped rolling retention horizon (days) — we build our own history.
 *  Sourced from the central HISTORY_RETENTION_DAYS knob (default 1 day). */
export const LIVEUAMAP_RETENTION_DAYS = HISTORY_RETENTION_DAYS;

const POLL_INTERVAL_MS = 12 * 60 * 1_000; // 12 minutes
const HTTP_TIMEOUT_MS = 30_000;

// Epoch-ms floor used to reject implausible timestamps. Liveuamap launched in
// 2014; anything before 2000 is certainly junk (e.g. a 0/garbage value).
const MIN_PLAUSIBLE_EPOCH_MS = Date.UTC(2000, 0, 1);
// Liveuamap timestamps are Unix SECONDS. Values below this threshold are
// treated as seconds (×1000); values at/above it are assumed already-ms (so the
// parser is robust if the feed ever switches units).
const SECONDS_MS_THRESHOLD = 1e11;

// Browser-like headers — without a real User-Agent + Referer the Liveuamap edge
// serves a challenge page with no embedded marker blob.
const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://liveuamap.com/',
};

// ---------------------------------------------------------------------------
// Pure parsing/normalization helpers (exported for offline unit testing — no
// DB, no network). Tolerant of the small key/units variations in the embedded
// blob so a feed tweak does not silently drop every marker.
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

/**
 * Parse a Liveuamap marker timestamp to Unix ms (UTC).
 *
 * Liveuamap emits Unix SECONDS (e.g. 1780385700). Values below
 * {@link SECONDS_MS_THRESHOLD} are multiplied by 1000; larger values are
 * assumed to already be ms. Numeric strings are accepted. Returns NaN for an
 * absent / non-numeric / implausibly-old value so the marker is dropped (it
 * cannot be placed on the playback timeline).
 *
 * @param {number|string|null|undefined} value
 * @returns {number} Unix ms, or NaN when absent/unparseable/implausible
 */
export function parseLiveuamapTimestampMs(value) {
  const n = num(value);
  if (!Number.isFinite(n) || n <= 0) return NaN;
  const ms = n < SECONDS_MS_THRESHOLD ? n * 1000 : n;
  return ms >= MIN_PLAUSIBLE_EPOCH_MS ? ms : NaN;
}

/**
 * Locate, base64-decode, and JSON-parse the embedded marker payload from a
 * Liveuamap HTML page.
 *
 * Matches the FIRST quoted `eyJ…` base64 run of non-trivial length (so it is
 * independent of the rotating JS variable name the blob is assigned to). Never
 * throws: a missing blob or any decode/parse failure yields null.
 *
 * @param {string} html - Raw Liveuamap page HTML.
 * @returns {object|null} The decoded payload object, or null when absent/unparseable.
 */
export function decodeLiveuamapPayload(html) {
  if (typeof html !== 'string' || html.length === 0) return null;
  const m = html.match(/['"](eyJ[A-Za-z0-9+/=]{200,})['"]/);
  if (!m) return null;
  try {
    const decoded = Buffer.from(m[1], 'base64').toString('utf8');
    const json = JSON.parse(decoded);
    return json && typeof json === 'object' ? json : null;
  } catch {
    return null;
  }
}

/**
 * Pull the array of raw markers (`venues`) out of a decoded Liveuamap payload,
 * tolerating either the documented `{ venues: [...] }` envelope or a bare
 * top-level array.
 *
 * @param {unknown} payload - Decoded payload (object envelope or bare array).
 * @returns {Array<Record<string, unknown>>}
 */
export function extractLiveuamapVenues(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object' && Array.isArray(payload.venues)) {
    return payload.venues;
  }
  return [];
}

/**
 * Normalize ONE raw Liveuamap marker into the unified `events` STORE shape
 * (source, sourceEventId, ts, lat/lon, category, title, summary, severity, url,
 * raw).
 *
 * Returns null — so the marker is silently skipped — when it lacks a stable id,
 * has no usable coordinates (missing/non-numeric/out-of-range/null island), or
 * has an unparseable/implausible timestamp. These are the markers that cannot
 * be deduped or placed on the playback map/timeline.
 *
 * Field mapping:
 *   - id        → sourceEventId (dedup key)
 *   - name      → title
 *   - lat / lng → lat / lon  (NOTE: longitude key is `lng`)
 *   - timestamp → ts (Unix seconds → ms)
 *   - cat_id    → category (stringified Liveuamap category id)
 *   - location  → summary (human place, e.g. "Dnipropetrovsk Oblast, Ukraine")
 *   - link      → url (Liveuamap permalink)
 *   - source/color_id/time → raw (upstream source link, colour bucket, "x ago")
 *
 * @param {Record<string, unknown>} venue - A raw Liveuamap marker.
 * @returns {object|null} Store-shape event, or null when unusable.
 */
export function liveuamapVenueToStoreEvent(venue) {
  if (!venue || typeof venue !== 'object') return null;

  const id = venue.id;
  if (id == null || String(id).trim() === '') return null; // no stable dedup id

  const lat = num(venue.lat);
  const lon = num(venue.lng ?? venue.lon ?? venue.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  if (lat === 0 && lon === 0) return null; // null island = bad geocode

  const ts = parseLiveuamapTimestampMs(venue.timestamp);
  if (!Number.isFinite(ts)) return null;

  const title = text(venue.name) ?? `Liveuamap ${id}`;
  const location = text(venue.location);
  const url = text(venue.link);
  const category = venue.cat_id != null && String(venue.cat_id).trim() !== '' ? String(venue.cat_id) : null;
  const colorId = Number.isFinite(num(venue.color_id)) ? num(venue.color_id) : null;

  return {
    source: 'liveuamap',
    sourceEventId: String(id),
    ts,
    lat,
    lon,
    category, // Liveuamap category id (frontend can colour by it)
    title,
    summary: location,
    severity: null, // Liveuamap carries no numeric magnitude
    url,
    raw: {
      location: location ?? null,
      origin: text(venue.source) ?? null, // upstream source link (Telegram/Twitter/…)
      catId: category,
      colorId,
      timeAgo: text(venue.time) ?? null, // human "23 hour ago" label
    },
  };
}

/**
 * Filter + normalize + de-dupe an array of raw Liveuamap markers into
 * insert-ready store events, de-duplicating by marker id so the caller can
 * batch-insert without intra-batch primary-key collisions. Pure — exercised
 * directly by the offline unit tests with real-shaped fixtures.
 *
 * @param {unknown} payload - Decoded payload (object envelope or bare array).
 * @returns {Array<ReturnType<typeof liveuamapVenueToStoreEvent>>} Valid, deduped store events.
 */
export function parseLiveuamapVenues(payload) {
  const venues = extractLiveuamapVenues(payload);
  const out = [];
  const seen = new Set();
  for (const v of venues) {
    const ev = liveuamapVenueToStoreEvent(v);
    if (!ev) continue;
    if (seen.has(ev.sourceEventId)) continue;
    seen.add(ev.sourceEventId);
    out.push(ev);
  }
  return out;
}

/**
 * Full page → store-events pipeline: decode the embedded base64 marker blob out
 * of a Liveuamap HTML page, then parse + de-dupe its markers. Pure. Returns []
 * when the blob is absent/unparseable (never throws).
 *
 * @param {string} html - Raw Liveuamap page HTML.
 * @returns {Array<object>} Valid, deduped store events.
 */
export function parseLiveuamapHtml(html) {
  const payload = decodeLiveuamapPayload(html);
  if (!payload) return [];
  return parseLiveuamapVenues(payload);
}

// ---------------------------------------------------------------------------
// HTTP fetch (https — IPv4-forced + timeout-guarded, mirroring asamCollector).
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
 * Create and register the Liveuamap conflict-news collector against a Postgres
 * pool.
 *
 * Mirrors the ASAM collector: registration hands the poll lifecycle (interval,
 * overlap guard, stats, admin pause/resume) to the registry. Unlike ASAM it
 * owns a SOURCE-SCOPED rolling 7-day prune (pruneEventsBySource) run each cycle,
 * because Liveuamap is a live-only feed whose history we accrete ourselves.
 *
 * The poll is fail-safe: a network error, non-2xx response, missing blob, or
 * unparseable payload is logged and the cycle returns 0 (never throws) so a
 * flaky/challenged upstream never marks the collector unhealthy or crashes the
 * proxy. Only a DB upsert failure is rethrown, so the registry records a genuine
 * persistence problem as a failed cycle. The retention prune is itself wrapped
 * so a prune hiccup never fails an otherwise-successful insert cycle.
 *
 * @param {import('pg').Pool} pool
 * @returns {{stop: () => void}} No-op stop (kept for API symmetry with the other collectors).
 */
export function createLiveuamapCollector(pool) {
  async function poll() {
    let resp;
    try {
      resp = await httpsGet(LIVEUAMAP_URL, BROWSER_HEADERS);
    } catch (err) {
      console.warn('[liveuamap] page fetch failed:', err.message);
      return { newSnapshots: 0 };
    }

    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      console.warn(`[liveuamap] page returned HTTP ${resp.statusCode} (${LIVEUAMAP_URL})`);
      return { newSnapshots: 0 };
    }

    const events = parseLiveuamapHtml(resp.body.toString('utf8'));
    if (events.length === 0) {
      // No blob / no usable markers — markup change or a challenge page. Skip
      // quietly (single info line) rather than erroring; we retry next cycle.
      console.info('[liveuamap] no markers parsed from page (blob absent or empty)');
      return { newSnapshots: 0 };
    }

    let inserted;
    try {
      inserted = await upsertEvents(pool, events);
    } catch (err) {
      console.error(`[liveuamap] upsert failed (${events.length} parsed):`, err.stack ?? err.message);
      throw err;
    }

    // Source-scoped rolling retention prune. Wrapped so a prune failure never
    // fails an otherwise-successful insert cycle.
    try {
      const pruned = await pruneEventsBySource(pool, 'liveuamap', LIVEUAMAP_RETENTION_DAYS);
      if (pruned > 0) {
        console.info(`[liveuamap] pruned ${pruned} event(s) older than ${LIVEUAMAP_RETENTION_DAYS}d`);
      }
    } catch (err) {
      console.warn('[liveuamap] retention prune failed:', err.message);
    }

    console.info(`[liveuamap] ${events.length} marker(s) parsed, ${inserted} new event(s) inserted into events store`);
    return { newSnapshots: inserted };
  }

  registerCollector({
    name: LIVEUAMAP_COLLECTOR_NAME,
    intervalMs: POLL_INTERVAL_MS,
    enabled: true,
    poll,
  });

  return {
    stop() {
      /* no independent timers to clear — retention runs inline each poll */
    },
  };
}
