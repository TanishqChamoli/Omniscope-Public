// Rollup maintenance for the playback rollups (flight_snapshots_1m /
// ship_snapshots_1m). This module owns BOTH directions of population, and both
// are a TRUE DOWNSAMPLE FROM RAW — never an emit of the live cache:
//
//   • FORWARD populate (runForwardPopulate): every tick, derive rollup rows from
//     the RAW snapshot rows written since a persisted watermark. One representative
//     row per (entity, bucket) = the LAST raw fix in that bucket. Because the source
//     is the raw fact table, the rollup row count is provably <= the raw distinct
//     entity-bucket count. This REPLACES the old design where each collector emitted
//     its entire live union cache (thousands of ghosts) into the rollup every minute,
//     which inflated ship_snapshots_1m to ~16M rows — nearly the size of raw.
//
//   • BACKWARD backfill (runBackfillSlice): fills the history that predates the
//     watermark, walking BACKWARD from "now" one SMALL bounded slice per tick until
//     it reaches the retention horizon (ROLLUP_RETENTION_HOURS), then retiring. Each
//     slice runs under a per-statement timeout; on timeout it halves the slice and
//     retries, so a single statement can NEVER hang the way the original full-table
//     INSERT…SELECT did (it ran ~2h and was cancelled twice).
//
// The two directions run as TWO SEPARATE registry collectors with distinct
// lifecycles (createRollupForwardCollector / createRollupBackfillCollector):
//   • rollup-forward  — CONTINUOUS; new raw data always arrives, so it ticks for
//                       the life of the process.
//   • rollup-backfill — FINITE; once every source reaches the horizon it
//                       DEREGISTERS itself (goes dormant) so it stops ticking and
//                       leaves the dashboard, instead of polling every 5s forever
//                       doing no-op (zero-insert) cycles. On startup, an already
//                       complete backfill (isBackfillComplete) starts dormant.
// They were deliberately split so the finite backfill can retire WITHOUT ever
// pausing the continuous forward writer.
//
// Buckets are per-entity and COARSE (ships 5-min, flights 2-min — see rollupConfig)
// and the backfill horizon is the SHORT rollup retention (24h), not the raw 5-day
// retention, so the whole history walk is only ~24h deep and completes in minutes.
//
// State (one row per source) lives in rollup_backfill_state:
//   cursor_ts  — backward walk's next upper bound (exclusive), walks down to horizon
//   done       — backward walk reached the horizon
//   forward_ts — forward populate watermark (inclusive lower bound), walks up
// Persisting both lets the walk + watermark resume across proxy restarts.

import { registerCollector, deregisterCollector } from './registry.mjs';
import {
  FLIGHT_ROLLUP_BUCKET_SEC,
  SHIP_ROLLUP_BUCKET_SEC,
  ROLLUP_RETENTION_HOURS,
} from './rollupConfig.mjs';

const MIN_MS = 60_000;

// History filled per source per BACKWARD tick. With coarse buckets + a 24h horizon
// each slice's DISTINCT-ON sort is tiny, so a 30-min slice is comfortably fast and
// still walks the full 24h horizon in ~48 ticks (~4 min at the 5s cadence).
const BACKFILL_CHUNK_MINUTES = 30;

// Max raw history a single FORWARD step processes. Normally the watermark is at
// most one bucket behind, so this never binds — it only bounds the catch-up after
// a long proxy downtime so one statement can't scan hours of raw at once. 60 min
// is an exact multiple of both bucket widths (120s, 300s) so the watermark stays
// bucket-aligned.
const FORWARD_STEP_MINUTES = 60;

// Per-statement timeout for one rollup slice (forward or backward). Generous —
// a coarse-bucket slice over a bounded range is small — but it guarantees a runaway
// plan is cancelled rather than pinning a connection. Backward slices that hit it
// are retried at half width (see runBackfillSlice).
const SLICE_STATEMENT_TIMEOUT_MS = 30_000;

// How far a backward slice may shrink before we give up on it for this pass. At
// 30-min chunks, halving 6 times reaches < 1 min; below that we skip the slice to
// guarantee the walk always makes monotonic progress (a disposable rollup tolerates
// one missing micro-slice far more than an infinite retry loop ever could).
const BACKFILL_MAX_SHRINK_ATTEMPTS = 6;
const MIN_SLICE_MS = 60_000;

// Registry poll cadence shared by BOTH rollup collectors. Gentle: rollup
// maintenance is background catch-up, not a hot path.
const ROLLUP_POLL_INTERVAL_MS = 5_000;

/**
 * Registry name for the CONTINUOUS forward-populate collector (downsamples NEW
 * raw rows into the rollups every tick; runs for the life of the process).
 */
export const ROLLUP_FORWARD_NAME = 'rollup-forward';

/**
 * Registry name for the FINITE backward history-backfill collector (fills
 * pre-watermark history to the 24h horizon, then retires itself / goes dormant).
 */
export const ROLLUP_BACKFILL_NAME = 'rollup-backfill';

/**
 * Build the shared from-raw downsample INSERT for one source. The SAME statement
 * backs forward populate AND backward backfill — only the [$1,$2) range differs —
 * so both paths bucket on IDENTICAL boundaries and the ON CONFLICT upsert is
 * order-independent.
 *
 * `DISTINCT ON (entity, bucket) … ORDER BY entity, bucket, ts DESC` keeps the LAST
 * raw fix in each bucket as the representative point. The bucket is a floor of the
 * raw `ts` to `bucketSec` boundaries via `to_timestamp(floor(epoch/bucketSec)*bucketSec)`
 * (bucketSec is a trusted integer constant, inlined so the planner sees a literal).
 *
 * @param {{rollupTable:string, entityCol:string, valueCols:string[], bucketSec:number}} spec
 * @returns {string} Parameterised SQL; bind params are [$1 loIso, $2 hiIso]
 */
export function buildDownsampleSql({ rollupTable, entityCol, valueCols, bucketSec }) {
  const sec = Number(bucketSec);
  if (!Number.isInteger(sec) || sec <= 0) {
    throw new Error(`buildDownsampleSql: bucketSec must be a positive integer, got ${bucketSec}`);
  }
  const bucketExpr = `to_timestamp(floor(extract(epoch from ts) / ${sec}) * ${sec})`;
  const cols = valueCols.join(', ');
  return (
    `INSERT INTO ${rollupTable} (${entityCol}, bucket_ts, ${cols})\n` +
    `   SELECT DISTINCT ON (${entityCol}, ${bucketExpr})\n` +
    `     ${entityCol}, ${bucketExpr}, ${cols}\n` +
    `   FROM ${rollupTable.replace(/_1m$/, '')}\n` +
    `   WHERE ts >= $1::timestamptz AND ts < $2::timestamptz\n` +
    `     AND lat IS NOT NULL AND lon IS NOT NULL\n` +
    `   ORDER BY ${entityCol}, ${bucketExpr}, ts DESC\n` +
    `   ON CONFLICT (${entityCol}, bucket_ts) DO UPDATE\n` +
    `     SET ${valueCols.map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`
  );
}

/**
 * The two rollup sources. `sql` downsamples raw → rollup for a [$1,$2) range;
 * `bucketSec` is the per-entity bucket width; `rawTable` is consulted only for the
 * backward walk's "is there older data?" early-stop check.
 *
 * @type {ReadonlyArray<{source:'flights'|'ships', rawTable:string, rollupTable:string, entityCol:string, bucketSec:number, sql:string}>}
 */
export const BACKFILL_SOURCES = Object.freeze([
  {
    source: 'flights',
    rawTable: 'flight_snapshots',
    rollupTable: 'flight_snapshots_1m',
    entityCol: 'hex',
    bucketSec: FLIGHT_ROLLUP_BUCKET_SEC,
    sql: buildDownsampleSql({
      rollupTable: 'flight_snapshots_1m',
      entityCol: 'hex',
      valueCols: ['lat', 'lon', 'alt', 'gs', 'track'],
      bucketSec: FLIGHT_ROLLUP_BUCKET_SEC,
    }),
  },
  {
    source: 'ships',
    rawTable: 'ship_snapshots',
    rollupTable: 'ship_snapshots_1m',
    entityCol: 'mmsi',
    bucketSec: SHIP_ROLLUP_BUCKET_SEC,
    sql: buildDownsampleSql({
      rollupTable: 'ship_snapshots_1m',
      entityCol: 'mmsi',
      valueCols: ['lat', 'lon', 'sog', 'cog', 'heading'],
      bucketSec: SHIP_ROLLUP_BUCKET_SEC,
    }),
  },
]);

/**
 * Compute the next backward slice `[lo, hi)` for the walk. PURE (no DB) so the
 * slice arithmetic can be unit-tested in isolation.
 *
 * The cursor is the slice's UPPER bound and moves backward by `chunkMinutes` each
 * call. When a full chunk would cross the retention horizon, `lo` is clamped to the
 * horizon and `reachesHorizon` is set so the caller can mark the source done.
 *
 * @param {number} cursorMs - Current cursor (next slice's upper bound) in epoch ms
 * @param {number} chunkMinutes - Slice width in minutes
 * @param {number} horizonMs - Retention floor in epoch ms (now − ROLLUP_RETENTION_HOURS)
 * @returns {{ loMs: number, hiMs: number, reachesHorizon: boolean } | null}
 *   `null` when the cursor is already at/below the horizon (nothing left to fill).
 */
export function computeBackfillSlice(cursorMs, chunkMinutes, horizonMs) {
  if (!(cursorMs > horizonMs)) return null;
  const hiMs = cursorMs;
  const rawLoMs = hiMs - chunkMinutes * MIN_MS;
  const reachesHorizon = rawLoMs <= horizonMs;
  const loMs = reachesHorizon ? horizonMs : rawLoMs;
  return { loMs, hiMs, reachesHorizon };
}

/**
 * Done-detection for the backward history backfill: TRUE iff EVERY backfill
 * source has reached the retention horizon (its `rollup_backfill_state` row has
 * `done = true`). PURE (no DB) so the completion check is unit-testable in
 * isolation from the database.
 *
 * A source with no state row yet — i.e. the backward walk has never run for it —
 * counts as NOT done, so a fresh database (no rows) is correctly treated as
 * "history still needs filling" and the backfill collector is allowed to start.
 *
 * @param {ReadonlyArray<{source:string, done?:boolean}>} stateRows
 *   Rows from `rollup_backfill_state` (only `source` + `done` are consulted).
 * @returns {boolean} True when all of {@link BACKFILL_SOURCES} are done.
 */
export function allSourcesComplete(stateRows) {
  const doneBySource = new Map(
    (stateRows ?? []).map((r) => [r.source, r.done === true]),
  );
  return BACKFILL_SOURCES.every((src) => doneBySource.get(src.source) === true);
}

/**
 * Read (seeding on first use) the persisted state for a source.
 *
 * On first use both the backward cursor and the forward watermark are seeded to
 * the CURRENT bucket floor: the backward walk then fills history strictly before
 * it, and forward populate fills complete buckets at/after it — together covering
 * everything with no gap and no double-count (idempotent upserts handle the seam).
 *
 * @param {import('pg').Pool} pool
 * @param {{source:string, bucketSec:number}} src
 * @returns {Promise<{ cursorMs:number, done:boolean, forwardMs:number }>}
 */
export async function readRollupState(pool, src) {
  const bucketSec = Number(src.bucketSec);
  const bucketMs = bucketSec * 1000;
  await pool.query(
    `INSERT INTO rollup_backfill_state (source, cursor_ts, forward_ts)
     VALUES ($1,
             to_timestamp(floor(extract(epoch from now()) / $2) * $2),
             to_timestamp(floor(extract(epoch from now()) / $2) * $2))
     ON CONFLICT (source) DO NOTHING`,
    [src.source, bucketSec],
  );
  const { rows } = await pool.query(
    `SELECT cursor_ts, done, forward_ts FROM rollup_backfill_state WHERE source = $1`,
    [src.source],
  );
  const row = rows[0];

  // forward_ts can be NULL on a row created before the column existed; seed it to
  // the current bucket floor and persist so forward populate has a base watermark.
  let forwardMs;
  if (row.forward_ts == null) {
    forwardMs = Math.floor(Date.now() / bucketMs) * bucketMs;
    await pool.query(
      `UPDATE rollup_backfill_state SET forward_ts = $2::timestamptz WHERE source = $1`,
      [src.source, new Date(forwardMs).toISOString()],
    );
  } else {
    forwardMs = new Date(row.forward_ts).getTime();
  }

  return {
    cursorMs: new Date(row.cursor_ts).getTime(),
    done: row.done === true,
    forwardMs,
  };
}

/**
 * Run one downsample INSERT for a [lo,hi) range inside its own transaction with a
 * `SET LOCAL statement_timeout`, so a runaway plan is cancelled instead of pinning
 * the pooled connection. Returns the upserted row count.
 *
 * @param {import('pg').Pool} pool
 * @param {string} sql - One of {@link BACKFILL_SOURCES}.sql
 * @param {string} loIso
 * @param {string} hiIso
 * @param {number} timeoutMs
 * @returns {Promise<number>}
 */
async function runSliceWithTimeout(pool, sql, loIso, hiIso, timeoutMs) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL statement_timeout = ${Number(timeoutMs)}`);
    const res = await client.query(sql, [loIso, hiIso]);
    await client.query('COMMIT');
    return res.rowCount ?? 0;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* connection already broken; pool discards */ }
    throw err;
  } finally {
    client.release();
  }
}

async function updateBackfillCursor(pool, source, loIso, done) {
  await pool.query(
    `UPDATE rollup_backfill_state SET cursor_ts = $2::timestamptz, done = $3, updated_at = now()
     WHERE source = $1`,
    [source, loIso, done],
  );
}

async function updateForwardWatermark(pool, source, hiIso) {
  await pool.query(
    `UPDATE rollup_backfill_state SET forward_ts = $2::timestamptz, updated_at = now()
     WHERE source = $1`,
    [source, hiIso],
  );
}

async function markBackfillDone(pool, source, cursorMs) {
  await pool.query(
    `UPDATE rollup_backfill_state SET done = TRUE, cursor_ts = $2::timestamptz, updated_at = now()
     WHERE source = $1`,
    [source, new Date(cursorMs).toISOString()],
  );
}

async function rawHasOlderRows(pool, rawTable, loIso) {
  const { rows } = await pool.query(
    `SELECT EXISTS(SELECT 1 FROM ${rawTable} WHERE ts < $1::timestamptz) AS more`,
    [loIso],
  );
  return rows[0]?.more === true;
}

/**
 * FORWARD populate: downsample the RAW rows written since this source's watermark
 * into the rollup, then advance the watermark. Only COMPLETE buckets are processed
 * (the window upper bound is "now" floored to the bucket), so each raw row is rolled
 * up exactly once and the newest in-progress bucket is left until it closes.
 *
 * Bounded by FORWARD_STEP_MINUTES so a long downtime gap can never produce one giant
 * statement. A no-op (returns inserted 0) when no new complete bucket exists yet.
 *
 * @param {import('pg').Pool} pool
 * @param {object} src - One entry of {@link BACKFILL_SOURCES}
 * @param {{ nowMs?:number, forwardStepMinutes?:number, sliceTimeoutMs?:number }} [opts]
 * @returns {Promise<{ source:string, inserted:number, loMs:number, hiMs:number }>}
 */
export async function runForwardPopulate(pool, src, opts = {}) {
  const nowMs = opts.nowMs ?? Date.now();
  const stepMs = (opts.forwardStepMinutes ?? FORWARD_STEP_MINUTES) * MIN_MS;
  const timeoutMs = opts.sliceTimeoutMs ?? SLICE_STATEMENT_TIMEOUT_MS;
  const bucketMs = Number(src.bucketSec) * 1000;

  const { forwardMs } = await readRollupState(pool, src);
  const nowFloorMs = Math.floor(nowMs / bucketMs) * bucketMs;
  if (!(forwardMs < nowFloorMs)) {
    return { source: src.source, inserted: 0, loMs: forwardMs, hiMs: forwardMs };
  }

  const hiMs = Math.min(nowFloorMs, forwardMs + stepMs);
  const loIso = new Date(forwardMs).toISOString();
  const hiIso = new Date(hiMs).toISOString();
  const inserted = await runSliceWithTimeout(pool, src.sql, loIso, hiIso, timeoutMs);
  await updateForwardWatermark(pool, src.source, hiIso);
  return { source: src.source, inserted, loMs: forwardMs, hiMs };
}

/**
 * Run ONE bounded BACKWARD backfill slice for a single source and advance its
 * cursor. Idempotent and safe to call repeatedly; a no-op once the source is done.
 *
 * On statement timeout/error the slice is halved (lo raised toward hi) and retried,
 * down to MIN_SLICE_MS; if even the minimal slice fails it is SKIPPED (cursor still
 * advances) so the walk always makes monotonic progress and can never loop forever.
 *
 * @param {import('pg').Pool} pool
 * @param {object} src - One entry of {@link BACKFILL_SOURCES}
 * @param {{ chunkMinutes?:number, retentionHours?:number, nowMs?:number, sliceTimeoutMs?:number }} [opts]
 * @returns {Promise<{ source:string, inserted:number, done:boolean, loMs:number|null, hiMs:number|null, skipped?:boolean }>}
 */
export async function runBackfillSlice(pool, src, opts = {}) {
  const chunkMinutes = opts.chunkMinutes ?? BACKFILL_CHUNK_MINUTES;
  const retentionHours = opts.retentionHours ?? ROLLUP_RETENTION_HOURS;
  const nowMs = opts.nowMs ?? Date.now();
  const timeoutMs = opts.sliceTimeoutMs ?? SLICE_STATEMENT_TIMEOUT_MS;
  const horizonMs = nowMs - retentionHours * 60 * MIN_MS;

  const { cursorMs, done } = await readRollupState(pool, src);
  if (done) return { source: src.source, inserted: 0, done: true, loMs: null, hiMs: null };

  const slice = computeBackfillSlice(cursorMs, chunkMinutes, horizonMs);
  if (slice === null) {
    await markBackfillDone(pool, src.source, cursorMs);
    return { source: src.source, inserted: 0, done: true, loMs: null, hiMs: null };
  }

  const { hiMs } = slice;
  const hiIso = new Date(hiMs).toISOString();

  let widthMs = hiMs - slice.loMs;
  let loMs = slice.loMs;
  let inserted = 0;
  let processed = false;
  let skipped = false;
  let lastErr = null;

  for (let attempt = 0; attempt < BACKFILL_MAX_SHRINK_ATTEMPTS; attempt++) {
    try {
      inserted = await runSliceWithTimeout(pool, src.sql, new Date(loMs).toISOString(), hiIso, timeoutMs);
      processed = true;
      break;
    } catch (err) {
      lastErr = err;
      widthMs = Math.floor(widthMs / 2);
      if (widthMs < MIN_SLICE_MS) break;
      loMs = hiMs - widthMs;
    }
  }

  if (!processed) {
    // Even a minimal slice would not complete. Skip it (advance past it) so the
    // walk keeps making monotonic progress rather than retrying forever.
    loMs = hiMs - MIN_SLICE_MS;
    skipped = true;
    console.error(
      `[rollup-backfill] ${src.source}: slice ending ${hiIso} failed after ${BACKFILL_MAX_SHRINK_ATTEMPTS} shrink attempts (${lastErr?.message ?? lastErr}); skipping to ${new Date(loMs).toISOString()}`,
    );
  }

  // reachesHorizon reflects the lower bound we ACTUALLY processed (which may be
  // above the ideal lo if we shrank/skipped).
  let isDone = loMs <= horizonMs;
  if (!isDone && !skipped && inserted === 0) {
    // Empty slice AND no older raw rows ⇒ raw is shorter than the horizon; stop
    // rather than walk empty ranges all the way back.
    if (!(await rawHasOlderRows(pool, src.rawTable, new Date(loMs).toISOString()))) {
      isDone = true;
    }
  }

  await updateBackfillCursor(pool, src.source, new Date(loMs).toISOString(), isDone);
  return { source: src.source, inserted, done: isDone, loMs, hiMs, skipped };
}

/**
 * Run one BACKWARD slice for EVERY source. Per-source errors are isolated and
 * logged so one bad source can't stall the other; used by the manual script and
 * by {@link runRollupTick}.
 *
 * @param {import('pg').Pool} pool
 * @param {object} [opts] - Forwarded to {@link runBackfillSlice}
 * @returns {Promise<{ inserted:number, allDone:boolean, perSource:object[] }>}
 */
export async function runBackfillPass(pool, opts = {}) {
  const perSource = [];
  let inserted = 0;
  let allDone = true;
  for (const src of BACKFILL_SOURCES) {
    try {
      const r = await runBackfillSlice(pool, src, opts);
      perSource.push(r);
      inserted += r.inserted;
      if (!r.done) allDone = false;
    } catch (err) {
      allDone = false;
      perSource.push({ source: src.source, inserted: 0, done: false, error: err.message });
      console.error(`[rollup-backfill] ${src.source}: backward slice failed:`, err.message);
    }
  }
  return { inserted, allDone, perSource };
}

/**
 * Run FORWARD populate for EVERY source, with per-source error isolation.
 *
 * @param {import('pg').Pool} pool
 * @param {object} [opts] - Forwarded to {@link runForwardPopulate}
 * @returns {Promise<{ inserted:number, perSource:object[] }>}
 */
export async function runForwardPass(pool, opts = {}) {
  const perSource = [];
  let inserted = 0;
  for (const src of BACKFILL_SOURCES) {
    try {
      const r = await runForwardPopulate(pool, src, opts);
      perSource.push(r);
      inserted += r.inserted;
    } catch (err) {
      perSource.push({ source: src.source, inserted: 0, error: err.message });
      console.error(`[rollup-backfill] ${src.source}: forward populate failed:`, err.message);
    }
  }
  return { inserted, perSource };
}

/**
 * One full maintenance tick: forward populate (keep the newest complete bucket
 * current) then one backward slice per source (fill history toward the horizon).
 *
 * @param {import('pg').Pool} pool
 * @param {object} [opts]
 * @returns {Promise<{ inserted:number, forwardInserted:number, backfillInserted:number, allDone:boolean }>}
 */
export async function runRollupTick(pool, opts = {}) {
  const fwd = await runForwardPass(pool, opts);
  const back = await runBackfillPass(pool, opts);
  return {
    inserted: fwd.inserted + back.inserted,
    forwardInserted: fwd.inserted,
    backfillInserted: back.inserted,
    allDone: back.allDone,
  };
}

/**
 * Read `rollup_backfill_state` and report whether the BACKWARD history backfill
 * is complete for ALL sources (see {@link allSourcesComplete}). Used at startup
 * to decide whether the backfill collector should be started at all: when it
 * returns true the collector is retired before its timer ever fires, so a
 * finished backfill never resurrects its 5-second no-op loop across restarts.
 *
 * @param {import('pg').Pool} pool
 * @returns {Promise<boolean>}
 */
export async function isBackfillComplete(pool) {
  const { rows } = await pool.query('SELECT source, done FROM rollup_backfill_state');
  return allSourcesComplete(rows);
}

/**
 * Register the CONTINUOUS forward-populate collector. Every tick it downsamples
 * the RAW rows written since each source's watermark into the rollups (see
 * {@link runForwardPass}) and advances the watermark.
 *
 * This is the live rollup writer: new raw fixes arrive forever, so this collector
 * intentionally runs for the life of the process and is NOT subject to the
 * backfill's dormancy. It is split out from the backward backfill precisely so
 * the finite backfill can retire without stopping ongoing forward population.
 *
 * @param {import('pg').Pool} pool
 * @returns {{ stop: () => void }}
 */
export function createRollupForwardCollector(pool) {
  registerCollector({
    name: ROLLUP_FORWARD_NAME,
    intervalMs: ROLLUP_POLL_INTERVAL_MS,
    enabled: true,
    poll: async () => {
      const { inserted } = await runForwardPass(pool);
      return { newSnapshots: inserted };
    },
    onError: (err) => console.error('[rollup-forward] tick failed:', err.message),
  });
  return { stop() {} };
}

/**
 * Register the FINITE backward history-backfill collector. Each tick fills one
 * bounded slice of pre-watermark history (see {@link runBackfillPass}), walking
 * toward the {@link ROLLUP_RETENTION_HOURS} (24h) horizon.
 *
 * Once EVERY source reaches the horizon (the pass reports `allDone`), the
 * collector RETIRES itself via {@link deregisterCollector}: its 5-second interval
 * is cleared and it is removed from the registry, so it stops ticking and
 * disappears from the admin dashboard instead of polling forever doing no-op
 * (zero-insert) cycles — the bug this collector previously exhibited.
 *
 * Deregistering from inside `poll()` is safe: the in-flight cycle finishes
 * normally (its final stats are still persisted) and only future ticks are
 * cancelled. The persisted `rollup_backfill_state` remains the source of truth,
 * so startup re-evaluates completion via {@link isBackfillComplete} and starts
 * this collector dormant when the backfill is already finished.
 *
 * @param {import('pg').Pool} pool
 * @returns {{ stop: () => void }}
 */
export function createRollupBackfillCollector(pool) {
  registerCollector({
    name: ROLLUP_BACKFILL_NAME,
    intervalMs: ROLLUP_POLL_INTERVAL_MS,
    enabled: true,
    poll: async () => {
      const { inserted, allDone } = await runBackfillPass(pool);
      if (allDone) {
        // History fully filled to the horizon — go dormant: drop the 5s loop and
        // remove the collector so it stops ticking / leaves the dashboard.
        console.log('[rollup-backfill] history backfill complete — retiring collector (going dormant)');
        deregisterCollector(ROLLUP_BACKFILL_NAME);
      }
      return { newSnapshots: inserted, allDone };
    },
    onError: (err) => console.error('[rollup-backfill] tick failed:', err.message),
  });
  return { stop() {} };
}
