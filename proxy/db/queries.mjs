// Read queries for the flight HTTP API plus the row → adsb.lol-shape mapper.
//
// All endpoints that return "current state" reuse the same DISTINCT ON pattern
// (latest snapshot per hex within a time window) so the response shape exactly
// matches `airplanesLiveResponseSchema` on the frontend: { ac, total, now, ... }.

import { haversineMeters, boundingBox } from './geo.mjs';
import {
  FLIGHT_ROLLUP_BUCKET_SEC,
  SHIP_ROLLUP_BUCKET_SEC,
  ROLLUP_RETENTION_HOURS,
} from './rollupConfig.mjs';
import { HISTORY_RETENTION_DAYS } from '../config.mjs';

// Columns selected for every "state" query, joining the latest snapshot with
// its dimension row.
const STATE_COLUMNS = `
  s.hex, s.lat, s.lon, s.alt, s.gs, s.track, s.baro_rate, s.squawk, s.ts,
  f.callsign, f.registration, f.type, f.db_flags`;

// Max snapshot points returned per aircraft in a trails response. Caps the
// payload for long windows (e.g. a 600s window at a 5s collector cadence would
// otherwise yield ~120 points each).
const TRAIL_MAX_POINTS = 50;

// Hard ceiling on the trails query's server-side execution time. This endpoint
// is polled every 5s by every connected client, so a runaway scan must never
// pin a connection — the query is cancelled and surfaced as an error instead.
const TRAIL_STATEMENT_TIMEOUT_MS = 5_000;

// Per-statement work_mem for the heavy sort/DISTINCT-ON queries (trails +
// playback windows). At the 4 MB server default these all spill their sorts to
// temp files on disk (28–150 MB per the 2026-05-31 audit / notepad p11); 64 MB
// keeps a typical window's sort in RAM, cutting temp I/O and latency. Applied
// per-statement via `SET LOCAL` inside each query's transaction (NOT globally —
// max_connections=100 × a large global work_mem risks OOM); it auto-reverts on
// COMMIT/ROLLBACK so the pooled connection never carries it back. Note Postgres
// grants work_mem PER sort node and per parallel worker, so a parallel window
// query may use a small multiple of this; the pool cap (max=10) bounds the total.
const HEAVY_QUERY_WORK_MEM = '64MB';

/**
 * Latest position per aircraft strictly BEFORE `tsMs`, within a 60s lookback
 * window. Foundation for the time-travel scrubber.
 *
 * @param {import('pg').Pool} pool
 * @param {number} tsMs - Target time as Unix milliseconds
 * @returns {Promise<object[]>} Raw joined rows (one per hex)
 */
export async function getStateAt(pool, tsMs) {
  const { rows } = await pool.query(`
    SELECT DISTINCT ON (s.hex) ${STATE_COLUMNS}
    FROM flight_snapshots s
    JOIN flights f ON f.hex = s.hex
    WHERE s.ts <= to_timestamp($1::double precision / 1000.0)
      AND s.ts > to_timestamp($1::double precision / 1000.0) - interval '60 seconds'
    ORDER BY s.hex, s.ts DESC`, [tsMs]);
  return rows;
}

/**
 * Full snapshot history for a single aircraft over the last `minutes` minutes.
 *
 * @param {import('pg').Pool} pool
 * @param {string} hex - ICAO24 hex (lowercase)
 * @param {number} minutes - Lookback window in minutes (caller caps the max)
 * @returns {Promise<Array<{ts:number, lat:number, lon:number, alt:number|null, gs:number|null, track:number|null}>>}
 *   Points ordered oldest → newest; `ts` is Unix milliseconds
 */
export async function getHistory(pool, hex, minutes) {
  const { rows } = await pool.query(`
    SELECT ts, lat, lon, alt, gs, track
    FROM flight_snapshots
    WHERE hex = $1 AND ts > now() - ($2::double precision * interval '1 minute')
    ORDER BY ts ASC`, [hex, minutes]);
  return rows.map((r) => ({
    ts: new Date(r.ts).getTime(),
    lat: r.lat,
    lon: r.lon,
    alt: r.alt,
    gs: r.gs,
    track: r.track,
  }));
}

/**
 * Recent position trails for every *moving* aircraft, for the live trail overlay.
 *
 * A single query joins each aircraft's dimension row (filtered to `last_gs >=
 * minSpeedKts`, which drops stationary/parked aircraft) with its snapshots over
 * the last `seconds` seconds, keeping at most {@link TRAIL_MAX_POINTS} per
 * aircraft (newest first) via a window function. Rows arrive ordered by
 * `(hex, ts DESC)` and are collapsed into one `{hex, points}` object per
 * aircraft in a single linear pass.
 *
 * The optional `mode` mirrors the flight map's three modes so the trail overlay
 * matches the visible aircraft set:
 * - `'global'` (default): every moving aircraft worldwide.
 * - `'military'`: only `db_flags & 1` aircraft.
 * - `'viewport'`: only aircraft whose *latest* position falls inside the circle
 *   of `radiusNm` around `(lat, lon)`. A bounding-box SQL pre-filter narrows the
 *   candidate hexes (matched on each aircraft's newest snapshot), then an exact
 *   haversine check on the head point trims to the true great-circle radius —
 *   the same two-stage approach as {@link getViewport}.
 *
 * Runs inside a transaction with a `SET LOCAL statement_timeout` so a runaway
 * scan is cancelled at {@link TRAIL_STATEMENT_TIMEOUT_MS} rather than holding a
 * pooled connection. `SET LOCAL` auto-reverts on COMMIT/ROLLBACK, so the
 * connection never carries the timeout back into the pool.
 *
 * @param {import('pg').Pool} pool
 * @param {number} seconds - Lookback window in seconds (caller clamps to 1–600)
 * @param {number} minSpeedKts - Minimum last-known ground speed in knots
 *   (caller clamps to 1–500; aircraft with NULL/below this are excluded)
 * @param {{mode?: 'global'|'military'|'viewport', lat?: number, lon?: number, radiusNm?: number}} [opts]
 *   Flight-mode filter. `lat`/`lon`/`radiusNm` are only consulted for `'viewport'`.
 * @returns {Promise<Array<{hex: string, points: Array<{ts:number, lat:number, lon:number}>}>>}
 *   One entry per aircraft; `points` are newest→oldest, `ts` in Unix milliseconds
 */
export async function getTrails(pool, seconds, minSpeedKts, opts = {}) {
  const { mode = 'global', lat, lon, radiusNm } = opts;
  const isViewport =
    mode === 'viewport' &&
    Number.isFinite(lat) && Number.isFinite(lon) &&
    Number.isFinite(radiusNm) && radiusNm > 0;

  const params = [seconds, minSpeedKts, TRAIL_MAX_POINTS];
  const militaryClause = mode === 'military' ? 'AND (f.db_flags & 1) <> 0' : '';

  // Optional viewport stage: keep only hexes whose newest snapshot (rn = 1) is
  // inside the bounding box. Built as a CTE that the main query inner-joins on.
  let viewportCte = '';
  let viewportJoin = '';
  if (isViewport) {
    const { latMin, latMax, lonMin, lonMax, dLon } = boundingBox(lat, lon, radiusNm);
    params.push(Math.max(-90, latMin), Math.min(90, latMax)); // $4, $5
    let lonClause = '';
    const spansGlobe = dLon >= 180 || latMin <= -90 || latMax >= 90;
    if (!spansGlobe) {
      if (lonMin < -180 || lonMax > 180) {
        // Box crosses the antimeridian: normalize and match either wrapped side.
        const wrappedMin = ((lonMin + 540) % 360) - 180;
        const wrappedMax = ((lonMax + 540) % 360) - 180;
        params.push(wrappedMin, wrappedMax); // $6, $7
        lonClause = `AND (lon >= $6 OR lon <= $7)`;
      } else {
        params.push(lonMin, lonMax); // $6, $7
        lonClause = `AND lon BETWEEN $6 AND $7`;
      }
    }
    viewportCte = `, in_view AS (
        SELECT hex FROM recent
        WHERE rn = 1 AND lat BETWEEN $4 AND $5 ${lonClause}
      )`;
    viewportJoin = 'JOIN in_view v ON v.hex = recent.hex';
  }

  const client = await pool.connect();
  let rows;
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL statement_timeout = ${TRAIL_STATEMENT_TIMEOUT_MS}`);
    await client.query(`SET LOCAL work_mem = '${HEAVY_QUERY_WORK_MEM}'`);
    ({ rows } = await client.query(`
      WITH recent AS (
        SELECT
          s.hex, s.ts, s.lat, s.lon,
          row_number() OVER (PARTITION BY s.hex ORDER BY s.ts DESC) AS rn
        FROM flight_snapshots s
        JOIN flights f ON f.hex = s.hex
        WHERE f.last_gs >= $2
          AND s.ts > now() - ($1::double precision * interval '1 second')
          ${militaryClause}
      )${viewportCte}
      SELECT recent.hex, recent.ts, recent.lat, recent.lon
      FROM recent
      ${viewportJoin}
      WHERE recent.rn <= $3
      ORDER BY recent.hex, recent.ts DESC`, params));
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* connection already broken; pool will discard */ }
    throw err;
  } finally {
    client.release();
  }

  // Rows are grouped by hex (ts DESC within each) — collapse consecutive
  // same-hex rows into one trail without an intermediate per-hex Map.
  const trails = [];
  let current = null;
  for (const r of rows) {
    if (current === null || current.hex !== r.hex) {
      current = { hex: r.hex, points: [] };
      trails.push(current);
    }
    current.points.push({ ts: new Date(r.ts).getTime(), lat: r.lat, lon: r.lon });
  }

  // Exact haversine refinement on each trail's head (newest) point — the bbox
  // pre-filter above is a superset of the true circle.
  if (isViewport) {
    const radiusM = radiusNm * 1852;
    return trails.filter((t) => {
      const head = t.points[0];
      return head && haversineMeters(lat, lon, head.lat, head.lon) <= radiusM;
    });
  }
  return trails;
}

// ---------------------------------------------------------------------------
// Backend-downsampled global trails  (/api/flights/trails  —  new design)
// ---------------------------------------------------------------------------

/**
 * Collapse raw (hex, ts, lat, lon, db_flags) rows — already sorted by
 * (hex ASC, ts ASC) — into one `{hex, dbFlags, points}` object per aircraft.
 * Exported so unit tests can exercise the grouping logic independently of a
 * live database connection.
 *
 * `db_flags` is the same for every row of a given hex (it lives in the flights
 * dimension table, keyed by hex).  We capture it from the first row per hex
 * and default to 0 when absent (queries that do not JOIN the dimension table).
 *
 * @param {Array<{hex:string, ts:Date|string, lat:number, lon:number, db_flags?:number}>} rows
 *   Database rows ordered by hex ASC, then ts ASC within each hex.
 * @returns {Array<{hex:string, dbFlags:number, points:Array<{ts:number,lat:number,lon:number}>}>}
 *   One entry per aircraft; `points` are oldest→newest, `ts` in Unix ms.
 */
export function collapseDownsampledRows(rows) {
  const trails = [];
  let current = null;
  for (const r of rows) {
    if (current === null || current.hex !== r.hex) {
      current = { hex: r.hex, dbFlags: r.db_flags ?? 0, points: [] };
      trails.push(current);
    }
    current.points.push({ ts: new Date(r.ts).getTime(), lat: r.lat, lon: r.lon });
  }
  return trails;
}

/**
 * Backend-downsampled position trails for the global trail overlay.
 *
 * Returns one representative point per (hex, N-minute bucket) over a rolling
 * window for every aircraft that was recently moving.  This keeps the per-aircraft
 * point count small and bounded (≤ ⌈windowMin / bucketMin⌉ points) regardless
 * of how dense the collector's sampling rate is, making it safe to render for
 * thousands of aircraft simultaneously.
 *
 * The SQL uses `DISTINCT ON (hex, bucket_floor)` with `ORDER BY … ts ASC` so
 * the *earliest* snapshot in each bucket is kept as the representative point;
 * rows arrive in (hex ASC, ts ASC) order and are collapsed in a single linear
 * pass — no intermediate Map, no sort.
 *
 * @param {import('pg').Pool} pool
 * @param {{bucketMin?: number, windowMin?: number, minSpeedKts?: number}} [opts]
 *   - `bucketMin`   — bucket width in minutes  (default 30, caller clamps to 1–60)
 *   - `windowMin`   — lookback window in minutes (default 120, caller clamps to 1–180)
 *   - `minSpeedKts` — last-known ground speed floor; aircraft below this are excluded
 *     (default 1 kt, caller clamps to 1–500)
 * @returns {Promise<Array<{hex:string, dbFlags:number, points:Array<{ts:number,lat:number,lon:number}>}>>}
 *   One entry per aircraft; `points` are **oldest→newest**, `ts` in Unix ms.
 *   `dbFlags` is the aircraft's flag bitfield (1=military, 2=interesting) from the
 *   flights dimension table — same value for all points in a trail.
 */
export async function getDownsampledTrails(pool, opts = {}) {
  const bucketMin = opts.bucketMin ?? 30;
  const windowMin = opts.windowMin ?? 120;
  const minSpeedKts = opts.minSpeedKts ?? 1;

  // bucketSec drives the bucket-floor expression: floor(epoch / bucketSec)
  const bucketSec = bucketMin * 60;

  // DISTINCT ON (hex, bucket_floor) keeps the earliest ts per (hex, bucket),
  // giving one sparse representative point per aircraft per time bucket.
  // ORDER BY must lead with the DISTINCT ON expressions; the tiebreaker ts ASC
  // ensures we keep the oldest snapshot in each bucket.
  // Resulting rows are already in (hex ASC, bucket ASC → ts ASC) order.
  const { rows } = await pool.query(`
    SELECT DISTINCT ON (s.hex, floor(EXTRACT(EPOCH FROM s.ts) / $1::double precision)::bigint)
      s.hex,
      s.ts,
      s.lat,
      s.lon,
      f.db_flags
    FROM flight_snapshots s
    JOIN flights f ON f.hex = s.hex
    WHERE s.ts > now() - ($2::double precision * interval '1 minute')
      AND f.last_gs >= $3
      AND s.lat  IS NOT NULL
      AND s.lon  IS NOT NULL
    ORDER BY
      s.hex,
      floor(EXTRACT(EPOCH FROM s.ts) / $1::double precision)::bigint,
      s.ts ASC`,
    [bucketSec, windowMin, minSpeedKts],
  );

  return collapseDownsampledRows(rows);
}

// ---------------------------------------------------------------------------
// Backend-downsampled global ship trails  (/api/ships/trails)
// ---------------------------------------------------------------------------

// Statement timeout for ship trail queries (between dense-trail 5s and window 10s).
const SHIP_TRAIL_STATEMENT_TIMEOUT_MS = 8_000;

/**
 * Collapse raw (mmsi, ts, lat, lon) rows — already sorted by (mmsi ASC, ts ASC)
 * — into one `{mmsi, points}` object per vessel.  Exported for unit testing.
 *
 * @param {Array<{mmsi:string, ts:Date|string, lat:number, lon:number}>} rows
 *   Database rows ordered by mmsi ASC, then ts ASC within each mmsi.
 * @returns {Array<{mmsi:string, points:Array<{ts:number,lat:number,lon:number}>}>}
 *   One entry per vessel; `points` are oldest→newest, `ts` in Unix ms.
 */
export function collapseShipDownsampledRows(rows) {
  const trails = [];
  let current = null;
  for (const r of rows) {
    if (current === null || current.mmsi !== r.mmsi) {
      current = { mmsi: r.mmsi, points: [] };
      trails.push(current);
    }
    current.points.push({ ts: new Date(r.ts).getTime(), lat: r.lat, lon: r.lon });
  }
  return trails;
}

/**
 * Backend-downsampled position trails for the global ship trail overlay.
 *
 * Returns one representative point per (mmsi, N-second bucket) over a rolling
 * window for every vessel recently seen.  Uses `DISTINCT ON` with `ORDER BY …
 * ts ASC` so the *earliest* snapshot in each bucket is the representative point.
 *
 * Ships move slowly and AIS is sparse (one message per 2–10 minutes for slow
 * vessels), so the default bucket is 60 s and the default window is 180 minutes.
 * At defaults the theoretical maximum is 180 points per vessel (180 min × 60 s
 * per bucket), though sparse AIS reporting keeps the practical count far lower.
 *
 * Runs inside a transaction with `SET LOCAL statement_timeout` so a runaway
 * scan is cancelled at {@link SHIP_TRAIL_STATEMENT_TIMEOUT_MS}.
 *
 * @param {import('pg').Pool} pool
 * @param {{
 *   bucketSec?: number,
 *   windowMin?: number,
 *   minSog?: number,
 *   bbox?: { minLat: number, maxLat: number, minLon: number, maxLon: number } | null,
 * }} [opts]
 *   - `bucketSec` — bucket width in seconds (default 60, caller clamps to 10–3600)
 *   - `windowMin` — lookback window in minutes (default 180, caller clamps to 10–360)
 *   - `minSog`    — minimum speed-over-ground in knots to include (default 0 = all vessels)
 *   - `bbox`      — optional geographic bounding-box filter
 * @returns {Promise<Array<{mmsi:string, points:Array<{ts:number,lat:number,lon:number}>}>>}
 *   One entry per vessel; `points` are **oldest→newest**, `ts` in Unix ms.
 */
export async function getShipDownsampledTrails(pool, opts = {}) {
  const {
    bucketSec = 60,
    windowMin = 180,
    minSog = 0,
    bbox = null,
  } = opts;

  // $1 = bucketSec, $2 = windowMin, next slots for optional speed + bbox
  const params = [bucketSec, windowMin];
  let nextParam = 3;

  let sogClause = '';
  if (minSog > 0) {
    params.push(minSog);
    sogClause = `AND s.sog >= ${nextParam}`;
    nextParam++;
  }

  const { clause: bboxClause, params: bboxParams } = buildBboxClause(bbox, nextParam);
  params.push(...bboxParams);

  const client = await pool.connect();
  let rows;
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL statement_timeout = ${SHIP_TRAIL_STATEMENT_TIMEOUT_MS}`);
    await client.query(`SET LOCAL work_mem = '${HEAVY_QUERY_WORK_MEM}'`);
    ({ rows } = await client.query(
      `SELECT DISTINCT ON (s.mmsi, floor(EXTRACT(EPOCH FROM s.ts) / $1::double precision)::bigint)` +
      `  s.mmsi, s.ts, s.lat, s.lon` +
      ` FROM ship_snapshots s` +
      ` WHERE s.ts > now() - ($2::double precision * interval '1 minute')` +
      `   AND s.lat IS NOT NULL` +
      `   AND s.lon IS NOT NULL` +
      `   ${sogClause}` +
      `   ${bboxClause}` +
      ` ORDER BY` +
      `   s.mmsi,` +
      `   floor(EXTRACT(EPOCH FROM s.ts) / $1::double precision)::bigint,` +
      `   s.ts ASC`,
      params,
    ));
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* discard */ }
    throw err;
  } finally {
    client.release();
  }

  return collapseShipDownsampledRows(rows);
}

/**
 * Database statistics for the debug endpoint.
 *
 * @param {import('pg').Pool} pool
 * @returns {Promise<{total_aircraft:number, total_snapshots:number, oldest_snapshot:string|null, newest_snapshot:string|null, db_size_mb:number}>}
 */
export async function getDbStats(pool) {
  const { rows } = await pool.query(`
    SELECT
      (SELECT count(*) FROM flights)          AS total_aircraft,
      (SELECT count(*) FROM flight_snapshots) AS total_snapshots,
      (SELECT min(ts) FROM flight_snapshots)  AS oldest_snapshot,
      (SELECT max(ts) FROM flight_snapshots)  AS newest_snapshot,
      round((pg_database_size(current_database()) / 1024.0 / 1024.0)::numeric, 2) AS db_size_mb`);
  const r = rows[0];
  return {
    total_aircraft: Number(r.total_aircraft),
    total_snapshots: Number(r.total_snapshots),
    oldest_snapshot: r.oldest_snapshot ? new Date(r.oldest_snapshot).toISOString() : null,
    newest_snapshot: r.newest_snapshot ? new Date(r.newest_snapshot).toISOString() : null,
    db_size_mb: Number(r.db_size_mb),
  };
}

/**
 * Map DB rows to the adsb.lol/airplanes.live `/v2` response shape so the
 * frontend's existing parser ({@link airplanesLiveResponseSchema}) consumes it
 * unchanged. Units are preserved as upstream emits them: alt_baro in feet,
 * gs in knots, baro_rate in ft/min, track in degrees.
 *
 * @param {object[]} rows - Rows from a "state" query (must include `ts` + dimension fields)
 * @returns {{ac: object[], msg: string, now: number, ctime: number, ptime: number, total: number}}
 */
export function rowsToAircraftResponse(rows) {
  const nowMs = Date.now();
  const ac = rows.map((r) => {
    const tsMs = new Date(r.ts).getTime();
    const aircraft = {
      hex: r.hex,
      lat: r.lat,
      lon: r.lon,
      alt_baro: r.alt == null ? null : r.alt,
      dbFlags: r.db_flags ?? 0,
      seen: Math.max(0, Math.round((nowMs - tsMs) / 1000)),
    };
    if (r.callsign) aircraft.flight = r.callsign;
    if (r.registration) aircraft.r = r.registration;
    if (r.type) aircraft.t = r.type;
    if (r.gs != null) aircraft.gs = r.gs;
    if (r.track != null) aircraft.track = r.track;
    if (r.baro_rate != null) aircraft.baro_rate = r.baro_rate;
    if (r.squawk) aircraft.squawk = r.squawk;
    return aircraft;
  });
  return { ac, msg: 'No error', now: nowMs, ctime: nowMs, ptime: 0, total: ac.length };
}

// ---------------------------------------------------------------------------
// Live GPS-jamming detection (db/jammingCollector.mjs + /api/gpsjam/live)
// ---------------------------------------------------------------------------

/**
 * Latest snapshot per aircraft within the last `minutes` minutes that carries a
 * navigation-integrity reading (`nic` or `nac_p`). Returns exactly one row per
 * aircraft — its most recent in-window position — so the jamming aggregation
 * counts distinct aircraft per hex rather than raw snapshots.
 *
 * @param {import('pg').Pool} pool
 * @param {number} minutes - Rolling window length (caller clamps the max)
 * @returns {Promise<Array<{hex:string, lat:number, lon:number, nic:number|null, nac_p:number|null}>>}
 */
export async function getRecentIntegrity(pool, minutes) {
  const { rows } = await pool.query(`
    SELECT DISTINCT ON (hex) hex, lat, lon, nic, nac_p
    FROM flight_snapshots
    WHERE ts > now() - ($1::double precision * interval '1 minute')
      AND (nic IS NOT NULL OR nac_p IS NOT NULL)
    ORDER BY hex, ts DESC`, [minutes]);
  return rows;
}

/**
 * Atomically replace the jamming-window table with the current cycle's rows.
 *
 * Inserts the freshly-aggregated jammed hexes, then prunes every window with an
 * older `window_end`, so the table always reflects exactly the most recent
 * collector cycle. Wrapped in a transaction: concurrent /api/gpsjam/live readers
 * never observe a half-written window (Postgres MVCC serves them the prior cycle
 * until COMMIT). When `rows` is empty (no active jamming) the prune still runs,
 * clearing the previous cycle.
 *
 * @param {import('pg').Pool} pool
 * @param {{windowStart:string, windowEnd:string, rows:Array<{hex:string, goodCount:number, badCount:number, badPct:number}>}} window
 *   `badPct` is a fraction in [0,1]; `windowStart`/`windowEnd` are ISO strings
 * @returns {Promise<number>} Number of jammed-hex rows written
 */
export async function replaceJammingWindows(pool, { windowStart, windowEnd, rows }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (rows.length > 0) {
      await client.query(
        `INSERT INTO jamming_windows (hex, window_start, window_end, good_count, bad_count, bad_pct)
         SELECT u.hex, $2::timestamptz, $3::timestamptz, u.good_count, u.bad_count, u.bad_pct
         FROM UNNEST($1::text[], $4::int[], $5::int[], $6::float8[])
           AS u(hex, good_count, bad_count, bad_pct)
         ON CONFLICT (hex, window_end) DO UPDATE SET
           window_start = EXCLUDED.window_start,
           good_count   = EXCLUDED.good_count,
           bad_count    = EXCLUDED.bad_count,
           bad_pct      = EXCLUDED.bad_pct,
           created_at   = now()`,
        [
          rows.map((r) => r.hex),
          windowStart,
          windowEnd,
          rows.map((r) => r.goodCount),
          rows.map((r) => r.badCount),
          rows.map((r) => r.badPct),
        ],
      );
    }
    await client.query(`DELETE FROM jamming_windows WHERE window_end < $1::timestamptz`, [windowEnd]);
    await client.query('COMMIT');
    return rows.length;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * The most recent jamming window's rows, freshness-gated to `minutes`.
 *
 * Because {@link replaceJammingWindows} keeps only the latest cycle, every row
 * in the table belongs to that cycle; the `created_at` gate simply suppresses a
 * stale window if the collector hasn't run within `minutes` (returning nothing
 * rather than misleading old data). Ordered by severity (worst hex first).
 *
 * @param {import('pg').Pool} pool
 * @param {number} minutes - Maximum acceptable data age in minutes
 * @returns {Promise<Array<{hex:string, good_count:number, bad_count:number, bad_pct:number, window_start:Date, window_end:Date}>>}
 */
export async function getLatestJammingWindows(pool, minutes) {
  const { rows } = await pool.query(`
    SELECT hex, good_count, bad_count, bad_pct, window_start, window_end
    FROM jamming_windows
    WHERE created_at > now() - ($1::double precision * interval '1 minute')
    ORDER BY bad_pct DESC`, [minutes]);
  return rows;
}

// ---------------------------------------------------------------------------
// Ship history + time-travel queries (mirror the flights API pattern)
// ---------------------------------------------------------------------------

/**
 * Position history for a single vessel within a rolling time window.
 *
 * Returns points in ascending time order so the caller can draw a track line.
 * `minutes` is capped upstream by the caller; no internal limit here.
 *
 * @param {import('pg').Pool} pool
 * @param {string} mmsi - 9-digit MMSI string
 * @param {number} minutes - Lookback window in minutes
 * @returns {Promise<Array<{ts:number, lat:number, lon:number, sog:number|null, cog:number|null, heading:number|null}>>}
 */
export async function getShipHistory(pool, mmsi, minutes) {
  const { rows } = await pool.query(
    `SELECT ts, lat, lon, sog, cog, heading
     FROM ship_snapshots
     WHERE mmsi = $1
       AND ts > now() - ($2::double precision * interval '1 minute')
     ORDER BY ts ASC`,
    [mmsi, minutes],
  );
  return rows.map((r) => ({
    ts: new Date(r.ts).getTime(),
    lat: r.lat,
    lon: r.lon,
    sog: r.sog,
    cog: r.cog,
    heading: r.heading,
  }));
}

/**
 * Ship positions at (or just before) a given Unix-millisecond timestamp.
 *
 * Uses `DISTINCT ON (mmsi)` to return the most-recent snapshot per vessel
 * in a ±2-hour window around `ts`. Joins the ships dimension for name and type.
 *
 * @param {import('pg').Pool} pool
 * @param {number} ts - Unix milliseconds
 * @returns {Promise<Array<{mmsi:string, lat:number, lon:number, sog:number|null, cog:number|null, heading:number|null, ts:number, name:string|null, ship_type_code:number|null, flag:string|null}>>}
 */
export async function getShipStateAt(pool, ts) {
  const tsIso = new Date(ts).toISOString();
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (s.mmsi)
       s.mmsi, s.lat, s.lon, s.sog, s.cog, s.heading, s.ts,
       d.name, d.ship_type_code, d.flag
     FROM ship_snapshots s
     LEFT JOIN ships d ON d.mmsi = s.mmsi
     WHERE s.ts <= $1::timestamptz
       AND s.ts > $1::timestamptz - interval '2 hours'
     ORDER BY s.mmsi, s.ts DESC`,
    [tsIso],
  );
  return rows.map((r) => ({
    mmsi: r.mmsi,
    lat: r.lat,
    lon: r.lon,
    sog: r.sog,
    cog: r.cog,
    heading: r.heading,
    ts: new Date(r.ts).getTime(),
    name: r.name,
    ship_type_code: r.ship_type_code,
    flag: r.flag,
  }));
}

// ---------------------------------------------------------------------------
// Playback time-window queries (/api/flights/window, /api/ships/window)
// ---------------------------------------------------------------------------

// Hard cap on the time window that can be requested in a single call.
//
// Tied to ROLLUP_RETENTION_HOURS (rollupConfig): wide windows route to the
// per-entity rollup (flight_snapshots_1m 2-min / ship_snapshots_1m 5-min), which
// is pruned to exactly this horizon, so a window wider than the retention could
// read buckets that have already been pruned. Capping playback at the retention
// horizon keeps the two aligned — you can only scrub back as far as the rollup
// is kept. The rollup carries one representative row per (entity, bucket), so a
// full-horizon window sorts only a few hundred buckets/entity — well inside
// WINDOW_STATEMENT_TIMEOUT_MS; selectWindowSource() routes coarse buckets there,
// effectiveBucketSec() + bbox keep even a global window bounded, and the
// statement timeout still cancels a pathological scan. Keep in sync with
// WINDOW_MAX_DURATION_MS in server.mjs.
const WINDOW_MAX_DURATION_MS = ROLLUP_RETENTION_HOURS * 60 * 60 * 1000;

// Minimum allowable bucket size.  Below 5 s, DISTINCT ON cardinality explodes
// for busy regions (thousands of distinct (hex, bucket) pairs per second).
const WINDOW_MIN_BUCKET_SEC = 5;

// Upper bound on downsampled points returned per entity for a window query. Bounds
// BOTH the response payload and the DISTINCT ON output cardinality so a caller
// cannot request a pathologically fine bucket over a wide window (e.g. bucketSec=5
// over 6h = 4,320 points × thousands of entities). effectiveBucketSec() raises the
// bucket to honour this — the explicit "wider window → coarser bucket" guardrail.
export const WINDOW_MAX_POINTS_PER_ENTITY = 1500;

// Statement timeout for window queries — wider than the 5s trails budget because
// a multi-hour window with a global bbox legitimately scans more rows.
const WINDOW_STATEMENT_TIMEOUT_MS = 10_000;

// Per-entity native rollup bucket widths (seconds). The rollups are written at
// these boundaries by db/rollupBackfill.mjs (flights 2-min, ships 5-min — ships
// move slowly and AIS is sparse, so a coarser bucket loses nothing). Imported
// from rollupConfig so the read-router and the writer share ONE source of truth
// and can never bucket on different boundaries.
const NATIVE_ROLLUP_BUCKET_SEC = {
  flights: FLIGHT_ROLLUP_BUCKET_SEC,
  ships: SHIP_ROLLUP_BUCKET_SEC,
};

// The finest bucket ANY rollup can resolve (the smaller of the two native widths,
// i.e. flights' 2-min). Retained as a named export for callers/tests that reason
// about the rollup gate generically. A request for a bucket finer than this over a
// narrow window can only be satisfied by raw snapshots; coarser buckets (or wide
// windows — see ROLLUP_WINDOW_THRESHOLD_MS) route to the rollup.
export const ROLLUP_MIN_BUCKET_SEC = Math.min(
  FLIGHT_ROLLUP_BUCKET_SEC,
  SHIP_ROLLUP_BUCKET_SEC,
);

// Second read-routing trigger (perf audit F1/#4, dead-zone fix). Any window WIDER
// than this routes to the rollup regardless of bucket size. This closes a gap in
// bucket-only routing: effectiveBucketSec() caps a window at WINDOW_MAX_POINTS_PER_ENTITY
// buckets, so the finest a *24h* window can resolve to is ⌈86400/1500⌉ = 58s — well
// under either native bucket (120s/300s). Without this, a caller passing a fine
// bucketSec over a multi-hour window would slip past the per-entity gate and hit raw
// snapshots (the exact 24h global scan — ~28s — that blows WINDOW_STATEMENT_TIMEOUT_MS).
// 2h is a safe crossover: a *global* 2h raw window sorts well inside the timeout
// (~2-5s), while wider windows get the rollup; narrower windows keep raw's
// sub-minute fidelity.
export const ROLLUP_WINDOW_THRESHOLD_MS = 2 * 60 * 60 * 1000;

// Rollup retention as ms. The *_1m rollups are pruned to ROLLUP_RETENTION_HOURS by
// the collectors' hourly TTL cleanup (DELETE … WHERE bucket_ts < now()-24h), so the
// rollup can NEVER serve a window whose data predates this horizon — but the RAW
// snapshot tables keep a far longer retention (RETENTION_DAYS = 5). This is the
// third read-routing trigger (playback regression fix): without it, a coarse/wide
// window older than the rollup horizon routes to the (pruned-empty) rollup and
// returns NO rows even though raw still holds the data — the exact symptom that
// broke playback for both ships and flights when scrubbing older than ~24h (e.g.
// the client's default day is *yesterday*, ~24-48h back).
export const ROLLUP_RETENTION_MS = ROLLUP_RETENTION_HOURS * 60 * 60 * 1000;

// Safety margin subtracted from the retention horizon when routing. The rollup's
// OLDEST populated bucket can sit a little NEWER than the nominal horizon: the TTL
// prune runs only hourly (so the floor drifts up to ~1h before the next prune
// trims it) and the backward backfill fills history in chunks (so the floor may
// still be catching up to the full horizon). Switching to raw one prune-interval
// EARLY guarantees a complete, non-truncated track near the boundary instead of a
// partial one clipped at the rollup's actual (possibly newer) floor.
export const ROLLUP_RETENTION_SAFETY_MS = 60 * 60 * 1000;

/**
 * Choose which source table a window query reads from, for a given entity type.
 *
 * Routes to the per-entity rollup (flight_snapshots_1m / ship_snapshots_1m) when
 * EITHER:
 *  - the *effective* bucket (already widened by {@link effectiveBucketSec} at the
 *    HTTP layer) is at least the entity's NATIVE rollup bucket, so the rollup's
 *    resolution fully satisfies the request (flights ≥ 120s, ships ≥ 300s), OR
 *  - the window is wider than {@link ROLLUP_WINDOW_THRESHOLD_MS}, where a raw-snapshot
 *    sort risks {@link WINDOW_STATEMENT_TIMEOUT_MS} (and effectiveBucketSec can never
 *    raise the bucket to the native gate anyway — see the dead-zone note above).
 *
 * Otherwise reads raw snapshots, preserving sub-bucket fidelity for narrow,
 * fast-playback windows.
 *
 * RETENTION OVERRIDE (playback regression fix): regardless of the above, a window
 * whose start predates the rollup retention horizon ({@link ROLLUP_RETENTION_MS},
 * less a {@link ROLLUP_RETENTION_SAFETY_MS} margin) is forced to RAW. The rollup is
 * pruned to 24h while raw keeps 5 days, so a coarse/wide window older than the
 * rollup horizon has no rollup rows to read — routing it to the rollup returns an
 * empty/truncated track even though raw still has the data. This is what broke
 * playback (ships AND flights) when scrubbing older than ~24h. The check is skipped
 * when `windowStartMs` is null so existing bucket/width-only callers are unaffected.
 *
 * @param {number} bucketSec - Effective bucket size in seconds
 * @param {number} [windowMs=0] - Window width (end - start) in milliseconds
 * @param {'flights'|'ships'} [entityType='flights'] - Which rollup's native bucket
 *   gates the decision; unknown values fall back to {@link ROLLUP_MIN_BUCKET_SEC}.
 * @param {number|null} [windowStartMs=null] - Window start (epoch ms). When provided
 *   and older than the rollup retention horizon, forces 'raw'. Null skips the gate.
 * @param {number} [nowMs=Date.now()] - Reference "now" (epoch ms); injectable for tests.
 * @returns {'rollup'|'raw'}
 */
export function selectWindowSource(
  bucketSec,
  windowMs = 0,
  entityType = 'flights',
  windowStartMs = null,
  nowMs = Date.now(),
) {
  // Retention gate: the rollup cannot serve data older than its prune horizon, so
  // a window starting before it MUST read raw (which keeps a longer retention).
  if (
    windowStartMs != null &&
    windowStartMs < nowMs - ROLLUP_RETENTION_MS + ROLLUP_RETENTION_SAFETY_MS
  ) {
    return 'raw';
  }

  const nativeBucketSec = NATIVE_ROLLUP_BUCKET_SEC[entityType] ?? ROLLUP_MIN_BUCKET_SEC;
  return bucketSec >= nativeBucketSec || windowMs > ROLLUP_WINDOW_THRESHOLD_MS
    ? 'rollup'
    : 'raw';
}

/**
 * Compute the effective time-bucket size (seconds) for a window query, scaling it
 * UP with the window width so the result never exceeds
 * {@link WINDOW_MAX_POINTS_PER_ENTITY} buckets per entity. Wider windows therefore
 * always get an equal-or-coarser bucket (the "wider window → coarser bucket"
 * playback guardrail), keeping output bounded. Never lowers the caller's bucket,
 * and never drops below {@link WINDOW_MIN_BUCKET_SEC}.
 *
 * @param {number} windowMs - Window width (end - start) in milliseconds
 * @param {number} requestedBucketSec - The caller's requested bucket in seconds
 * @returns {number} Effective bucketSec: max(requested, ⌈windowSec / maxPoints⌉, min)
 */
export function effectiveBucketSec(windowMs, requestedBucketSec) {
  const windowSec = Math.max(1, Math.ceil(windowMs / 1000));
  const minBucketForWidth = Math.ceil(windowSec / WINDOW_MAX_POINTS_PER_ENTITY);
  return Math.max(requestedBucketSec, minBucketForWidth, WINDOW_MIN_BUCKET_SEC);
}

/**
 * Parse a time value to Unix milliseconds.  Accepts both epoch-ms integers
 * (all-digit strings) and ISO 8601 strings.
 *
 * @param {string|null|undefined} raw - Raw query-string value
 * @returns {number|null} Unix milliseconds, or null if absent/unparseable
 */
export function parseTimeParam(raw) {
  if (raw == null || raw.trim() === '') return null;
  if (/^\d+$/.test(raw.trim())) {
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  const d = new Date(raw);
  return isNaN(d.getTime()) ? null : d.getTime();
}

/**
 * Parse and validate optional bbox query-string values.
 * Returns `null` when all four are absent (global query).
 * Throws a descriptive `Error` when params are partially present or out of range.
 *
 * @param {{ minLat?: string|null, maxLat?: string|null, minLon?: string|null, maxLon?: string|null }} raw
 * @returns {{ minLat: number, maxLat: number, minLon: number, maxLon: number } | null}
 */
export function parseBboxParams(raw) {
  const { minLat: rawMinLat, maxLat: rawMaxLat, minLon: rawMinLon, maxLon: rawMaxLon } = raw;
  const present = [rawMinLat, rawMaxLat, rawMinLon, rawMaxLon].filter((v) => v != null && v !== '');
  if (present.length === 0) return null;
  if (present.length < 4) {
    throw new Error('bbox requires all four params: minLat, maxLat, minLon, maxLon');
  }

  const minLat = Number(rawMinLat);
  const maxLat = Number(rawMaxLat);
  const minLon = Number(rawMinLon);
  const maxLon = Number(rawMaxLon);

  if (!Number.isFinite(minLat) || !Number.isFinite(maxLat) ||
      !Number.isFinite(minLon) || !Number.isFinite(maxLon)) {
    throw new Error('bbox params must be finite numbers');
  }
  if (minLat < -90 || maxLat > 90 || minLat >= maxLat) {
    throw new Error('invalid latitude range: minLat must be < maxLat, both in [-90, 90]');
  }
  if (minLon < -180 || maxLon > 180) {
    throw new Error('invalid longitude range: values must be in [-180, 180]');
  }

  return { minLat, maxLat, minLon, maxLon };
}

/**
 * Build the parameterised SQL WHERE fragment and matching `params` slice for a
 * geographic bounding-box filter.  Handles antimeridian wrapping when
 * `minLon > maxLon` (i.e. the box straddles the +-180 degree line).
 *
 * @param {{ minLat: number, maxLat: number, minLon: number, maxLon: number } | null} bbox
 *   Parsed bbox or null for a global (unbounded) query.
 * @param {number} startParamIndex
 *   The next available $N parameter slot in the parent query.
 * @returns {{ clause: string, params: number[], nextIndex: number }}
 *   `clause` is a SQL fragment starting with `AND `; `params` are the values to
 *   append; `nextIndex` is the next free $N slot after these params.
 */
export function buildBboxClause(bbox, startParamIndex) {
  if (!bbox) return { clause: '', params: [], nextIndex: startParamIndex };

  const { minLat, maxLat, minLon, maxLon } = bbox;
  const params = [minLat, maxLat];
  let clause = 'AND lat BETWEEN $' + startParamIndex + ' AND $' + (startParamIndex + 1);
  let nextIndex = startParamIndex + 2;

  if (minLon > maxLon) {
    // Antimeridian wrap: the box spans the +-180 meridian.  Match either side.
    params.push(minLon, maxLon);
    clause += ' AND (lon >= $' + nextIndex + ' OR lon <= $' + (nextIndex + 1) + ')';
    nextIndex += 2;
  } else {
    params.push(minLon, maxLon);
    clause += ' AND lon BETWEEN $' + nextIndex + ' AND $' + (nextIndex + 1);
    nextIndex += 2;
  }

  return { clause, params, nextIndex };
}

/**
 * In-memory point-in-bbox test, antimeridian-aware. Mirrors the SQL semantics of
 * {@link buildBboxClause} for callers that filter an in-memory collection (e.g.
 * the live ship cache) rather than the database.
 *
 * @param {number} lat - Point latitude (degrees)
 * @param {number} lon - Point longitude (degrees, in [-180, 180])
 * @param {{ minLat: number, maxLat: number, minLon: number, maxLon: number }} bbox
 *   Parsed bbox. A box with `minLon > maxLon` is treated as crossing the
 *   antimeridian (its band is `[minLon, 180] ∪ [-180, maxLon]`).
 * @returns {boolean} `true` when the point falls within (inclusive of) the box edges.
 */
export function pointInBbox(lat, lon, bbox) {
  if (lat < bbox.minLat || lat > bbox.maxLat) return false;
  if (bbox.minLon <= bbox.maxLon) {
    return lon >= bbox.minLon && lon <= bbox.maxLon;
  }
  // Antimeridian crossing: band is [minLon, 180] ∪ [-180, maxLon].
  return lon >= bbox.minLon || lon <= bbox.maxLon;
}

/**
 * Collapse flight-window rows — sorted by (hex ASC, ts ASC) — into one track
 * per aircraft.  Each point carries alt, gs, and track in addition to lat/lon.
 * Exported for unit testing without a live DB.
 *
 * @param {Array<{hex:string, ts:Date|string, lat:number, lon:number, alt?:number|null, gs?:number|null, track?:number|null, db_flags?:number|null}>} rows
 * @returns {Array<{hex:string, dbFlags:number, points:Array<{ts:number,lat:number,lon:number,alt:number|null,gs:number|null,track:number|null}>}>}
 */
export function collapseFlightWindowRows(rows) {
  const tracks = [];
  let current = null;
  for (const r of rows) {
    if (current === null || current.hex !== r.hex) {
      current = { hex: r.hex, dbFlags: r.db_flags ?? 0, points: [] };
      tracks.push(current);
    }
    current.points.push({
      ts: new Date(r.ts).getTime(),
      lat: r.lat,
      lon: r.lon,
      alt: r.alt ?? null,
      gs: r.gs ?? null,
      track: r.track ?? null,
    });
  }
  return tracks;
}

/**
 * Collapse ship-window rows — sorted by (mmsi ASC, ts ASC) — into one track
 * per vessel.  Each point carries sog and heading.  The top-level track object
 * carries `shipTypeCode` (raw AIS type 0-99) taken from the first row per
 * mmsi; it is a dimension attribute that is constant across all snapshots for
 * the same vessel.
 * Exported for unit testing without a live DB.
 *
 * @param {Array<{mmsi:string, ts:Date|string, lat:number, lon:number, sog?:number|null, heading?:number|null, ship_type_code?:number|null}>} rows
 * @returns {Array<{mmsi:string, shipTypeCode:number|null, points:Array<{ts:number,lat:number,lon:number,sog:number|null,heading:number|null}>}>}
 */
export function collapseShipWindowRows(rows) {
  const tracks = [];
  let current = null;
  for (const r of rows) {
    if (current === null || current.mmsi !== r.mmsi) {
      current = { mmsi: r.mmsi, shipTypeCode: r.ship_type_code ?? null, points: [] };
      tracks.push(current);
    }
    current.points.push({
      ts: new Date(r.ts).getTime(),
      lat: r.lat,
      lon: r.lon,
      sog: r.sog ?? null,
      heading: r.heading ?? null,
    });
  }
  return tracks;
}

/**
 * Flight position tracks over an arbitrary time window, downsampled to one
 * representative point per (hex, N-second bucket) via DISTINCT ON.
 *
 * Points are sorted chronologically (oldest to newest) within each track so the
 * caller can draw a replay polyline without extra sorting.
 *
 * Safety guards (both enforced here and at the HTTP layer):
 * - end minus start may not exceed 6 hours.
 * - bucketSec must be >= 5.
 * - Statement timeout of WINDOW_STATEMENT_TIMEOUT_MS cancels runaway scans.
 *
 * @param {import('pg').Pool} pool
 * @param {{
 *   startMs: number,
 *   endMs: number,
 *   bucketSec?: number,
 *   bbox?: { minLat: number, maxLat: number, minLon: number, maxLon: number } | null,
 *   minSpeedKts?: number,
 * }} opts
 * @returns {Promise<Array<{hex:string, dbFlags:number, points:Array<{ts:number,lat:number,lon:number,alt:number|null,gs:number|null,track:number|null}>}>>}
 * @throws {Error} WINDOW_TOO_LARGE if end-start > 6h; BUCKET_TOO_SMALL if bucketSec < 5
 */
export async function getFlightWindow(pool, opts) {
  const { startMs, endMs, bucketSec = 60, bbox = null, minSpeedKts = 0 } = opts;

  if (endMs - startMs > WINDOW_MAX_DURATION_MS) {
    throw Object.assign(new Error(`time window exceeds the ${WINDOW_MAX_DURATION_MS / 3_600_000}-hour limit`), { code: 'WINDOW_TOO_LARGE' });
  }
  if (bucketSec < WINDOW_MIN_BUCKET_SEC) {
    throw Object.assign(
      new Error('bucketSec must be >= ' + WINDOW_MIN_BUCKET_SEC),
      { code: 'BUCKET_TOO_SMALL' },
    );
  }

  const startIso = new Date(startMs).toISOString();
  const endIso = new Date(endMs).toISOString();

  // Read-routing (perf audit F1/#4): coarse buckets read the pre-aggregated
  // flight rollup (flight_snapshots_1m, 2-min buckets), whose `bucket_ts` already
  // holds one representative point per (hex, 2-min bucket) — a far smaller sort
  // than raw snapshots. Sub-bucket requests still hit raw to preserve fine
  // resolution. `bucket_ts AS ts` keeps the row shape byte-for-byte identical.
  const fromRollup = selectWindowSource(bucketSec, endMs - startMs, 'flights', startMs) === 'rollup';
  const srcTable = fromRollup ? 'flight_snapshots_1m' : 'flight_snapshots';
  const tsCol = fromRollup ? 's.bucket_ts' : 's.ts';
  const tsSelect = fromRollup ? 's.bucket_ts AS ts' : 's.ts';

  // $1 = startIso, $2 = endIso, $3 = bucketSec
  const params = [startIso, endIso, bucketSec];
  let nextParam = 4;

  let speedClause = '';
  if (minSpeedKts > 0) {
    params.push(minSpeedKts);
    speedClause = 'AND s.gs >= $' + nextParam;
    nextParam++;
  }

  const { clause: bboxClause, params: bboxParams } = buildBboxClause(bbox, nextParam);
  params.push(...bboxParams);

  const client = await pool.connect();
  let rows;
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL statement_timeout = ' + WINDOW_STATEMENT_TIMEOUT_MS);
    await client.query(`SET LOCAL work_mem = '${HEAVY_QUERY_WORK_MEM}'`);
    ({ rows } = await client.query(
      'SELECT DISTINCT ON (s.hex, floor(extract(epoch from ' + tsCol + ') / $3::double precision)::bigint)' +
      '  s.hex, ' + tsSelect + ', s.lat, s.lon, s.alt, s.gs, s.track, f.db_flags' +
      ' FROM ' + srcTable + ' s' +
      ' JOIN flights f ON f.hex = s.hex' +
      ' WHERE ' + tsCol + ' >= $1::timestamptz' +
      '   AND ' + tsCol + ' < $2::timestamptz' +
      '   AND s.lat IS NOT NULL' +
      '   AND s.lon IS NOT NULL' +
      '   ' + speedClause +
      '   ' + bboxClause +
      ' ORDER BY s.hex,' +
      '   floor(extract(epoch from ' + tsCol + ') / $3::double precision)::bigint,' +
      '   ' + tsCol + ' ASC',
      params,
    ));
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* discard */ }
    throw err;
  } finally {
    client.release();
  }

  return collapseFlightWindowRows(rows);
}

/**
 * Ship position tracks over an arbitrary time window, downsampled to one
 * representative point per (mmsi, N-second bucket) via DISTINCT ON.
 *
 * Points are sorted chronologically (oldest to newest) within each track.
 *
 * @param {import('pg').Pool} pool
 * @param {{
 *   startMs: number,
 *   endMs: number,
 *   bucketSec?: number,
 *   bbox?: { minLat: number, maxLat: number, minLon: number, maxLon: number } | null,
 * }} opts
 * @returns {Promise<Array<{mmsi:string, shipTypeCode:number|null, points:Array<{ts:number,lat:number,lon:number,sog:number|null,heading:number|null}>}>>}
 * @throws {Error} WINDOW_TOO_LARGE if end-start > 6h; BUCKET_TOO_SMALL if bucketSec < 5
 */
export async function getShipWindow(pool, opts) {
  const { startMs, endMs, bucketSec = 60, bbox = null } = opts;

  if (endMs - startMs > WINDOW_MAX_DURATION_MS) {
    throw Object.assign(new Error(`time window exceeds the ${WINDOW_MAX_DURATION_MS / 3_600_000}-hour limit`), { code: 'WINDOW_TOO_LARGE' });
  }
  if (bucketSec < WINDOW_MIN_BUCKET_SEC) {
    throw Object.assign(
      new Error('bucketSec must be >= ' + WINDOW_MIN_BUCKET_SEC),
      { code: 'BUCKET_TOO_SMALL' },
    );
  }

  const startIso = new Date(startMs).toISOString();
  const endIso = new Date(endMs).toISOString();

  // Read-routing (perf audit F1/#4): coarse buckets read the pre-aggregated
  // ship rollup (ship_snapshots_1m, 5-min buckets), whose `bucket_ts` already
  // holds one representative point per (mmsi, 5-min bucket); `bucket_ts AS ts`
  // keeps the row shape identical to the raw path. See getFlightWindow.
  const fromRollup = selectWindowSource(bucketSec, endMs - startMs, 'ships', startMs) === 'rollup';
  const srcTable = fromRollup ? 'ship_snapshots_1m' : 'ship_snapshots';
  const tsCol = fromRollup ? 's.bucket_ts' : 's.ts';
  const tsSelect = fromRollup ? 's.bucket_ts AS ts' : 's.ts';

  // $1 = startIso, $2 = endIso, $3 = bucketSec
  const params = [startIso, endIso, bucketSec];
  const nextParam = 4;

  const { clause: bboxClause, params: bboxParams } = buildBboxClause(bbox, nextParam);
  params.push(...bboxParams);

  const client = await pool.connect();
  let rows;
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL statement_timeout = ' + WINDOW_STATEMENT_TIMEOUT_MS);
    await client.query(`SET LOCAL work_mem = '${HEAVY_QUERY_WORK_MEM}'`);
    ({ rows } = await client.query(
      'SELECT DISTINCT ON (s.mmsi, floor(extract(epoch from ' + tsCol + ') / $3::double precision)::bigint)' +
      '  s.mmsi, ' + tsSelect + ', s.lat, s.lon, s.sog, s.heading,' +
      '  d.ship_type_code' +
      ' FROM ' + srcTable + ' s' +
      ' LEFT JOIN ships d ON d.mmsi = s.mmsi' +
      ' WHERE ' + tsCol + ' >= $1::timestamptz' +
      '   AND ' + tsCol + ' < $2::timestamptz' +
      '   AND s.lat IS NOT NULL' +
      '   AND s.lon IS NOT NULL' +
      '   ' + bboxClause +
      ' ORDER BY s.mmsi,' +
      '   floor(extract(epoch from ' + tsCol + ') / $3::double precision)::bigint,' +
      '   ' + tsCol + ' ASC',
      params,
    ));
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* discard */ }
    throw err;
  } finally {
    client.release();
  }

  return collapseShipWindowRows(rows);
}

// ---------------------------------------------------------------------------
// GDELT news/events queries (/api/events/gdelt)
// ---------------------------------------------------------------------------

/** Default GDELT lookback window in days (matches the collector's retention). */
const GDELT_DEFAULT_DAYS = 7;
/** Default and hard ceiling on the number of GDELT rows returned per request. */
const GDELT_DEFAULT_LIMIT = 5000;
const GDELT_MAX_LIMIT = 5000;

/**
 * Recent GDELT events, most-recently-ingested first.
 *
 * Reads the rows the gdelt-events collector has already filtered and persisted
 * (it never hits GDELT directly) and gates them to the last `days` days so the
 * payload tracks the table's TTL window. Rows are returned in raw DB column
 * shape; the HTTP layer (eventsRoutes.mjs) maps them to the compact wire shape.
 *
 * @param {import('pg').Pool} pool
 * @param {{ days?: number, limit?: number }} [opts]
 * @returns {Promise<Array<{event_id: string, sqldate: number, actor1: string|null, actor2: string|null, event_root_code: number, quad_class: number, goldstein: number|null, num_mentions: number, avg_tone: number|null, geo_fullname: string|null, lat: number, lon: number, source_url: string|null, ingested_at: Date}>>}
 */
export async function getGdeltEvents(pool, opts = {}) {
  const days = Number.isFinite(opts.days) && opts.days > 0 ? opts.days : GDELT_DEFAULT_DAYS;
  let limit = Number.isFinite(opts.limit) && opts.limit > 0 ? Math.trunc(opts.limit) : GDELT_DEFAULT_LIMIT;
  limit = Math.min(limit, GDELT_MAX_LIMIT);

  const { rows } = await pool.query(
    `SELECT event_id, sqldate, actor1, actor2, event_root_code, quad_class,
            goldstein, num_mentions, avg_tone, geo_fullname, lat, lon, source_url, ingested_at
     FROM gdelt_events
     WHERE ingested_at > now() - ($1::double precision * interval '1 day')
     ORDER BY ingested_at DESC
     LIMIT $2`,
    [days, limit],
  );
  return rows;
}

// ---------------------------------------------------------------------------
// Unified events store (ACLED + GDACS + GDELT) — persistence + playback window
//
// Backs /api/events/window for time-travel playback. The per-source LIVE routes
// (/api/events/acled, /gdacs, /gdelt) are unchanged; this is the additive,
// restart-surviving, playback-queryable store. See the `events` table in
// schema.sql for the schema-choice rationale (unified vs per-source).
// ---------------------------------------------------------------------------

/**
 * The event sources persisted in the unified `events` table.
 *
 * - 'asam'      = NGA MSI maritime-piracy incidents (Anti-Shipping Activity
 *                 Messages), written directly here by db/asamCollector.mjs.
 * - 'liveuamap' = live open-source conflict-news markers scraped from
 *                 liveuamap.com by db/liveuamapCollector.mjs.
 *
 * Both are written straight into `events` so they replay through
 * /api/events/window. 'acled' remains listed so ACLED rows already persisted
 * here still replay during playback even though the live /api/events/acled
 * route is now disabled (it 403s upstream).
 */
export const EVENT_SOURCES = ['acled', 'gdacs', 'gdelt', 'asam', 'liveuamap'];

/**
 * Retention horizon (days) for the unified `events` table, enforced by
 * {@link pruneEvents} on the gdelt collector's hourly TTL timer. Pruned on
 * `ingested_at` (when we first saw the event), mirroring gdelt_events.
 *
 * Sourced from the central {@link HISTORY_RETENTION_DAYS} knob (default 1 day)
 * so the events store ages out in lockstep with every other history table and
 * the playback-window cap below. Raise `HISTORY_RETENTION_DAYS` for a longer
 * scrubback; the prune keeps the table strictly bounded regardless.
 */
export const EVENTS_RETENTION_DAYS = HISTORY_RETENTION_DAYS;

/**
 * Hard cap on the playback window width: you cannot scrub back further than the
 * store is retained, and a wider scan is pointless (no rows exist beyond it).
 */
export const EVENTS_WINDOW_MAX_DURATION_MS = EVENTS_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/** Default and hard ceiling on the number of events returned per window request. */
export const EVENTS_WINDOW_DEFAULT_LIMIT = 5000;
export const EVENTS_WINDOW_MAX_LIMIT = 20000;

/** Statement timeout (ms) for the window read — guards against a pathological scan. */
const EVENTS_WINDOW_STATEMENT_TIMEOUT_MS = 10_000;

/**
 * Parse + validate the `sources` query param for the window endpoint.
 *
 * @param {string|null|undefined} raw - Comma-separated source list (e.g. "acled,gdelt").
 *   Absent/empty → all {@link EVENT_SOURCES} (the default).
 * @returns {string[]} De-duplicated list of valid source keys.
 * @throws {Error} When any token is not a recognised source (code: 'INVALID_SOURCE').
 */
export function parseEventSources(raw) {
  if (raw == null || String(raw).trim() === '') return [...EVENT_SOURCES];
  const tokens = String(raw)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) return [...EVENT_SOURCES];

  const invalid = tokens.filter((t) => !EVENT_SOURCES.includes(t));
  if (invalid.length > 0) {
    throw Object.assign(
      new Error(`invalid source(s): ${invalid.join(', ')}; valid: ${EVENT_SOURCES.join(', ')}`),
      { code: 'INVALID_SOURCE' },
    );
  }
  return [...new Set(tokens)];
}

/**
 * Parse + clamp the `limit` query param to [1, {@link EVENTS_WINDOW_MAX_LIMIT}],
 * defaulting to {@link EVENTS_WINDOW_DEFAULT_LIMIT} when absent/invalid.
 *
 * @param {string|number|null|undefined} raw
 * @returns {number}
 */
export function clampEventsLimit(raw) {
  const n = typeof raw === 'number' ? raw : parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n) || n <= 0) return EVENTS_WINDOW_DEFAULT_LIMIT;
  return Math.min(Math.trunc(n), EVENTS_WINDOW_MAX_LIMIT);
}

/**
 * Validate a playback window's bounds. Pure (no DB) so it can be unit-tested and
 * reused by both the HTTP layer and {@link getEventsWindow}.
 *
 * @param {number} startMs - Window start, Unix ms
 * @param {number} endMs - Window end, Unix ms
 * @throws {Error} code 'WINDOW_EMPTY' when end <= start;
 *                 code 'WINDOW_TOO_LARGE' when wider than {@link EVENTS_WINDOW_MAX_DURATION_MS}.
 */
export function validateEventsWindow(startMs, endMs) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    throw Object.assign(new Error('start and end must be finite timestamps'), { code: 'WINDOW_INVALID' });
  }
  if (endMs <= startMs) {
    throw Object.assign(new Error('end must be after start'), { code: 'WINDOW_EMPTY' });
  }
  if (endMs - startMs > EVENTS_WINDOW_MAX_DURATION_MS) {
    throw Object.assign(
      new Error(`time window exceeds the ${EVENTS_RETENTION_DAYS}-day limit`),
      { code: 'WINDOW_TOO_LARGE' },
    );
  }
}

/**
 * Map a raw `events` DB row to the compact wire shape returned by the window
 * endpoint. Exported for unit testing without a live DB.
 *
 * @param {{source:string, source_event_id:string, ts:Date|string, lat:number, lon:number,
 *   category:string|null, title:string|null, summary:string|null, severity:number|null,
 *   url:string|null, raw:object|null}} row
 * @returns {{source:string, id:string, ts:number, lat:number, lon:number,
 *   category:string|null, title:string|null, summary:string|null, severity:number|null,
 *   url:string|null, raw:object|null}}
 */
export function eventRowToWire(row) {
  return {
    source: row.source,
    id: String(row.source_event_id),
    ts: new Date(row.ts).getTime(),
    lat: Number(row.lat),
    lon: Number(row.lon),
    category: row.category ?? null,
    title: row.title ?? null,
    summary: row.summary ?? null,
    severity: row.severity == null ? null : Number(row.severity),
    url: row.url ?? null,
    raw: row.raw ?? null,
  };
}

/**
 * Batch-upsert normalized events into the unified `events` table, deduping on
 * (source, source_event_id) via ON CONFLICT DO NOTHING. Invalid rows (missing
 * id/coords or an unparseable ts) are skipped so a single bad row never aborts
 * the batch.
 *
 * Uses one UNNEST-based INSERT (the same pattern as the gdelt collector), so
 * only events not already stored are written. Returns the count actually inserted.
 *
 * @param {import('pg').Pool} pool
 * @param {Array<{source:string, sourceEventId:string, ts:number, lat:number, lon:number,
 *   category?:string|null, title?:string|null, summary?:string|null, severity?:number|null,
 *   url?:string|null, raw?:object|null}>} events - Store-shape events (ts is Unix ms)
 * @returns {Promise<number>} Count of newly inserted rows
 */
export async function upsertEvents(pool, events) {
  if (!pool || !Array.isArray(events) || events.length === 0) return 0;

  // Drop rows that cannot be stored (NOT NULL columns: source, source_event_id, ts, lat, lon).
  const valid = events.filter(
    (e) =>
      e &&
      typeof e.source === 'string' &&
      e.sourceEventId != null && String(e.sourceEventId).length > 0 &&
      Number.isFinite(e.ts) &&
      Number.isFinite(e.lat) &&
      Number.isFinite(e.lon),
  );
  if (valid.length === 0) return 0;

  const sources = valid.map((e) => e.source);
  const ids = valid.map((e) => String(e.sourceEventId));
  const tsIsos = valid.map((e) => new Date(e.ts).toISOString());
  const lats = valid.map((e) => e.lat);
  const lons = valid.map((e) => e.lon);
  const categories = valid.map((e) => e.category ?? null);
  const titles = valid.map((e) => e.title ?? null);
  const summaries = valid.map((e) => e.summary ?? null);
  const severities = valid.map((e) => (Number.isFinite(e.severity) ? e.severity : null));
  const urls = valid.map((e) => e.url ?? null);
  const raws = valid.map((e) => (e.raw == null ? null : JSON.stringify(e.raw)));

  const res = await pool.query(
    `INSERT INTO events
       (source, source_event_id, ts, lat, lon, category, title, summary, severity, url, raw)
     SELECT * FROM UNNEST(
       $1::text[], $2::text[], $3::timestamptz[], $4::float8[], $5::float8[],
       $6::text[], $7::text[], $8::text[], $9::float8[], $10::text[], $11::jsonb[]
     )
     ON CONFLICT (source, source_event_id) DO NOTHING`,
    [sources, ids, tsIsos, lats, lons, categories, titles, summaries, severities, urls, raws],
  );
  return res.rowCount ?? 0;
}

/**
 * Read events whose event-time `ts` falls within [startMs, endMs] (inclusive)
 * for the requested sources, most-recent-first, capped at `limit`. Backs the
 * playback window endpoint.
 *
 * Runs inside a transaction with a SET LOCAL statement_timeout so a runaway scan
 * is cancelled rather than pinning a pooled connection. Bounds are validated by
 * {@link validateEventsWindow} (throws WINDOW_EMPTY / WINDOW_TOO_LARGE).
 *
 * @param {import('pg').Pool} pool
 * @param {{ startMs:number, endMs:number, sources?:string[], limit?:number }} opts
 * @returns {Promise<object[]>} Raw `events` rows (map via {@link eventRowToWire})
 * @throws {Error} WINDOW_EMPTY / WINDOW_TOO_LARGE (from validateEventsWindow)
 */
export async function getEventsWindow(pool, opts) {
  const { startMs, endMs } = opts;
  validateEventsWindow(startMs, endMs);

  const sources =
    Array.isArray(opts.sources) && opts.sources.length > 0 ? opts.sources : [...EVENT_SOURCES];
  const limit = clampEventsLimit(opts.limit);

  const startIso = new Date(startMs).toISOString();
  const endIso = new Date(endMs).toISOString();

  const client = await pool.connect();
  let rows;
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL statement_timeout = ${EVENTS_WINDOW_STATEMENT_TIMEOUT_MS}`);
    ({ rows } = await client.query(
      `SELECT source, source_event_id, ts, lat, lon, category, title, summary, severity, url, raw
       FROM events
       WHERE ts >= $1::timestamptz
         AND ts <= $2::timestamptz
         AND source = ANY($3::text[])
       ORDER BY ts DESC
       LIMIT $4`,
      [startIso, endIso, sources, limit],
    ));
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* connection already broken; pool discards */ }
    throw err;
  } finally {
    client.release();
  }
  return rows;
}

/**
 * Delete events first ingested more than `days` days ago, keeping the unified
 * `events` table bounded. Pruned on `ingested_at` (mirroring gdelt_events) so a
 * recently-learned event with an old event-time is not dropped prematurely.
 *
 * @param {import('pg').Pool} pool
 * @param {number} [days=EVENTS_RETENTION_DAYS]
 * @returns {Promise<number>} Count of pruned rows
 */
export async function pruneEvents(pool, days = EVENTS_RETENTION_DAYS) {
  if (!pool) return 0;
  const res = await pool.query(
    `DELETE FROM events WHERE ingested_at < now() - ($1::double precision * interval '1 day')`,
    [days],
  );
  return res.rowCount ?? 0;
}

/**
 * Delete events for a SINGLE source first ingested more than `days` days ago.
 *
 * Used for source-scoped rolling retention by collectors that build their OWN
 * history from a live-only feed (e.g. liveuamap.com, which exposes only the
 * current marker set). Pruning on `ingested_at` keeps a bounded, self-accreting
 * trailing window for that source WITHOUT touching the other sources or the
 * central {@link pruneEvents} full-table horizon.
 *
 * @param {import('pg').Pool} pool
 * @param {string} source - The `events.source` value to prune (e.g. 'liveuamap').
 * @param {number} days - Trailing retention horizon in days (rows older than this are deleted).
 * @returns {Promise<number>} Count of pruned rows
 */
export async function pruneEventsBySource(pool, source, days) {
  if (!pool || typeof source !== 'string' || source.length === 0) return 0;
  if (!Number.isFinite(days) || days <= 0) return 0;
  const res = await pool.query(
    `DELETE FROM events
     WHERE source = $1
       AND ingested_at < now() - ($2::double precision * interval '1 day')`,
    [source, days],
  );
  return res.rowCount ?? 0;
}

// ───────────────────────────────────────────────────────────────────────────
// TFR events — Temporary Flight Restrictions (FAA) upsert / window-read / prune.
//
// The FAA `exportTfrList` feed is a live snapshot with no history; the TFR
// collector (proxy/tfr.mjs) polls it every ~15 min and UPSERTs each NOTAM into
// `tfr_events` keyed on notam_id, accreting the history the feed lacks. Replay
// reads gate on the active window [effective_ts, expire_ts]; retention prunes
// rows whose window ended more than TFR_RETENTION_DAYS ago.
// ───────────────────────────────────────────────────────────────────────────

/**
 * Retention horizon (days) for `tfr_events`. A TFR is pruned once its active
 * window ended more than this many days ago — sourced from the central
 * {@link HISTORY_RETENTION_DAYS} knob (default 1 day) so the TFR replay layer
 * ages out in lockstep with the events store. A TFR still inside (or ahead of)
 * its window is always kept regardless of age.
 */
export const TFR_RETENTION_DAYS = HISTORY_RETENTION_DAYS;

/**
 * Coerce a timestamp-ish value (epoch ms number, Date, or ISO/parseable string)
 * to Unix ms, or null when absent/unparseable. Postgres returns TIMESTAMPTZ
 * columns as Date objects; the normalizer emits epoch-ms numbers — both flow
 * through here so the pure predicate works against either source.
 *
 * @param {unknown} v
 * @returns {number|null}
 */
function tfrTsToMs(v) {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v instanceof Date) {
    const t = v.getTime();
    return Number.isFinite(t) ? t : null;
  }
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : null;
}

/** Convert a timestamp-ish value to an ISO string for a `::timestamptz[]` bind, or null. */
function tfrIsoOrNull(v) {
  const ms = tfrTsToMs(v);
  return ms === null ? null : new Date(ms).toISOString();
}

/**
 * Pure predicate: is the TFR row active at time `tMs` (Unix ms)? Mirrors the SQL
 * window filter exactly — `effective_ts <= t AND expire_ts >= t` — including its
 * NULL semantics: a row missing either bound (unparseable FAA prose) is treated
 * as NOT active, so it never surfaces in a window/active read (it is still
 * stored for forensics and possible later enrichment). Exported for offline
 * unit testing of the window filter without a database.
 *
 * @param {{ effective_ts?: unknown, expire_ts?: unknown }} row
 * @param {number} tMs - Query instant as Unix milliseconds.
 * @returns {boolean}
 */
export function isTfrActiveAt(row, tMs) {
  const eff = tfrTsToMs(row?.effective_ts);
  const exp = tfrTsToMs(row?.expire_ts);
  if (eff === null || exp === null) return false;
  return eff <= tMs && exp >= tMs;
}

/**
 * Map a raw `tfr_events` DB row to the compact wire shape served by
 * /api/tfr/{window,active}. Timestamps become epoch ms (or null); geometry/raw
 * pass through as already-parsed JSONB (node-postgres parses JSONB to JS).
 *
 * @param {Record<string, unknown>} row
 * @returns {{ notam_id:string, name:string|null, type:string|null,
 *   geometry:object|null, effectiveTs:number|null, expireTs:number|null,
 *   ingestedAt:number|null }}
 */
export function tfrRowToWire(row) {
  return {
    notam_id: String(row.notam_id),
    name: row.name ?? null,
    type: row.type ?? null,
    geometry: row.geometry ?? null,
    effectiveTs: tfrTsToMs(row.effective_ts),
    expireTs: tfrTsToMs(row.expire_ts),
    ingestedAt: tfrTsToMs(row.ingested_at),
  };
}

/**
 * Batch-UPSERT normalized TFR records into `tfr_events`, keyed on notam_id.
 *
 * Unlike the immutable `events` store (ON CONFLICT DO NOTHING), TFRs are MUTABLE
 * — a later poll may correct the parsed dates or a detail-fetch may enrich the
 * geometry — so this DOES UPDATE on conflict. `ingested_at` is preserved
 * (first-seen, not touched), and geometry is COALESCEd so a geometry-bearing row
 * is never overwritten with NULL by a subsequent list-only re-poll. Rows lacking
 * a usable notam_id are skipped so one bad entry never aborts the batch.
 *
 * Uses one UNNEST-based INSERT (the same pattern as {@link upsertEvents}).
 * Returns the number of rows written (inserted + updated).
 *
 * @param {import('pg').Pool} pool
 * @param {Array<{ notam_id:string, name?:string|null, type?:string|null,
 *   geometry?:object|null, effective_ts?:number|Date|string|null,
 *   expire_ts?:number|Date|string|null, raw?:object|null }>} events
 * @returns {Promise<number>} Count of rows inserted or updated
 */
export async function upsertTfrEvents(pool, events) {
  if (!pool || !Array.isArray(events) || events.length === 0) return 0;

  const valid = events.filter(
    (e) => e && typeof e.notam_id === 'string' && e.notam_id.trim() !== '',
  );
  if (valid.length === 0) return 0;

  const notamIds = valid.map((e) => e.notam_id);
  const names = valid.map((e) => e.name ?? null);
  const types = valid.map((e) => e.type ?? null);
  const geometries = valid.map((e) => (e.geometry == null ? null : JSON.stringify(e.geometry)));
  const effectives = valid.map((e) => tfrIsoOrNull(e.effective_ts));
  const expires = valid.map((e) => tfrIsoOrNull(e.expire_ts));
  const raws = valid.map((e) => JSON.stringify(e.raw ?? {}));

  const res = await pool.query(
    `INSERT INTO tfr_events
       (notam_id, name, type, geometry, effective_ts, expire_ts, raw)
     SELECT * FROM UNNEST(
       $1::text[], $2::text[], $3::text[], $4::jsonb[], $5::timestamptz[], $6::timestamptz[], $7::jsonb[]
     )
     ON CONFLICT (notam_id) DO UPDATE SET
       name         = EXCLUDED.name,
       type         = EXCLUDED.type,
       geometry     = COALESCE(EXCLUDED.geometry, tfr_events.geometry),
       effective_ts = EXCLUDED.effective_ts,
       expire_ts    = EXCLUDED.expire_ts,
       raw          = EXCLUDED.raw`,
    [notamIds, names, types, geometries, effectives, expires, raws],
  );
  return res.rowCount ?? 0;
}

/**
 * Read TFRs active at the instant `tMs` (Unix ms): the replay query backing
 * /api/tfr/window. A row matches when `effective_ts <= t AND expire_ts >= t`
 * (rows with a NULL bound are excluded — see {@link isTfrActiveAt}). Returns raw
 * rows (map via {@link tfrRowToWire}). Fail-safe: returns [] when the pool is
 * not ready rather than throwing.
 *
 * @param {import('pg').Pool|null} pool
 * @param {number} tMs - Query instant as Unix milliseconds.
 * @returns {Promise<object[]>}
 */
export async function getTfrWindow(pool, tMs) {
  if (!pool) return [];
  const iso = new Date(tMs).toISOString();
  const { rows } = await pool.query(
    `SELECT notam_id, name, type, geometry, effective_ts, expire_ts, raw, ingested_at
     FROM tfr_events
     WHERE effective_ts <= $1::timestamptz
       AND expire_ts   >= $1::timestamptz
     ORDER BY effective_ts ASC`,
    [iso],
  );
  return rows;
}

/**
 * Read currently-active TFRs — {@link getTfrWindow} evaluated at `now()`. Backs
 * /api/tfr/active (the live view).
 *
 * @param {import('pg').Pool|null} pool
 * @returns {Promise<object[]>}
 */
export async function getTfrActive(pool) {
  return getTfrWindow(pool, Date.now());
}

/**
 * Delete TFRs whose active window ended more than `days` days ago, keeping
 * `tfr_events` bounded to the replay horizon. Rows with a NULL `expire_ts`
 * (unparseable FAA prose — never queryable) are pruned on the same horizon by
 * `ingested_at` so they cannot accumulate unbounded. A TFR still inside or ahead
 * of its window is always kept.
 *
 * @param {import('pg').Pool} pool
 * @param {number} [days=TFR_RETENTION_DAYS]
 * @returns {Promise<number>} Count of pruned rows
 */
export async function pruneTfrEvents(pool, days = TFR_RETENTION_DAYS) {
  if (!pool) return 0;
  const res = await pool.query(
    `DELETE FROM tfr_events
     WHERE expire_ts < now() - ($1::double precision * interval '1 day')
        OR (expire_ts IS NULL AND ingested_at < now() - ($1::double precision * interval '1 day'))`,
    [days],
  );
  return res.rowCount ?? 0;
}

// ───────────────────────────────────────────────────────────────────────────
// Military bases — DURABLE single-row snapshot cache (military_bases_cache).
//
// The OSM Overpass "Military Bases" layer (proxy/militaryBases.mjs) succeeds
// rarely from datacenter IPs, so a single success is persisted here as one JSONB
// snapshot and re-hydrated on startup — one lucky fetch populates the layer
// forever. These two helpers are the whole contract: read the snapshot on
// startup, write it on every successful upstream fetch.
// ───────────────────────────────────────────────────────────────────────────

/**
 * Read the durable military-bases snapshot, or null when none has been persisted
 * yet (or the pool is not ready). node-postgres parses the JSONB `bases` column
 * straight to a JS array, and the TIMESTAMPTZ to a Date which is normalized to
 * epoch ms so it round-trips with the in-memory cache's `fetchedAt`.
 *
 * @param {import('pg').Pool|null} pool
 * @returns {Promise<{ bases: object[], fetchedAt: number }|null>}
 */
export async function readMilitaryBasesCache(pool) {
  if (!pool) return null;
  const { rows } = await pool.query(
    `SELECT bases, fetched_at FROM military_bases_cache WHERE id = 1`,
  );
  if (rows.length === 0) return null;
  const bases = Array.isArray(rows[0].bases) ? rows[0].bases : [];
  const fetchedAt = new Date(rows[0].fetched_at).getTime();
  return { bases, fetchedAt: Number.isFinite(fetchedAt) ? fetchedAt : Date.now() };
}

/**
 * Persist a successful military-bases snapshot to the singleton row (id = 1),
 * replacing any prior snapshot. No-op (returns 0) when the pool is not ready or
 * the snapshot is empty — the durable cache only ever holds REAL upstream data,
 * never the empty/cold state or the static fallback.
 *
 * @param {import('pg').Pool|null} pool
 * @param {object[]} bases - Normalized MilitaryBase[] to persist.
 * @param {number} fetchedAtMs - Epoch ms of the successful fetch.
 * @returns {Promise<number>} Number of rows written (1 on success, 0 when skipped)
 */
export async function writeMilitaryBasesCache(pool, bases, fetchedAtMs) {
  if (!pool || !Array.isArray(bases) || bases.length === 0) return 0;
  const ts = Number.isFinite(fetchedAtMs) ? fetchedAtMs : Date.now();
  const res = await pool.query(
    `INSERT INTO military_bases_cache (id, bases, fetched_at, updated_at)
     VALUES (1, $1::jsonb, to_timestamp($2::double precision / 1000.0), now())
     ON CONFLICT (id) DO UPDATE SET
       bases      = EXCLUDED.bases,
       fetched_at = EXCLUDED.fetched_at,
       updated_at = now()`,
    [JSON.stringify(bases), ts],
  );
  return res.rowCount ?? 0;
}
