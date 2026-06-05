// Shared rollup configuration — the single source of truth for the playback
// rollups (flight_snapshots_1m / ship_snapshots_1m).
//
// These constants are imported by BOTH the writer (db/rollupBackfill.mjs, which
// downsamples raw snapshots into the rollups) and the reader (db/queries.mjs,
// whose window read-routing must bucket on EXACTLY the same boundaries). Keeping
// them here guarantees the two sides never drift.
//
// Re-architecture 2026-06-01 (notepad rollup re-design): the previous design
// emitted the entire live union cache into a 1-minute rollup every minute and
// kept it for 5 days, so the rollup ballooned to ~16M rows — nearly the size of
// the raw table it was meant to summarise. The fix has two levers:
//
//   1. PRIMARY — bound rollup retention to the playback window (24h), not the
//      raw 5-day retention. A rollup older than the longest playback window is
//      dead weight, so pruning to ROLLUP_RETENTION_HOURS caps the table size
//      permanently regardless of bucket granularity.
//   2. SECONDARY — coarser, per-entity buckets (ships 5-min, flights 2-min) and
//      a TRUE downsample FROM RAW (one representative row per entity per bucket),
//      which guarantees the rollup row count is <= the raw distinct entity-bucket
//      count (never the cache-emit explosion of the old design).

import { HISTORY_RETENTION_HOURS } from '../config.mjs';

/**
 * Flight rollup bucket width in seconds (2 minutes). Aircraft move fast and the
 * raw collector dedups to ~30s, so a 2-min bucket keeps ~1 representative point
 * per aircraft per 2 minutes — smooth enough for wide-window playback while
 * cutting rollup rows ~4x vs raw.
 *
 * @type {number}
 */
export const FLIGHT_ROLLUP_BUCKET_SEC = 120;

/**
 * Ship rollup bucket width in seconds (5 minutes). Vessels move slowly and AIS
 * is sparse, so a 5-min bucket is more than adequate for playback and cuts
 * rollup rows further than the flight bucket.
 *
 * @type {number}
 */
export const SHIP_ROLLUP_BUCKET_SEC = 300;

/**
 * Rollup retention horizon in hours. The rollups exist solely to back wide-window
 * playback, which is itself capped at this same horizon (see WINDOW_MAX_DURATION
 * in queries.mjs / server.mjs), so any bucket older than this can never be read.
 * Both the TTL prune (collectors) and the backward backfill walk (rollupBackfill)
 * use this as their floor — this is the PRIMARY lever that bounds rollup size.
 *
 * Derived from the central {@link HISTORY_RETENTION_DAYS} knob (days × 24) so the
 * rollups, the raw snapshot tables, and the playback-window cap all age out on
 * one configurable horizon. Default 1 day → 24h, matching the prior fixed value.
 *
 * @type {number}
 */
export const ROLLUP_RETENTION_HOURS = HISTORY_RETENTION_HOURS;
