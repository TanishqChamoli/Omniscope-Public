// Flight collector: polls adsb.lol every 5 seconds into an in-memory live
// snapshot cache, then flushes qualifying positions to Postgres every 60 s
// (the DB-write interval is registry-managed so the admin dashboard can adjust
// it without touching the live-feed cadence).
//
// Architecture:
//   • 5s live-fetch loop  → updates `liveCache` (serves /api/flights/global etc.)
//   • 60s registry poll() → reads `liveCache`, runs dedup, writes to Postgres
//
// The LIVE view reads entirely from `liveCache` (5s refresh) and never touches
// the DB, so the 60s DB-write interval has zero effect on liveness. It feeds
// only history/trails/playback, where 60s resolution is more than adequate
// (trails bucket to 30 min; slowest playback is ~1 min/s). Doubling from 30s
// halves flight_snapshots row growth.
//
// The admin "interval" control governs the DB-write cadence only; the live
// fetch is always 5 s regardless.

import { haversineMeters, headingDeltaDeg } from './geo.mjs';
import { registerCollector } from './registry.mjs';
import { ROLLUP_RETENTION_HOURS } from './rollupConfig.mjs';
import { HISTORY_RETENTION_DAYS } from '../config.mjs';

/** Independent fetch cadence for the in-memory live snapshot cache. */
const LIVE_FETCH_INTERVAL_MS = 5_000;

// The live view is served entirely from liveCache (5s refresh) and never reads
// the DB, so 60s DB writes don't affect liveness — only history/playback resolution.
/** Default DB-write interval (admin dashboard may override via registry). */
const DEFAULT_DB_WRITE_INTERVAL_MS = 60_000;

/**
 * Rolling union window: aircraft seen within this many ms are kept in
 * `liveCache` even if absent from the latest fetch (recovers ADS-B feeder
 * flicker). Override via the `FLIGHT_UNION_WINDOW_MS` env var.
 */
const _envUnionMs = Number(process.env.FLIGHT_UNION_WINDOW_MS);
const UNION_WINDOW_MS = Number.isFinite(_envUnionMs) && _envUnionMs > 0 ? _envUnionMs : 90_000;

const TTL_CLEANUP_INTERVAL_MS = 60 * 60 * 1_000; // hourly
const TTL_INITIAL_DELAY_MS = 10_000;
// Raw flight_snapshots + flights-dimension retention. Sourced from the central
// HISTORY_RETENTION_DAYS knob (default 1 day) so all history ages out together.
const RETENTION_DAYS = HISTORY_RETENTION_DAYS;

// Dedup thresholds — insert a new snapshot only when one or more is exceeded.
const MIN_INTERVAL_MS = 30_000; // ≥30 s since last stored snapshot
const MIN_DISTANCE_M = 30;      // moved ≥30 m
const MIN_HEADING_DEG = 5;      // heading changed ≥5°
const MIN_ALT_FT = 100;         // altitude changed ≥100 ft

const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// ---------------------------------------------------------------------------
// Module-level live snapshot cache (hex → normalized aircraft entry)
// Updated by the 5s fetch loop; read by poll() and the HTTP API handlers.
// ---------------------------------------------------------------------------

/**
 * Rolling-union live snapshot cache. Maps ICAO hex → most-recent observed
 * state plus a `lastSeen` epoch-ms timestamp. Entries are evicted after
 * `UNION_WINDOW_MS` ms of absence so the map stays bounded.
 *
 * @type {Map<string, {hex:string, lat:number, lon:number, alt:number|null, gs:number|null, track:number|null, baroRate:number|null, squawk:string|null, nic:number|null, nacP:number|null, callsign:string|null, registration:string|null, type:string|null, dbFlags:number, lastSeen:number}>}
 */
const liveCache = new Map();

/**
 * Returns the current in-memory live aircraft snapshot.
 * Safe to call at any time — returns an empty map before the first fetch.
 *
 * @returns {typeof liveCache}
 */
export function getLiveAircraft() {
  return liveCache;
}

/**
 * Apply a batch of fresh, normalized aircraft entries to a rolling-union cache.
 *
 * Upserts every entry (stamping `lastSeen = nowMs`) then evicts all entries
 * with `lastSeen < cutoffMs`. Exported as a pure function that operates on any
 * Map so it can be unit-tested directly without network or DB access.
 *
 * @param {Map<string, object>} cache - Rolling-union map (mutated in place)
 * @param {Array<{hex:string, lat:number, lon:number, [key:string]:any}>} parsedEntries
 *   Normalized aircraft (hex, lat, lon already validated)
 * @param {number} nowMs - Current epoch ms; stamps `lastSeen` on upserted entries
 * @param {number} cutoffMs - Epoch ms threshold; entries with `lastSeen < cutoffMs` are evicted
 */
export function applyUnionUpdate(cache, parsedEntries, nowMs, cutoffMs) {
  for (const entry of parsedEntries) {
    cache.set(entry.hex, { ...entry, lastSeen: nowMs });
  }
  for (const [hex, value] of cache) {
    if (value.lastSeen < cutoffMs) cache.delete(hex);
  }
}

/**
 * Create and register the flight collector against a pool and upstream fetcher.
 *
 * Two independent loops are started:
 *   1. A 5 s live-fetch loop that updates `liveCache` and serves the HTTP API.
 *   2. A registry-managed DB-write poll (default 60 s) that deduplicates and
 *      persists positions from `liveCache` to Postgres.
 *
 * @param {import('pg').Pool} pool
 * @param {() => Promise<{ac?: object[]}>} fetchGlobalAircraft
 * @returns {{stop: () => void}}
 */
export function createFlightCollector(pool, fetchGlobalAircraft) {
  /** @type {Map<string, {ts:number, lat:number, lon:number, track:number|null, alt:number|null}>} */
  const lastStored = new Map();

  let liveFetchTimer = null;
  let ttlTimer = null;
  let ttlInitialTimer = null;

  // ── Live fetch loop ───────────────────────────────────────────────────────

  async function updateLiveCache() {
    const data = await fetchGlobalAircraft();
    const aircraft = Array.isArray(data?.ac) ? data.ac : [];
    const nowMs = Date.now();

    // Normalize the fresh batch; skip entries missing identity or position.
    const parsed = [];
    for (const a of aircraft) {
      const hex = typeof a.hex === 'string' ? a.hex.toLowerCase() : null;
      if (!hex) continue;
      const lat = numOrNull(a.lat);
      const lon = numOrNull(a.lon);
      if (lat == null || lon == null) continue;

      const alt = typeof a.alt_baro === 'number' ? Math.round(a.alt_baro) : null;
      const gs = numOrNull(a.gs);
      const track = numOrNull(a.track);
      const baroRate = typeof a.baro_rate === 'number' ? Math.round(a.baro_rate) : null;
      const squawk = typeof a.squawk === 'string' ? a.squawk : null;
      const nic = typeof a.nic === 'number' && Number.isFinite(a.nic) ? Math.trunc(a.nic) : null;
      const nacP = typeof a.nac_p === 'number' && Number.isFinite(a.nac_p) ? Math.trunc(a.nac_p) : null;
      const callsign = typeof a.flight === 'string' ? a.flight.trim() || null : null;
      const registration = typeof a.r === 'string' ? a.r.trim() || null : null;
      const type = typeof a.t === 'string' ? a.t.trim() || null : null;
      const dbFlags = Number.isFinite(a.dbFlags) ? a.dbFlags : 0;

      parsed.push({ hex, lat, lon, alt, gs, track, baroRate, squawk, nic, nacP, callsign, registration, type, dbFlags });
    }

    applyUnionUpdate(liveCache, parsed, nowMs, nowMs - UNION_WINDOW_MS);
  }

  // ── DB-write poll (registered with the registry at DEFAULT_DB_WRITE_INTERVAL_MS) ──

  async function poll() {
    const tsMs = Date.now();
    const tsIso = new Date(tsMs).toISOString();

    // Only write aircraft that were observed within the current DB-write window.
    // Aircraft still present in the rolling-union cache but not freshly seen
    // would receive a misleading "now" timestamp — excluding them prevents
    // persisting stale ghost positions as if they were freshly observed.
    const freshCutoffMs = tsMs - (DEFAULT_DB_WRITE_INTERVAL_MS + LIVE_FETCH_INTERVAL_MS * 2);

    const snap = { hex: [], lat: [], lon: [], alt: [], gs: [], track: [], baroRate: [], squawk: [], nic: [], nacP: [] };
    const dim = { hex: [], callsign: [], registration: [], type: [], dbFlags: [], lat: [], lon: [], alt: [], gs: [], track: [] };

    for (const a of liveCache.values()) {
      if (a.lastSeen < freshCutoffMs) continue;
      const { hex, lat, lon, alt, gs, track, baroRate, squawk, nic, nacP, callsign, registration, type, dbFlags } = a;

      // Dimension row always upserted (keeps last_* fresh for every sighting).
      dim.hex.push(hex);
      dim.callsign.push(callsign);
      dim.registration.push(registration);
      dim.type.push(type);
      dim.dbFlags.push(dbFlags);
      dim.lat.push(lat);
      dim.lon.push(lon);
      dim.alt.push(alt);
      dim.gs.push(gs);
      dim.track.push(track);

      const prev = lastStored.get(hex);
      let store = !prev;
      if (prev) {
        if (tsMs - prev.ts >= MIN_INTERVAL_MS) store = true;
        else if (haversineMeters(prev.lat, prev.lon, lat, lon) >= MIN_DISTANCE_M) store = true;
        else if (track != null && prev.track != null && headingDeltaDeg(prev.track, track) >= MIN_HEADING_DEG) store = true;
        else if (alt != null && prev.alt != null && Math.abs(alt - prev.alt) >= MIN_ALT_FT) store = true;
      }
      if (store) {
        snap.hex.push(hex);
        snap.lat.push(lat);
        snap.lon.push(lon);
        snap.alt.push(alt);
        snap.gs.push(gs);
        snap.track.push(track);
        snap.baroRate.push(baroRate);
        snap.squawk.push(squawk);
        snap.nic.push(nic);
        snap.nacP.push(nacP);
        lastStored.set(hex, { ts: tsMs, lat, lon, track, alt });
      }
    }

    return persist(snap, dim, tsIso);
  }

  // ── Postgres persistence (unchanged from before) ──────────────────────────

  async function persist(snap, dim, tsIso) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      let newSnapshots = 0;
      if (snap.hex.length > 0) {
        const res = await client.query(
          `INSERT INTO flight_snapshots (hex, ts, lat, lon, alt, gs, track, baro_rate, squawk, nic, nac_p)
           SELECT u.hex, $11::timestamptz, u.lat, u.lon, u.alt, u.gs, u.track, u.baro_rate, u.squawk, u.nic, u.nac_p
           FROM UNNEST($1::text[], $2::float8[], $3::float8[], $4::int[], $5::float8[], $6::float8[], $7::int[], $8::text[], $9::int[], $10::int[])
             AS u(hex, lat, lon, alt, gs, track, baro_rate, squawk, nic, nac_p)
           ON CONFLICT (hex, ts) DO NOTHING`,
          [snap.hex, snap.lat, snap.lon, snap.alt, snap.gs, snap.track, snap.baroRate, snap.squawk, snap.nic, snap.nacP, tsIso],
        );
        newSnapshots = res.rowCount;
      }

      // The flight_snapshots_1m rollup is a TRUE downsample of the raw rows above,
      // produced out-of-band by db/rollupBackfill.mjs (one last-fix row per hex
      // per 2-min bucket). It is deliberately NOT written from this live batch:
      // doing so emits a row for every aircraft every cycle and inflates the
      // rollup toward raw size. See rollupConfig.mjs for the design rationale.

      let newAircraft = 0;
      if (dim.hex.length > 0) {
        const res = await client.query(
          `WITH upserted AS (
             INSERT INTO flights (hex, callsign, registration, type, db_flags, first_seen, last_seen, last_lat, last_lon, last_alt, last_gs, last_track)
             SELECT u.hex, u.callsign, u.registration, u.type, u.db_flags, $11::timestamptz, $11::timestamptz, u.lat, u.lon, u.alt, u.gs, u.track
             FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::int[], $6::float8[], $7::float8[], $8::int[], $9::float8[], $10::float8[])
               AS u(hex, callsign, registration, type, db_flags, lat, lon, alt, gs, track)
             ON CONFLICT (hex) DO UPDATE SET
               callsign     = COALESCE(EXCLUDED.callsign, flights.callsign),
               registration = COALESCE(EXCLUDED.registration, flights.registration),
               type         = COALESCE(EXCLUDED.type, flights.type),
               db_flags     = EXCLUDED.db_flags,
               last_seen    = EXCLUDED.last_seen,
               last_lat     = EXCLUDED.last_lat,
               last_lon     = EXCLUDED.last_lon,
               last_alt     = EXCLUDED.last_alt,
               last_gs      = EXCLUDED.last_gs,
               last_track   = EXCLUDED.last_track
             RETURNING (xmax = 0) AS inserted
           )
           SELECT count(*) FILTER (WHERE inserted) AS new_aircraft FROM upserted`,
          [dim.hex, dim.callsign, dim.registration, dim.type, dim.dbFlags, dim.lat, dim.lon, dim.alt, dim.gs, dim.track, tsIso],
        );
        newAircraft = Number(res.rows[0]?.new_aircraft ?? 0);
      }

      await client.query('COMMIT');
      return { newSnapshots, newAircraft };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  // ── TTL cleanup ───────────────────────────────────────────────────────────

  async function runTtlCleanup() {
    try {
      // Snapshots first (no FK to flights, but logical order: facts before dim).
      const snapRes = await pool.query(
        `DELETE FROM flight_snapshots WHERE ts < now() - ($1::int * interval '1 day')`,
        [RETENTION_DAYS],
      );
      if (snapRes.rowCount > 0) {
        console.log(`[collector] TTL cleanup removed ${snapRes.rowCount} snapshot(s) older than ${RETENTION_DAYS} days`);
      }

      // Prune the rollup to the SHORT playback-window retention (24h), not the
      // raw 5-day retention. The rollup only backs wide-window playback, which is
      // itself capped at ROLLUP_RETENTION_HOURS, so anything older is dead weight.
      // This aggressive prune is the PRIMARY lever bounding rollup size (see
      // rollupConfig.mjs).
      const rollupRes = await pool.query(
        `DELETE FROM flight_snapshots_1m WHERE bucket_ts < now() - ($1::int * interval '1 hour')`,
        [ROLLUP_RETENTION_HOURS],
      );
      if (rollupRes.rowCount > 0) {
        console.log(`[collector] TTL cleanup removed ${rollupRes.rowCount} rollup bucket(s) older than ${ROLLUP_RETENTION_HOURS}h`);
      }

      // Prune the flights dimension: aircraft not seen within the retention window
      // have no remaining snapshots and no active signal — safe to drop.
      const dimRes = await pool.query(
        `DELETE FROM flights WHERE last_seen < now() - ($1::int * interval '1 day')`,
        [RETENTION_DAYS],
      );
      if (dimRes.rowCount > 0) {
        console.log(`[collector] TTL cleanup removed ${dimRes.rowCount} stale aircraft from flights dimension (not seen in ${RETENTION_DAYS} days)`);
      }
    } catch (err) {
      console.error('[collector] TTL cleanup failed:', err.message);
    }
  }

  // ── Wiring ────────────────────────────────────────────────────────────────

  // Start the independent 5s live-fetch loop immediately.
  updateLiveCache().catch((err) => console.error('[collector] initial live fetch failed:', err.message));
  liveFetchTimer = setInterval(() => {
    updateLiveCache().catch((err) => console.error('[collector] live fetch error:', err.message));
  }, LIVE_FETCH_INTERVAL_MS);

  // The registry manages the DB-write interval (60s default; admin-overridable).
  registerCollector({
    name: 'flights',
    intervalMs: DEFAULT_DB_WRITE_INTERVAL_MS,
    enabled: true,
    poll,
  });

  // TTL cleanup runs independently of the registry's poll lifecycle so that
  // pausing the flights collector does NOT stop retention enforcement.
  ttlInitialTimer = setTimeout(runTtlCleanup, TTL_INITIAL_DELAY_MS);
  ttlTimer = setInterval(runTtlCleanup, TTL_CLEANUP_INTERVAL_MS);

  return {
    stop() {
      if (liveFetchTimer) clearInterval(liveFetchTimer);
      if (ttlInitialTimer) clearTimeout(ttlInitialTimer);
      if (ttlTimer) clearInterval(ttlTimer);
      liveFetchTimer = ttlInitialTimer = ttlTimer = null;
    },
  };
}
