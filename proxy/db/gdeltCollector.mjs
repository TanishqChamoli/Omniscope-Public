// GDELT 2.0 news/events collector.
//
// GDELT publishes a global "events" table every 15 minutes as a tab-separated
// CSV (zipped, ~34 KB). Every cycle this collector:
//   1. fetches lastupdate.txt to discover the current export.CSV.zip URL,
//   2. skips the cycle if that file hasn't rotated since we last processed it
//      (the poll cadence is faster than GDELT's 15-min file cadence),
//   3. downloads + unzips the export.CSV.zip in-memory (fflate, already a dep),
//   4. parses the 61-column TSV, filtering to geolocated conflict events
//      (ActionGeo present, CAMEO root code 10-20, >= 2 mentions), and
//   5. batch-upserts new rows into `gdelt_events` keyed on the globally unique
//      GLOBALEVENTID — ON CONFLICT DO NOTHING, so each cycle inserts only events
//      not already stored (dedupe). Returns the count of newly inserted events.
//
// ALL users read from `gdelt_events` via /api/events/gdelt; the browser never
// touches GDELT directly. A 7-day TTL prune (matching RETENTION_DAYS) runs on an
// independent hourly timer, the same mechanism the flights/ships collectors use.
//
// Poll interval is 7 minutes (per product decision — same cadence philosophy as
// the flights collector), overridable from the admin dashboard via the registry.

import http from 'node:http';
import { unzipSync } from 'fflate';
import { registerCollector } from './registry.mjs';
import { upsertEvents, pruneEvents, EVENTS_RETENTION_DAYS } from './queries.mjs';
import { HISTORY_RETENTION_DAYS } from '../config.mjs';

/** Registry name for the GDELT events collector. */
export const GDELT_COLLECTOR_NAME = 'gdelt-events';

/** GDELT "latest files" manifest — plain text, NOT zipped, served over http. */
const LASTUPDATE_URL = 'http://data.gdeltproject.org/gdeltv2/lastupdate.txt';

const POLL_INTERVAL_MS = 7 * 60 * 1_000; // 7 minutes (product decision)
const HTTP_TIMEOUT_MS = 30_000;

// GDELT publishes export files on :00/:15/:30/:45 UTC boundaries, but
// lastupdate.txt rolls over to the newest slot a minute or two BEFORE that
// slot's file finishes uploading — so the newest URL frequently 404s. When it
// does, we walk back to prior slots (reliably published) until one downloads.
const SLOT_INTERVAL_MS = 15 * 60 * 1_000; // GDELT's 15-minute file cadence
const MAX_SLOT_FALLBACKS = 4; // step back up to 1 h when the newest file 404s

const TTL_CLEANUP_INTERVAL_MS = 60 * 60 * 1_000; // hourly
const TTL_INITIAL_DELAY_MS = 20_000;
// Retention window for the live gdelt_events table. Sourced from the central
// HISTORY_RETENTION_DAYS knob (default 1 day).
const RETENTION_DAYS = HISTORY_RETENTION_DAYS;

// Filtering thresholds (see notes/news-and-datasets-plan.md §A4).
const ROOT_CODE_MIN = 10; // CAMEO root codes 10-20 = demand/protest/force/violence
const ROOT_CODE_MAX = 20;
const MIN_MENTIONS = 2; // drop single-source noise

// GDELT 2.0 "export" CSV column indices (0-based; 61 columns, no header).
//
// IMPORTANT: these are the GDELT *2.0* positions, verified against a live
// data.gdeltproject.org/gdeltv2/*.export.CSV file (61 columns). GDELT 1.0 used
// 58 columns with ActionGeo at 49/50/53/54 and SOURCEURL at 57 — those indices
// are WRONG for the 2.0 feed (col 53 there is ActionGeo_CountryCode, a 2-letter
// string, so parseFloat would yield NaN and silently drop every row). 2.0 adds
// three ADM2Code fields (one per geo block), shifting ActionGeo later.
// Columns 0-34 are identical between 1.0 and 2.0; only the geo blocks differ.
const COL = {
  GLOBALEVENTID: 0,
  SQLDATE: 1,
  ACTOR1NAME: 6,
  ACTOR2NAME: 16,
  EVENTROOTCODE: 28,
  QUADCLASS: 29,
  GOLDSTEIN: 30,
  NUMMENTIONS: 31,
  AVGTONE: 34,
  ACTIONGEO_TYPE: 51,
  ACTIONGEO_FULLNAME: 52,
  ACTIONGEO_LAT: 56,
  ACTIONGEO_LONG: 57,
  SOURCEURL: 60,
};

/** Minimum field count for a usable row (must reach SOURCEURL at index 60). */
const MIN_COLS = COL.SOURCEURL + 1;

// ---------------------------------------------------------------------------
// Pure parsing helpers (exported for offline unit testing — no DB, no network)
// ---------------------------------------------------------------------------

/**
 * Extract the `*.export.CSV.zip` URL from a GDELT `lastupdate.txt` body.
 *
 * The file has three space-separated lines (`bytes md5 url`); the export table
 * is always the first. Returns the URL, or null when the body is malformed.
 *
 * @param {string} text - Raw lastupdate.txt body
 * @returns {string|null}
 */
export function parseLastUpdate(text) {
  if (typeof text !== 'string' || text.length === 0) return null;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const parts = trimmed.split(/\s+/);
    const url = parts[parts.length - 1];
    if (url && /\.export\.CSV\.zip$/i.test(url)) return url;
  }
  return null;
}

/**
 * Extract the 14-digit `YYYYMMDDHHMMSS` file timestamp from a GDELT export URL.
 *
 * @param {string} url
 * @returns {string|null}
 */
export function extractFileTimestamp(url) {
  if (typeof url !== 'string') return null;
  const m = url.match(/(\d{14})\.export\.CSV\.zip$/i);
  return m ? m[1] : null;
}

/**
 * Build the export URL for the 15-minute slot immediately preceding the one in
 * `exportUrl`. Used as a fallback when the newest manifest URL 404s (the file
 * lags the manifest by a minute or two); the prior slot is already published.
 * Correctly rolls back across hour/day/month/year boundaries (UTC).
 *
 * @param {string} exportUrl - A `…/<YYYYMMDDHHMMSS>.export.CSV.zip` URL
 * @returns {string|null} The previous slot's URL, or null when unparseable
 */
export function previousSlotUrl(exportUrl) {
  const ts = extractFileTimestamp(exportUrl);
  if (!ts) return null;
  const ms = Date.UTC(
    +ts.slice(0, 4), +ts.slice(4, 6) - 1, +ts.slice(6, 8),
    +ts.slice(8, 10), +ts.slice(10, 12), 0,
  );
  if (!Number.isFinite(ms)) return null;
  const prev = new Date(ms - SLOT_INTERVAL_MS);
  const p = (n) => String(n).padStart(2, '0');
  const pts =
    `${prev.getUTCFullYear()}${p(prev.getUTCMonth() + 1)}${p(prev.getUTCDate())}` +
    `${p(prev.getUTCHours())}${p(prev.getUTCMinutes())}00`;
  return exportUrl.replace(/\d{14}\.export\.CSV\.zip$/i, `${pts}.export.CSV.zip`);
}

const numOrNull = (v) => (Number.isFinite(v) ? v : null);
const textOrNull = (v) => {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length === 0 ? null : t;
};

/**
 * Parse + filter a raw GDELT export CSV body into insert-ready event records.
 *
 * Applies the geo/root-code/mentions filters and dedupes by GLOBALEVENTID so the
 * caller can batch-insert without intra-batch primary-key collisions. Pure —
 * exercised directly by the offline unit test with a real CSV fixture.
 *
 * @param {string} csvText - Decoded tab-separated CSV (61 columns, no header)
 * @returns {Array<{
 *   eventId: string, sqldate: number, actor1: string|null, actor2: string|null,
 *   eventRootCode: number, quadClass: number, goldstein: number|null,
 *   numMentions: number, avgTone: number|null, geoFullname: string|null,
 *   lat: number, lon: number, sourceUrl: string|null
 * }>}
 */
export function parseGdeltCsv(csvText) {
  if (typeof csvText !== 'string' || csvText.length === 0) return [];

  const out = [];
  const seen = new Set();

  for (const rawLine of csvText.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line.length === 0) continue;

    const cols = line.split('\t');
    if (cols.length < MIN_COLS) continue;

    // GLOBALEVENTID — must be a positive integer string (dedup key / PK).
    const eventId = cols[COL.GLOBALEVENTID];
    if (!/^\d+$/.test(eventId)) continue;
    if (seen.has(eventId)) continue;

    // Geo quality: ActionGeo must be a real, non-null-island coordinate.
    const geoType = parseInt(cols[COL.ACTIONGEO_TYPE], 10);
    if (!Number.isFinite(geoType) || geoType === 0) continue;
    const lat = parseFloat(cols[COL.ACTIONGEO_LAT]);
    const lon = parseFloat(cols[COL.ACTIONGEO_LONG]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat === 0 && lon === 0) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;

    // Conflict/material root-code window (the "newsworthy" CAMEO codes).
    const rootCode = parseInt(cols[COL.EVENTROOTCODE], 10);
    if (!Number.isFinite(rootCode) || rootCode < ROOT_CODE_MIN || rootCode > ROOT_CODE_MAX) continue;

    // Noise filter — require corroboration across >= 2 source articles.
    const numMentions = parseInt(cols[COL.NUMMENTIONS], 10);
    if (!Number.isFinite(numMentions) || numMentions < MIN_MENTIONS) continue;

    const sqldate = parseInt(cols[COL.SQLDATE], 10);
    if (!Number.isFinite(sqldate)) continue; // sqldate is NOT NULL in the schema

    const quadClass = parseInt(cols[COL.QUADCLASS], 10);

    seen.add(eventId);
    out.push({
      eventId,
      sqldate,
      actor1: textOrNull(cols[COL.ACTOR1NAME]),
      actor2: textOrNull(cols[COL.ACTOR2NAME]),
      eventRootCode: rootCode,
      quadClass: Number.isFinite(quadClass) ? quadClass : 0,
      goldstein: numOrNull(parseFloat(cols[COL.GOLDSTEIN])),
      numMentions,
      avgTone: numOrNull(parseFloat(cols[COL.AVGTONE])),
      geoFullname: textOrNull(cols[COL.ACTIONGEO_FULLNAME]),
      lat,
      lon,
      sourceUrl: textOrNull(cols[COL.SOURCEURL]),
    });
  }

  return out;
}

// ---------------------------------------------------------------------------
// HTTP fetch (plain http — GDELT serves these files over http, not https)
// ---------------------------------------------------------------------------

/**
 * Plain HTTP GET returning `{ statusCode, body: Buffer }`. IPv4-forced and
 * timeout-guarded, mirroring the proxy's other upstream fetch helpers.
 *
 * @param {string} url
 * @param {Record<string, string>} [headers]
 * @returns {Promise<{statusCode: number, body: Buffer}>}
 */
function httpGet(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers, timeout: HTTP_TIMEOUT_MS, family: 4 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ statusCode: res.statusCode, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error(`HTTP GET timeout: ${url}`)));
  });
}

/**
 * Decompress a GDELT export.CSV.zip buffer and return the decoded CSV text.
 *
 * @param {Buffer} zipBuffer
 * @returns {string}
 * @throws {Error} When the archive is empty or cannot be decompressed
 */
export function decompressExportZip(zipBuffer) {
  const files = unzipSync(new Uint8Array(zipBuffer));
  const names = Object.keys(files);
  if (names.length === 0) throw new Error('export.CSV.zip contained no files');
  const csvKey = names.find((n) => /\.csv$/i.test(n)) ?? names[0];
  return new TextDecoder('utf-8').decode(files[csvKey]);
}

// ---------------------------------------------------------------------------
// Collector
// ---------------------------------------------------------------------------

/**
 * Batch-insert filtered GDELT events, deduping on `event_id`.
 *
 * Uses a single UNNEST-based INSERT ... ON CONFLICT DO NOTHING so only events
 * not already stored are written. Returns the number of rows actually inserted.
 *
 * @param {import('pg').Pool} pool
 * @param {ReturnType<typeof parseGdeltCsv>} events
 * @returns {Promise<number>} Count of newly inserted events
 */
export async function upsertGdeltEvents(pool, events) {
  if (!Array.isArray(events) || events.length === 0) return 0;

  const eventIds = events.map((e) => e.eventId);
  const sqldates = events.map((e) => e.sqldate);
  const actor1s = events.map((e) => e.actor1);
  const actor2s = events.map((e) => e.actor2);
  const rootCodes = events.map((e) => e.eventRootCode);
  const quadClasses = events.map((e) => e.quadClass);
  const goldsteins = events.map((e) => e.goldstein);
  const numMentions = events.map((e) => e.numMentions);
  const avgTones = events.map((e) => e.avgTone);
  const geoFullnames = events.map((e) => e.geoFullname);
  const lats = events.map((e) => e.lat);
  const lons = events.map((e) => e.lon);
  const sourceUrls = events.map((e) => e.sourceUrl);

  const res = await pool.query(
    `INSERT INTO gdelt_events
       (event_id, sqldate, actor1, actor2, event_root_code, quad_class,
        goldstein, num_mentions, avg_tone, geo_fullname, lat, lon, source_url)
     SELECT * FROM UNNEST(
       $1::bigint[], $2::int[], $3::text[], $4::text[], $5::smallint[], $6::smallint[],
       $7::real[], $8::int[], $9::real[], $10::text[], $11::float8[], $12::float8[], $13::text[]
     )
     ON CONFLICT (event_id) DO NOTHING`,
    [
      eventIds, sqldates, actor1s, actor2s, rootCodes, quadClasses,
      goldsteins, numMentions, avgTones, geoFullnames, lats, lons, sourceUrls,
    ],
  );
  return res.rowCount ?? 0;
}

/**
 * Convert a GDELT SQLDATE integer (YYYYMMDD) to Unix ms at 00:00:00 UTC.
 *
 * GDELT only provides a date (no time-of-day), so events land at midnight UTC of
 * their date on the playback timeline — a documented granularity limit shared
 * with ACLED's date-only event_date.
 *
 * @param {number|string} sqldate
 * @returns {number} Unix ms, or NaN when the value is not a valid YYYYMMDD
 */
export function sqldateToMs(sqldate) {
  const n = Number(sqldate);
  if (!Number.isInteger(n) || n < 10000101 || n > 99991231) return NaN;
  const year = Math.floor(n / 10000);
  const month = Math.floor((n % 10000) / 100);
  const day = n % 100;
  if (month < 1 || month > 12 || day < 1 || day > 31) return NaN;
  return Date.UTC(year, month - 1, day);
}

/**
 * Map a parsed GDELT event (see {@link parseGdeltCsv}) to the unified `events`
 * STORE shape, so GDELT can be served from the same single-table playback window
 * read as ACLED + GDACS. gdelt_events remains the LIVE source of truth; this is
 * the additive playback projection. Returns null when the event date or
 * coordinates are unusable.
 *
 * @param {ReturnType<typeof parseGdeltCsv>[number]} ev
 * @returns {object|null}
 */
export function gdeltParsedToStoreEvent(ev) {
  if (!ev || !Number.isFinite(ev.lat) || !Number.isFinite(ev.lon)) return null;
  const ts = sqldateToMs(ev.sqldate);
  if (!Number.isFinite(ts)) return null;

  const title =
    ev.geoFullname ||
    [ev.actor1, ev.actor2].filter(Boolean).join(' → ') ||
    null;

  return {
    source: 'gdelt',
    sourceEventId: String(ev.eventId),
    ts,
    lat: ev.lat,
    lon: ev.lon,
    category: ev.eventRootCode == null ? null : String(ev.eventRootCode), // CAMEO root code 10-20
    title,
    summary: null,
    severity: Number.isFinite(ev.goldstein) ? ev.goldstein : null,        // Goldstein scale -10..+10
    url: ev.sourceUrl || null,
    raw: {
      actor1: ev.actor1 ?? null,
      actor2: ev.actor2 ?? null,
      eventRootCode: ev.eventRootCode ?? null,
      quadClass: ev.quadClass ?? null,
      numMentions: ev.numMentions ?? null,
      avgTone: Number.isFinite(ev.avgTone) ? ev.avgTone : null,
    },
  };
}

/**
 * Create and register the GDELT events collector against a Postgres pool.
 *
 * Mirrors the jamming/flights collectors: registration hands the poll lifecycle
 * (interval, overlap guard, stats, admin pause/resume) to the registry, while a
 * 7-day TTL prune runs on an independent hourly timer so pausing the poll does
 * not suspend retention enforcement.
 *
 * @param {import('pg').Pool} pool
 * @returns {{stop: () => void}} Stops the independent TTL timers
 */
export function createGdeltCollector(pool) {
  // Skip re-downloading a file we've already processed (the poll cadence is
  // faster than GDELT's 15-min file rotation). Reset on restart — the first
  // post-restart cycle re-reads the current file, which ON CONFLICT dedupes.
  let lastProcessedFileTs = null;
  let ttlInitialTimer = null;
  let ttlTimer = null;

  async function poll() {
    let manifest;
    try {
      manifest = await httpGet(LASTUPDATE_URL, { 'User-Agent': 'omniscope-proxy/1.0' });
    } catch (err) {
      console.warn('[gdelt] lastupdate.txt fetch failed:', err.message);
      return { newSnapshots: 0 };
    }
    if (manifest.statusCode < 200 || manifest.statusCode >= 300) {
      console.warn(`[gdelt] lastupdate.txt returned HTTP ${manifest.statusCode}`);
      return { newSnapshots: 0 };
    }

    const exportUrl = parseLastUpdate(manifest.body.toString('utf8'));
    if (!exportUrl) {
      console.warn('[gdelt] could not find export.CSV.zip URL in lastupdate.txt');
      return { newSnapshots: 0 };
    }

    const fileTs = extractFileTimestamp(exportUrl);
    if (fileTs && fileTs === lastProcessedFileTs) {
      // File hasn't rotated since the last cycle — nothing new to ingest.
      return { newSnapshots: 0 };
    }

    // Try the newest slot first, then walk back through prior slots until one
    // downloads. ON CONFLICT dedupe makes re-reading an older slot harmless.
    const candidates = [exportUrl];
    for (let i = 0; i < MAX_SLOT_FALLBACKS; i++) {
      const prev = previousSlotUrl(candidates[candidates.length - 1]);
      if (!prev) break;
      candidates.push(prev);
    }

    let zip = null;
    let usedUrl = null;
    for (const url of candidates) {
      let resp;
      try {
        resp = await httpGet(url, { 'User-Agent': 'omniscope-proxy/1.0' });
      } catch (err) {
        console.warn(`[gdelt] export.CSV.zip fetch failed (${url}):`, err.message);
        continue;
      }
      if (resp.statusCode >= 200 && resp.statusCode < 300) {
        zip = resp;
        usedUrl = url;
        break;
      }
      // 404 is expected for the not-yet-published newest slot — fall back.
      console.warn(`[gdelt] export.CSV.zip HTTP ${resp.statusCode} (${url}); trying previous slot`);
    }

    if (!zip) {
      console.warn(`[gdelt] no export.CSV.zip available after ${candidates.length} slot attempt(s); will retry next cycle`);
      return { newSnapshots: 0 };
    }

    let csvText;
    try {
      csvText = decompressExportZip(zip.body);
    } catch (err) {
      console.warn(`[gdelt] unzip/decode failed (${usedUrl}):`, err.message);
      return { newSnapshots: 0 };
    }

    const events = parseGdeltCsv(csvText);

    let inserted;
    try {
      inserted = await upsertGdeltEvents(pool, events);
    } catch (err) {
      // Surface DB/insert failures in the gdelt namespace (with stack), then
      // rethrow so the registry records the cycle as a failure (dashboard-visible).
      console.error(`[gdelt] upsert failed (${events.length} parsed, ${usedUrl}):`, err.stack ?? err.message);
      throw err;
    }

    // Additively mirror the same events into the unified `events` store so they
    // appear in playback (/api/events/window). Fail-safe: gdelt_events is the
    // live source of truth, so a failure here only logs — it never fails the
    // cycle (which would mark the collector unhealthy in the dashboard).
    try {
      const storeRows = events.map(gdeltParsedToStoreEvent).filter(Boolean);
      const mirrored = await upsertEvents(pool, storeRows);
      if (mirrored > 0) console.info(`[gdelt] mirrored ${mirrored} new event(s) into events store`);
    } catch (err) {
      console.error('[gdelt] events-store mirror failed (non-fatal):', err.message);
    }

    // Mark the slot we actually processed (the fallback winner, not necessarily
    // the manifest's newest) so the next cycle re-reads only when the file
    // rotates. Left unset on failure so a transient error retries the same file.
    const usedTs = extractFileTimestamp(usedUrl) ?? fileTs;
    lastProcessedFileTs = usedTs;

    // Always log the outcome so a zero-insert cycle is never silent.
    console.info(
      `[gdelt] ${usedTs}: ${events.length} filtered, ${inserted} new event(s) inserted` +
        (usedUrl === exportUrl ? '' : ' (fell back from newest slot)'),
    );
    return { newSnapshots: inserted };
  }

  // ── TTL cleanup ─────────────────────────────────────────────────────────
  // Two independent prunes on the same hourly timer (the gdelt collector owns
  // the only events-domain TTL timer; ACLED/GDACS have no collector of their
  // own). Each is wrapped separately so one failing never blocks the other:
  //   • gdelt_events  — the LIVE GDELT table, RETENTION_DAYS (7).
  //   • events        — the unified playback store (all 3 sources), pruned to
  //                     EVENTS_RETENTION_DAYS (30) via pruneEvents().
  async function runTtlCleanup() {
    try {
      const res = await pool.query(
        `DELETE FROM gdelt_events WHERE ingested_at < now() - ($1::int * interval '1 day')`,
        [RETENTION_DAYS],
      );
      if (res.rowCount > 0) {
        console.log(`[gdelt] TTL cleanup removed ${res.rowCount} event(s) older than ${RETENTION_DAYS} days`);
      }
    } catch (err) {
      console.error('[gdelt] TTL cleanup failed:', err.message);
    }

    try {
      const pruned = await pruneEvents(pool, EVENTS_RETENTION_DAYS);
      if (pruned > 0) {
        console.log(`[gdelt] events-store prune removed ${pruned} event(s) older than ${EVENTS_RETENTION_DAYS} days`);
      }
    } catch (err) {
      console.error('[gdelt] events-store prune failed:', err.message);
    }
  }

  registerCollector({
    name: GDELT_COLLECTOR_NAME,
    intervalMs: POLL_INTERVAL_MS,
    enabled: true,
    poll,
  });

  // TTL cleanup runs independently of the registry poll lifecycle so pausing
  // the collector does not suspend retention enforcement.
  ttlInitialTimer = setTimeout(runTtlCleanup, TTL_INITIAL_DELAY_MS);
  ttlTimer = setInterval(runTtlCleanup, TTL_CLEANUP_INTERVAL_MS);

  return {
    stop() {
      if (ttlInitialTimer) clearTimeout(ttlInitialTimer);
      if (ttlTimer) clearInterval(ttlTimer);
      ttlInitialTimer = ttlTimer = null;
    },
  };
}
