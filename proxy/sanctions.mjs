// proxy/sanctions.mjs
//
// Server-side fetch + parse + cache for the "Sanctioned Vessels" layer, backed
// by the US Treasury OFAC Specially Designated Nationals (SDN) list:
//
//   https://www.treasury.gov/ofac/downloads/sdn.csv   (HTTP 200, NO CORS)
//
// treasury.gov sends no CORS headers, so the browser cannot fetch it directly —
// this proxy does. The SDN CSV is ~6 MB and updates only a few times a week, so
// it is refreshed at most once a day and served from one shared in-memory cache.
//
// Pipeline: fetch CSV → parse rows (RFC-4180-ish, the file uses `-0-` for empty
// fields and quotes fields containing commas) → keep rows whose SDN_TYPE
// (column index 2) is "vessel" → pull the IMO (and any MMSI) out of the free-text
// REMARKS column → emit a vessel list plus IMO/MMSI lookup indexes the frontend
// uses to flag a live ship as sanctioned.
//
// Fail-safe / polite-client semantics mirror launches.mjs + vesselfinderSource.mjs:
//   • one shared module-level cache (the route + the startup warm-up read it),
//   • an in-flight promise guard coalescing concurrent refreshers,
//   • doFetch() NEVER throws — on any network error, non-2xx, 429, or empty/bad
//     parse it logs and keeps the last good cache (serve-stale),
//   • a 429 arms a Retry-After backoff window,
//   • an identifying User-Agent,
//   • lazy-refresh-on-stale: the read path triggers a background refresh only
//     when the cache is older than the 24 h TTL (no fast poller).

import { fetchText, parseRetryAfter } from './httpFetch.mjs';

/** OFAC SDN list — full CSV (all SDN types; we filter to vessels). */
export const SDN_CSV_URL = 'https://www.treasury.gov/ofac/downloads/sdn.csv';

/** Refresh cadence / staleness horizon — 24 h (OFAC updates a few times/week). */
export const SANCTIONS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/** Minimum gap between fetch ATTEMPTS after a failure, so a sick upstream isn't hammered. */
const SANCTIONS_ERROR_RETRY_MS = 15 * 60 * 1000;

/** Upstream timeout — the SDN CSV is ~6 MB, so allow a generous window. */
const SANCTIONS_TIMEOUT_MS = 60_000;

/** Default 429 backoff when no parseable Retry-After is present. */
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 60 * 60 * 1000;

/** Identifying, honest User-Agent. */
const SANCTIONS_USER_AGENT = 'omniscope-proxy/1.0 (+sanctioned-vessels layer; OFAC SDN)';

/** SDN CSV column indexes (the file has NO header row). */
const COL = { ID: 0, NAME: 1, TYPE: 2, PROGRAM: 3, REMARKS: 11 };

/**
 * @typedef {object} SanctionedVessel
 * @property {string|null} name - Vessel name (SDN_NAME), or null.
 * @property {string|null} imo - 7-digit IMO parsed from REMARKS, or null if none.
 * @property {string|null} mmsi - 9-digit MMSI parsed from REMARKS, or null if none.
 * @property {string|null} program - OFAC sanction program code(s), e.g. "RUSSIA-EO13662".
 * @property {string[]} raw - The original CSV row columns (traceability / nothing lost).
 */

/**
 * @typedef {object} SanctionsResult
 * @property {SanctionedVessel[]} vessels - All vessel-type SDN rows (IMO may be null).
 * @property {Record<string, SanctionedVessel>} byImo - Index of vessels that have an IMO, keyed by IMO.
 * @property {Record<string, SanctionedVessel>} byMmsi - Index of vessels that have an MMSI, keyed by MMSI (additive).
 * @property {number|null} fetchedAt - Epoch ms of the last successful fetch, or null if none yet.
 */

// ---------------------------------------------------------------------------
// Pure parsing + normalization (no network / no module state — unit-tested)
// ---------------------------------------------------------------------------

/**
 * Parse CSV text into an array of row arrays. RFC-4180-ish: handles
 * double-quoted fields (with `""` escaping) that may contain commas and
 * newlines, bare unquoted fields, and CRLF or LF line endings. The OFAC SDN
 * file mixes unquoted numeric IDs with quoted text fields, so this tolerates
 * both. A trailing newline does not produce a spurious empty row.
 *
 * @param {string} text - Raw CSV text.
 * @returns {string[][]} Rows, each an array of field strings.
 */
export function parseCsv(text) {
  /** @type {string[][]} */
  const rows = [];
  /** @type {string[]} */
  let row = [];
  let field = '';
  let inQuotes = false;
  const s = String(text ?? '');
  const n = s.length;

  for (let i = 0; i < n; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } // escaped quote
        else { inQuotes = false; }
      } else {
        field += c;
      }
      continue;
    }
    if (c === '"') { inQuotes = true; continue; }
    if (c === ',') { row.push(field); field = ''; continue; }
    if (c === '\r') { continue; }
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    field += c;
  }
  // Flush the final field/row when the text does not end with a newline.
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

/**
 * Clean a raw SDN field: trim it and map OFAC's empty sentinel `-0-` (and the
 * empty string) to null.
 *
 * @param {unknown} v
 * @returns {string|null}
 */
export function cleanField(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (t === '' || t === '-0-') return null;
  return t;
}

/**
 * Extract a 7-digit IMO number from an SDN REMARKS string. OFAC writes it as
 * e.g. "Vessel Registration Identification IMO 9229843 (vessel) [RUSSIA…]".
 * Tolerant of the separator after "IMO" (space, colon, `#`, or none) but
 * requires EXACTLY 7 digits not part of a longer number, so an 8+ digit token
 * is rejected. Returns the first match, or null.
 *
 * @param {string|null|undefined} remarks
 * @returns {string|null}
 */
export function extractImo(remarks) {
  if (typeof remarks !== 'string') return null;
  const m = remarks.match(/\bIMO\b[^0-9]{0,5}(\d{7})(?!\d)/i);
  return m ? m[1] : null;
}

/**
 * Extract a 9-digit MMSI from an SDN REMARKS string (e.g. "MMSI 273345710").
 * Less common / less reliable than IMO, captured opportunistically. Requires
 * exactly 9 digits not part of a longer number. Returns the first match, or null.
 *
 * @param {string|null|undefined} remarks
 * @returns {string|null}
 */
export function extractMmsi(remarks) {
  if (typeof remarks !== 'string') return null;
  const m = remarks.match(/\bMMSI\b[^0-9]{0,5}(\d{9})(?!\d)/i);
  return m ? m[1] : null;
}

/**
 * Normalize parsed SDN rows into the vessel list + lookup indexes. Keeps only
 * rows whose SDN_TYPE column (index 2) is "vessel" (case-insensitive), parses
 * the IMO/MMSI out of REMARKS, and builds the byImo / byMmsi indexes from the
 * vessels that have those identifiers. Pure — exercised directly by the tests
 * with a representative fixture.
 *
 * @param {string[][]} rows - Parsed CSV rows (from {@link parseCsv}).
 * @returns {{vessels: SanctionedVessel[], byImo: Record<string, SanctionedVessel>, byMmsi: Record<string, SanctionedVessel>}}
 */
export function normalizeSdnVessels(rows) {
  /** @type {SanctionedVessel[]} */
  const vessels = [];
  /** @type {Record<string, SanctionedVessel>} */
  const byImo = {};
  /** @type {Record<string, SanctionedVessel>} */
  const byMmsi = {};

  if (!Array.isArray(rows)) return { vessels, byImo, byMmsi };

  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const type = cleanField(row[COL.TYPE]);
    if (!type || type.toLowerCase() !== 'vessel') continue;

    const remarks = cleanField(row[COL.REMARKS]) ?? '';
    const imo = extractImo(remarks);
    const mmsi = extractMmsi(remarks);

    /** @type {SanctionedVessel} */
    const vessel = {
      name: cleanField(row[COL.NAME]),
      imo,
      mmsi,
      program: cleanField(row[COL.PROGRAM]),
      raw: row,
    };
    vessels.push(vessel);
    if (imo) byImo[imo] = vessel;
    if (mmsi) byMmsi[mmsi] = vessel;
  }

  return { vessels, byImo, byMmsi };
}

// ---------------------------------------------------------------------------
// Module state + fetch (impure; transport is injectable for tests)
// ---------------------------------------------------------------------------

/** Last GOOD result. Only a successful fetch overwrites it; failures keep it. */
let sanctionsCache = { vessels: [], byImo: {}, byMmsi: {}, fetchedAt: null };
/** Epoch ms of the last successful refresh (0 until first success). */
let sanctionsCacheTime = 0;
/** In-flight refresh promise — coalesces concurrent callers. */
let sanctionsFetchPromise = null;
/** Epoch ms of the last fetch ATTEMPT start (failure backoff gate). */
let sanctionsLastAttempt = 0;
/** Epoch ms until which the upstream is in 429 backoff (0 = none). */
let sanctionsRateLimitedUntil = 0;

/**
 * Default transport: GET the SDN CSV via the shared text fetcher and return
 * `{ statusCode, headers, text }`. Swappable in tests.
 *
 * @returns {Promise<import('./httpFetch.mjs').TextResponse>}
 */
function defaultFetcher() {
  return fetchText(SDN_CSV_URL, {
    headers: { 'User-Agent': SANCTIONS_USER_AGENT, Accept: 'text/csv, text/plain, */*' },
    timeoutMs: SANCTIONS_TIMEOUT_MS,
  });
}

let fetcher = defaultFetcher;

/**
 * Fetch + parse the SDN list and update module state. NEVER throws — on any
 * failure it logs and returns the last good cache (serve-stale).
 *
 * @returns {Promise<SanctionsResult>}
 */
async function doFetch() {
  const now = Date.now();
  sanctionsLastAttempt = now;

  if (now < sanctionsRateLimitedUntil) {
    console.warn(
      `[sanctions] 429 backoff active (${Math.round((sanctionsRateLimitedUntil - now) / 1000)}s left) — ` +
        `serving cached (${sanctionsCache.vessels.length} vessels)`,
    );
    return sanctionsCache;
  }

  let resp;
  try {
    resp = await fetcher();
  } catch (err) {
    console.warn(
      `[sanctions] upstream fetch error — serving last good cache ` +
        `(${sanctionsCache.vessels.length} vessels): ${err.message}`,
    );
    return sanctionsCache;
  }

  if (resp.statusCode === 429) {
    const backoffMs = parseRetryAfter(resp.headers?.['retry-after']) ?? DEFAULT_RATE_LIMIT_BACKOFF_MS;
    sanctionsRateLimitedUntil = Date.now() + backoffMs;
    console.warn(
      `[sanctions] HTTP 429 — backing off ${Math.round(backoffMs / 1000)}s, ` +
        `serving cached (${sanctionsCache.vessels.length} vessels)`,
    );
    return sanctionsCache;
  }

  if (resp.statusCode < 200 || resp.statusCode >= 300) {
    console.warn(
      `[sanctions] HTTP ${resp.statusCode} — serving last good cache (${sanctionsCache.vessels.length} vessels)`,
    );
    return sanctionsCache;
  }

  const rows = parseCsv(resp.text);
  const { vessels, byImo, byMmsi } = normalizeSdnVessels(rows);

  // Guard against a transient bad/empty parse silently zeroing a good cache.
  if (vessels.length === 0) {
    console.warn(
      `[sanctions] parsed 0 vessels from ${rows.length} rows — serving last good cache ` +
        `(${sanctionsCache.vessels.length} vessels)`,
    );
    return sanctionsCache;
  }

  const fetchedAt = Date.now();
  sanctionsCache = { vessels, byImo, byMmsi, fetchedAt };
  sanctionsCacheTime = fetchedAt;
  sanctionsRateLimitedUntil = 0;
  console.info(
    `[sanctions] cached ${vessels.length} vessels ` +
      `(${Object.keys(byImo).length} with IMO, ${Object.keys(byMmsi).length} with MMSI) ` +
      `at ${new Date(fetchedAt).toISOString()}`,
  );
  return sanctionsCache;
}

/**
 * Start (or join) the shared in-flight refresh. The promise is cleared when it
 * settles so a later refresh after the TTL fetches fresh.
 *
 * @returns {Promise<SanctionsResult>}
 */
function fetchOnce() {
  if (sanctionsFetchPromise) return sanctionsFetchPromise;
  sanctionsFetchPromise = doFetch().finally(() => {
    sanctionsFetchPromise = null;
  });
  return sanctionsFetchPromise;
}

/**
 * Whether the cache is empty or older than {@link SANCTIONS_CACHE_TTL_MS}.
 *
 * @returns {boolean}
 */
export function isSanctionsCacheStale() {
  return sanctionsCache.fetchedAt === null || Date.now() - sanctionsCacheTime >= SANCTIONS_CACHE_TTL_MS;
}

/**
 * Trigger a background refresh iff the cache is stale, no refresh is already in
 * flight, we are not in a 429 backoff, and the last attempt was long enough ago
 * (failure backoff). Fire-and-forget — never blocks the request path.
 */
function maybeBackgroundRefresh() {
  const now = Date.now();
  if (sanctionsFetchPromise) return;
  if (now < sanctionsRateLimitedUntil) return;
  if (!isSanctionsCacheStale()) return;
  if (now - sanctionsLastAttempt < SANCTIONS_ERROR_RETRY_MS) return;
  void fetchOnce();
}

/**
 * Synchronous, non-blocking cache read for the `GET /api/sanctions/vessels`
 * route. Returns the last good snapshot immediately and lazily kicks off a
 * background refresh when the cache has gone stale (older than the 24 h TTL) —
 * so a long-running server stays current with no fast poller. Before the first
 * successful fetch it returns `{ vessels: [], byImo: {}, byMmsi: {}, fetchedAt: null }`.
 *
 * @returns {SanctionsResult}
 */
export function getSanctionsData() {
  maybeBackgroundRefresh();
  return sanctionsCache;
}

/**
 * Force a refresh and prime the shared cache (used by the startup warm-up).
 * Coalesces onto any in-flight refresh. Never throws.
 *
 * @returns {Promise<SanctionsResult>}
 */
export async function refreshSanctionsData() {
  return fetchOnce();
}

// ---------------------------------------------------------------------------
// Test-only seams (no production caller)
// ---------------------------------------------------------------------------

/**
 * Swap the upstream fetcher so tests can drive doFetch() with synthetic
 * `{ statusCode, headers, text }` responses without touching the network. Pass
 * null to restore the real fetcher.
 *
 * @param {(() => Promise<import('./httpFetch.mjs').TextResponse>)|null} fn
 */
export function __setSanctionsFetcherForTest(fn) {
  fetcher = fn ?? defaultFetcher;
}

/** Reset all module cache state so tests start from a clean slate. */
export function __resetSanctionsCacheForTest() {
  sanctionsCache = { vessels: [], byImo: {}, byMmsi: {}, fetchedAt: null };
  sanctionsCacheTime = 0;
  sanctionsFetchPromise = null;
  sanctionsLastAttempt = 0;
  sanctionsRateLimitedUntil = 0;
}
