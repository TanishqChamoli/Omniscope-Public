// proxy/tfr.mjs
//
// Server-side ingest for the TFR (Temporary Flight Restrictions) intel layer,
// backed by the FAA's live TFR list:
//
//   https://tfr.faa.gov/tfrapi/exportTfrList
//
// That feed is a SNAPSHOT of the TFRs active "now" — it carries no history, so
// an analyst cannot ask "which TFRs were active at 14:05 yesterday?". This
// module's registry collector polls the list every ~15 minutes and UPSERTs each
// NOTAM into the `tfr_events` Postgres table (keyed on notam_id), accreting the
// 5-day replay history the live feed lacks. The replay/live HTTP routes
// (/api/tfr/window, /api/tfr/active) read FROM that table — the browser never
// hits the FAA directly.
//
// SHAPE NOTE — the list endpoint returns lowercase-keyed objects:
//   { notam_id, type, facility, state, description, creation_date }
// with NO coordinates/radius and the active window encoded only as PROSE in the
// `description` (e.g. "NORTHWEST FIELD, GU, Tuesday, June 2, 2026 through
// Thursday, July 2, 2026 Local"). parseTfrDates() extracts the effective/expire
// dates from that prose; geometry is GENUINELY ABSENT from the list feed.
//
// To still draw active TFRs on the map, every cycle each list-sourced row is
// enriched against `https://tfr.faa.gov/download/detail_<notamId>.xml` (the
// per-TFR detail XML) — that XML carries either a polygon ring (under
// `<abdMergedArea>`) or a center+radius circle (under `<Avx><codeType>CIR…`).
// See `proxy/tfrGeometry.mjs` for the pure parser. Enrichment is sticky-cached
// in-process by notam_id so subsequent cycles only fetch newly-listed TFRs;
// detail-fetch failures are NOT cached (retried next cycle) and never fail the
// list cycle (geometry stays null on failure — same as pre-enrichment).
//
// Fail-safe, mirroring launches.mjs / gdeltCollector.mjs:
//   • an upstream fetch / non-2xx / parse failure LOGS and keeps the last good
//     in-memory snapshot (serve-stale) — the cycle is NOT marked failed;
//   • a DB upsert failure is logged WITH stack and rethrown so the registry
//     records the cycle as failed (admin-dashboard visible);
//   • a 5-day retention prune runs on an independent hourly timer so pausing the
//     poll never suspends retention enforcement.

import { fetchText } from './httpFetch.mjs';
import { registerCollector } from './db/registry.mjs';
import { upsertTfrEvents, pruneTfrEvents, TFR_RETENTION_DAYS } from './db/queries.mjs';
import { tfrDetailUrl, parseTfrDetailXml } from './tfrGeometry.mjs';

/** Registry name for the FAA TFR collector (admin pause/resume/interval). */
export const TFR_COLLECTOR_NAME = 'faa-tfr';

/** FAA live TFR list — JSON array of active TFR NOTAMs. */
export const FAA_TFR_URL = 'https://tfr.faa.gov/tfrapi/exportTfrList';

/**
 * Poll cadence — 15 minutes. The FAA list changes slowly (TFRs are issued/
 * cancelled over hours/days), so a 15-min cycle keeps the store fresh without
 * hammering the upstream. Exported so the collector and tests agree on one value.
 */
export const TFR_POLL_INTERVAL_MS = 15 * 60 * 1000;

/** Upstream request timeout (ms) — mirrors the proxy's other upstream fetchers. */
const TFR_TIMEOUT_MS = 30_000;

/**
 * Per-detail-XML request timeout (ms). Shorter than the list timeout — these
 * are small individual files and a stuck one shouldn't slow the whole cycle.
 */
const TFR_DETAIL_TIMEOUT_MS = 15_000;

/**
 * Concurrency cap for the per-TFR detail-XML enrichment fetches. The list feed
 * gives no coordinates; geometry is read from `detail_<id>.xml` per NOTAM.
 * Six is a polite default for a public FAA endpoint and bounds the worst-case
 * cycle wall-clock to roughly `(N / 6) × per-fetch` (~25s for 149 TFRs at 1s
 * each — well inside the 15-min cycle).
 */
const TFR_DETAIL_CONCURRENCY = 6;

/** Independent retention-prune cadence (hourly) + a short initial delay. */
const TTL_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const TTL_INITIAL_DELAY_MS = 20_000;

/** Identifying, honest User-Agent. */
const TFR_USER_AGENT = 'omniscope-proxy/1.0 (restricted-airspace/TFR layer)';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * @typedef {object} TfrRecord
 * @property {string} notam_id - FAA NOTAM id (e.g. "6/4811") — dedup key.
 * @property {string|null} name - Short label derived from the description prose.
 * @property {string|null} type - FAA type, e.g. "SECURITY" | "HAZARDS" | "VIP".
 * @property {object|null} geometry - GeoJSON polygon; null from the list endpoint.
 * @property {number|null} effective_ts - Active-window start (Unix ms), or null.
 * @property {number|null} expire_ts - Active-window end (Unix ms), or null.
 * @property {object} raw - The untouched FAA list entry (forensics/enrichment).
 */

// ---------------------------------------------------------------------------
// Pure helpers + normalizer (no network, no module state — unit-tested directly)
// ---------------------------------------------------------------------------

/** Calendar-month name → 0-based month index, for deterministic UTC parsing. */
const MONTHS = {
  january: 0, february: 1, march: 2, april: 3, may: 4, june: 5,
  july: 6, august: 7, september: 8, october: 9, november: 10, december: 11,
};

/** Matches a "<Month> <day>, <year>" date anywhere in the prose (weekday optional). */
const MONTH_DATE_RE =
  /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),\s+(\d{4})/gi;

/** Matches the leading "<Weekday>," marker that introduces the date prose. */
const WEEKDAY_RE = /(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,/;

/** Trim a value to a non-empty string, else null. */
function textOrNull(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length === 0 ? null : t;
}

/**
 * Parse the effective/expire window from a FAA TFR `description` string.
 *
 * The list endpoint encodes the active window only as prose, date-only, in one
 * of two shapes:
 *   • range:   "… <Month> <D>, <YYYY> through <Month> <D>, <YYYY> Local|UTC"
 *   • one-day: "… <Month> <D>, <YYYY> Local|UTC"
 * All "<Month> <D>, <YYYY>" tokens are extracted (in order); the FIRST is the
 * effective date (start of that UTC day) and the LAST is the expire date (END of
 * that UTC day, +1d−1ms, so a one-day or range TFR is active for the whole final
 * calendar day). Dates are parsed via Date.UTC (NOT Date.parse) to avoid
 * locale/timezone drift — the FAA "Local" qualifier names many different zones,
 * so UTC-midnight is the documented, deterministic projection (the same
 * granularity simplification ACLED/GDELT date-only events use). Returns
 * `{ effective_ts: null, expire_ts: null }` when no date can be parsed.
 *
 * @param {string} description
 * @returns {{ effective_ts: number|null, expire_ts: number|null }}
 */
export function parseTfrDates(description) {
  if (typeof description !== 'string' || description.trim() === '') {
    return { effective_ts: null, expire_ts: null };
  }

  const dates = [];
  MONTH_DATE_RE.lastIndex = 0;
  let m;
  while ((m = MONTH_DATE_RE.exec(description)) !== null) {
    const month = MONTHS[m[1].toLowerCase()];
    const day = parseInt(m[2], 10);
    const year = parseInt(m[3], 10);
    if (month === undefined || !Number.isFinite(day) || !Number.isFinite(year)) continue;
    if (day < 1 || day > 31) continue;
    const ms = Date.UTC(year, month, day);
    if (Number.isFinite(ms)) dates.push(ms);
  }

  if (dates.length === 0) return { effective_ts: null, expire_ts: null };

  const effective_ts = dates[0];
  // Expire at the END of the last named day (inclusive) so the window query
  // returns the TFR for the entire final calendar day.
  const expire_ts = dates[dates.length - 1] + ONE_DAY_MS - 1;
  return { effective_ts, expire_ts };
}

/**
 * Derive a short human label from a FAA TFR `description` by taking the portion
 * BEFORE the active-window date prose (the leading place/label, e.g.
 * "NORTHWEST FIELD, GU" from "NORTHWEST FIELD, GU, Tuesday, June 2, 2026 …").
 * Falls back to the whole trimmed string when no date marker is present.
 *
 * @param {string} description
 * @returns {string|null}
 */
export function deriveTfrName(description) {
  const s = textOrNull(description);
  if (s === null) return null;

  const cuts = [];
  const wIdx = s.search(WEEKDAY_RE);
  if (wIdx >= 0) cuts.push(wIdx);
  const mIdx = s.search(
    /\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s+\d{4}/i,
  );
  if (mIdx >= 0) cuts.push(mIdx);

  if (cuts.length === 0) return s; // no date prose — the whole string is the label

  const cut = Math.min(...cuts);
  const label = s.slice(0, cut).replace(/[,\s]+$/, '').trim();
  return label === '' ? s : label;
}

/**
 * Normalize one raw FAA TFR list entry into the compact {@link TfrRecord} the
 * `tfr_events` upsert consumes. Tolerant of the live lowercase keys
 * (notam_id/type/description) AND the legacy uppercase variants (NOTAM_ID/…) so
 * either feed shape works. Returns null (caller drops it) when there is no
 * usable notam_id — without the dedup key the row cannot be stored.
 *
 * @param {any} raw - One element of the FAA `exportTfrList` array.
 * @returns {TfrRecord|null}
 */
export function normalizeTfrEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const notamId = textOrNull(raw.notam_id) ?? textOrNull(raw.NOTAM_ID);
  if (!notamId) return null;

  const description = textOrNull(raw.description) ?? textOrNull(raw.DESCRIPTION) ?? '';
  const { effective_ts, expire_ts } = parseTfrDates(description);

  return {
    notam_id: notamId,
    name: deriveTfrName(description) ?? notamId,
    type: textOrNull(raw.type) ?? textOrNull(raw.TYPE),
    geometry: null, // list endpoint carries no coordinates
    effective_ts,
    expire_ts,
    raw,
  };
}

/**
 * Normalize + dedupe a full FAA TFR payload (a bare array, or an object with a
 * `tfrList` array) into insert-ready {@link TfrRecord}s. Drops entries without a
 * usable notam_id and dedupes by notam_id. Pure — exercised directly by the unit
 * test with real-shaped fixtures.
 *
 * @param {any} payload - The parsed FAA `exportTfrList` response.
 * @returns {TfrRecord[]}
 */
export function normalizeTfrList(payload) {
  const arr = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.tfrList)
      ? payload.tfrList
      : [];

  const out = [];
  const seen = new Set();
  for (const raw of arr) {
    const norm = normalizeTfrEntry(raw);
    if (!norm) continue;
    if (seen.has(norm.notam_id)) continue;
    seen.add(norm.notam_id);
    out.push(norm);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Module state + HTTP (the impure layer; transport is injectable for tests)
// ---------------------------------------------------------------------------

/** Last good fetched snapshot (serve-stale fallback + diagnostics/observability). */
let tfrCache = { tfrs: [], fetchedAt: null };

/**
 * Fetch the FAA list and return `{ statusCode, text }`. Thin wrapper over the
 * shared {@link fetchText} helper (IPv4-forced, timeout-guarded, gzip-decoding,
 * does NOT throw on 4xx/5xx). Swappable in tests via {@link __setTfrFetcherForTest}.
 *
 * @param {string} url
 * @returns {Promise<{ statusCode: number, text: string }>}
 */
async function defaultTfrFetch(url) {
  const { statusCode, text } = await fetchText(url, {
    headers: { 'User-Agent': TFR_USER_AGENT, Accept: 'application/json' },
    timeoutMs: TFR_TIMEOUT_MS,
  });
  return { statusCode, text };
}

let tfrFetcher = defaultTfrFetch;

/**
 * Default per-TFR detail-XML fetcher. Wraps {@link fetchText} for the same
 * IPv4/timeout/decompress guarantees as the list fetch. Does NOT throw on
 * 4xx/5xx — the enrichment step folds non-2xx into "no geometry this cycle".
 * Swappable in tests via {@link __setTfrDetailFetcherForTest}.
 *
 * @param {string} url
 * @returns {Promise<{ statusCode: number, text: string }>}
 */
async function defaultTfrDetailFetch(url) {
  const { statusCode, text } = await fetchText(url, {
    headers: { 'User-Agent': TFR_USER_AGENT, Accept: 'application/xml' },
    timeoutMs: TFR_DETAIL_TIMEOUT_MS,
  });
  return { statusCode, text };
}

let tfrDetailFetcher = defaultTfrDetailFetch;

/**
 * Sticky in-process geometry cache keyed by notam_id. Once a detail XML has
 * been fetched + parsed (success OR known no-geometry), its result is cached
 * here so subsequent cycles skip the per-TFR fetch entirely. Transport/parse
 * FAILURES are NOT cached (so a transient failure retries next cycle); only
 * confirmed outcomes go in. Bounded by the FAA's active-list size (low
 * hundreds), so unbounded growth is not a concern.
 *
 * Values:
 *   • GeoJSON Polygon — fetched + parsed, has geometry.
 *   • null            — fetched + parsed, NO usable geometry (don't retry).
 *   • (absent)        — never fetched yet, OR last fetch failed (retry).
 *
 * @type {Map<string, ({type:'Polygon',coordinates:number[][][]})|null>}
 */
const geometryCache = new Map();

/**
 * Enrich a list of normalized TFR records with per-NOTAM geometry. For each
 * record without cached geometry, fetches the detail XML
 * (`https://tfr.faa.gov/download/detail_<notamId>.xml`) and parses out a
 * polygon (or a circle approximation when only a CIR Avx is present). Bounded
 * concurrency keeps the FAA happy and the cycle wall-clock short.
 *
 * Failure-safe: a transport/non-2xx/parse failure on ONE detail leaves that
 * record's `geometry` as null (same as before this enrichment step existed)
 * and is retried next cycle; it never throws and never fails the cycle.
 *
 * @param {TfrRecord[]} records - Normalized records (with `geometry: null`).
 * @returns {Promise<TfrRecord[]>} The same records, with `geometry` populated where possible.
 */
export async function enrichWithGeometry(records) {
  if (records.length === 0) return records;

  const out = records.map((rec) => ({ ...rec }));
  const toFetch = [];
  for (const rec of out) {
    if (geometryCache.has(rec.notam_id)) {
      rec.geometry = geometryCache.get(rec.notam_id);
    } else {
      toFetch.push(rec);
    }
  }

  if (toFetch.length === 0) return out;

  const concurrency = Math.min(TFR_DETAIL_CONCURRENCY, toFetch.length);
  let cursor = 0;
  let withGeom = 0;
  let failed = 0;

  async function worker() {
    while (cursor < toFetch.length) {
      const rec = toFetch[cursor++];
      try {
        const url = tfrDetailUrl(rec.notam_id);
        const resp = await tfrDetailFetcher(url);
        if (!resp || resp.statusCode < 200 || resp.statusCode >= 300) {
          failed++;
          continue;
        }
        const parsed = parseTfrDetailXml(resp.text);
        const geom = parsed ? parsed.geometry : null;
        geometryCache.set(rec.notam_id, geom);
        rec.geometry = geom;
        if (geom) withGeom++;
      } catch (err) {
        failed++;
        // Transport error — leave geometry null + DON'T cache (retry next cycle).
        console.warn(`[tfr] detail fetch failed for ${rec.notam_id}: ${err?.message ?? err}`);
      }
    }
  }

  const workers = [];
  for (let i = 0; i < concurrency; i++) workers.push(worker());
  await Promise.all(workers);

  console.info(
    `[tfr] enrichment: ${toFetch.length} detail fetched, ${withGeom} with geometry, ${failed} failed`,
  );
  return out;
}

/**
 * Pure, synchronous read of the last good fetched snapshot
 * (`{ tfrs, fetchedAt }`). The HTTP routes read TFRs from Postgres (history-
 * aware); this in-memory snapshot is the collector's observable state + a
 * non-DB serve-stale fallback. Never triggers a fetch.
 *
 * @returns {{ tfrs: TfrRecord[], fetchedAt: number|null }}
 */
export function getTfrData() {
  return tfrCache;
}

// ---------------------------------------------------------------------------
// Collector
// ---------------------------------------------------------------------------

/**
 * Create and register the FAA TFR collector against a Postgres pool.
 *
 * Each ~15-min cycle it fetches the FAA list, normalizes + dedupes it, refreshes
 * the in-memory snapshot, and UPSERTs every NOTAM into `tfr_events`. A 5-day
 * retention prune runs on an independent hourly timer (so pausing the poll does
 * not suspend retention). Fail-safe: upstream/parse failures serve stale and do
 * NOT fail the cycle; a DB upsert failure is rethrown so the registry marks the
 * cycle failed.
 *
 * @param {import('pg').Pool} pool
 * @returns {{ stop: () => void }} Stops the independent TTL timers.
 */
export function createTfrCollector(pool) {
  let ttlInitialTimer = null;
  let ttlTimer = null;

  async function poll() {
    let resp;
    try {
      resp = await tfrFetcher(FAA_TFR_URL);
    } catch (err) {
      console.warn(
        `[tfr] FAA list fetch error — serving last good snapshot ` +
          `(${tfrCache.tfrs.length} TFRs): ${err.message}`,
      );
      return { newSnapshots: 0 };
    }

    if (!resp || resp.statusCode < 200 || resp.statusCode >= 300) {
      console.warn(
        `[tfr] FAA list HTTP ${resp?.statusCode ?? 'none'} — serving stale (${tfrCache.tfrs.length} TFRs)`,
      );
      return { newSnapshots: 0 };
    }

    let parsed;
    try {
      parsed = JSON.parse(resp.text);
    } catch (err) {
      console.warn(`[tfr] FAA list JSON parse failed — serving stale: ${err.message}`);
      return { newSnapshots: 0 };
    }

    const tfrs = normalizeTfrList(parsed);

    // Enrich each list-sourced row with geometry from its per-NOTAM detail XML.
    // The list feed carries no coordinates; without this step every row has
    // geometry: null and the frontend renders 0/N TFRs. Enrichment is sticky-
    // cached and failure-safe (per-detail failure leaves geometry null and is
    // retried next cycle — never fails the list cycle).
    const enriched = await enrichWithGeometry(tfrs);

    // Refresh the in-memory snapshot on a successful fetch+parse (even if empty —
    // an empty FAA list is legitimate). This is the serve-stale fallback.
    tfrCache = { tfrs: enriched, fetchedAt: Date.now() };

    let written;
    try {
      written = await upsertTfrEvents(pool, enriched);
    } catch (err) {
      console.error(`[tfr] upsert failed (${enriched.length} parsed):`, err.stack ?? err.message);
      throw err; // mark the cycle failed (dashboard-visible)
    }

    console.info(`[tfr] ${enriched.length} TFR(s) fetched, ${written} upserted`);
    return { newSnapshots: written };
  }

  async function runTtlCleanup() {
    try {
      const pruned = await pruneTfrEvents(pool, TFR_RETENTION_DAYS);
      if (pruned > 0) {
        console.log(
          `[tfr] TTL prune removed ${pruned} TFR(s) past the ${TFR_RETENTION_DAYS}-day replay horizon`,
        );
      }
    } catch (err) {
      console.error('[tfr] TTL prune failed:', err.message);
    }
  }

  registerCollector({
    name: TFR_COLLECTOR_NAME,
    intervalMs: TFR_POLL_INTERVAL_MS,
    enabled: true,
    poll,
  });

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

// ---------------------------------------------------------------------------
// Test-only seams (no production caller)
// ---------------------------------------------------------------------------

/**
 * Swap the upstream fetcher so tests can drive the collector with synthetic
 * responses (real-shaped fixtures) without touching the network. Pass null to
 * restore the real fetcher.
 *
 * @param {((url: string) => Promise<{ statusCode: number, text: string }>)|null} fn
 */
export function __setTfrFetcherForTest(fn) {
  tfrFetcher = fn ?? defaultTfrFetch;
}

/**
 * Swap the per-TFR detail-XML fetcher so tests can exercise the enrichment
 * pipeline (cache hits, detail fetch failures, polygon vs. circle paths)
 * without touching the network. Pass null to restore the real fetcher.
 *
 * @param {((url: string) => Promise<{ statusCode: number, text: string }>)|null} fn
 */
export function __setTfrDetailFetcherForTest(fn) {
  tfrDetailFetcher = fn ?? defaultTfrDetailFetch;
}

/** Reset the in-memory snapshot so tests start from a clean slate. */
export function __resetTfrCacheForTest() {
  tfrCache = { tfrs: [], fetchedAt: null };
}

/** Reset the per-NOTAM geometry cache so each test exercises the fetch path. */
export function __resetTfrGeometryCacheForTest() {
  geometryCache.clear();
}
