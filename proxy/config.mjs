// Central runtime configuration for the Omniscope proxy.
//
// Single source of truth for DATA-HISTORY RETENTION: how far back every
// time-series store is kept and how wide a playback window the API will serve.
// Read ONCE here from the environment so every collector prune, the derived
// rollup horizon, and every /window + /history cap agree on one number.

/**
 * Parse a positive-number environment value, falling back to `fallback` when the
 * value is unset, non-numeric, or <= 0.
 *
 * @param {string|undefined} raw - The raw `process.env.*` string (or undefined).
 * @param {number} fallback - Value to use when `raw` is missing/invalid/non-positive.
 * @returns {number} The parsed positive number, or `fallback`.
 */
export function parseRetentionDays(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Default history retention in days when `HISTORY_RETENTION_DAYS` is unset. */
export const DEFAULT_HISTORY_RETENTION_DAYS = 1;

/**
 * Data-history retention horizon in DAYS — the single knob bounding how much
 * history Postgres keeps and how far back the playback scrubber can reach.
 *
 * Applies uniformly to every time-series store — flight/ship snapshots and their
 * 1-minute playback rollups, the unified `events` table, `gdelt_events`,
 * `tfr_events`, and the source-scoped Liveuamap history — and to every playback
 * `/window` + `/history` API cap.
 *
 * DEFAULT 1 DAY keeps the database tiny, which is ideal for a small or free
 * Postgres (e.g. Railway). Raise it (e.g. `HISTORY_RETENTION_DAYS=7`) to keep a
 * longer time-travel scrubback at the cost of proportionally more disk. Must be
 * > 0; unset/invalid/non-positive values fall back to the default.
 *
 * NOTE: this is HISTORY retention only. The live in-memory caches —
 * `FLIGHT_UNION_WINDOW_MS` / `SHIP_UNION_WINDOW_MS` and the lightning relay
 * window — are live-freshness windows, NOT history, and are configured
 * independently (they are intentionally unaffected by this value).
 *
 * @type {number}
 */
export const HISTORY_RETENTION_DAYS = parseRetentionDays(
  process.env.HISTORY_RETENTION_DAYS,
  DEFAULT_HISTORY_RETENTION_DAYS,
);

/** {@link HISTORY_RETENTION_DAYS} expressed in hours (days × 24). */
export const HISTORY_RETENTION_HOURS = HISTORY_RETENTION_DAYS * 24;

/** {@link HISTORY_RETENTION_DAYS} expressed in milliseconds — the playback-window cap. */
export const HISTORY_RETENTION_MS = HISTORY_RETENTION_DAYS * 24 * 60 * 60 * 1000;
