// Collector registry — the control plane for every background collector.
//
// Today only the flight collector registers here; Phase 2 (satellites),
// Phase 2.5 (wildfires) and Phase 4 (ships) will register the same way. The
// registry owns:
//   - each collector's setInterval lifecycle (start/stop/reschedule)
//   - a per-collector overlap guard (a slow cycle never runs in parallel)
//   - in-memory runtime stats (last run, throughput, totals, last error)
//   - DB-backed config persistence: `enabled` + `interval_ms` survive restarts
//
// A collector is a plain object:
//   {
//     name: string,
//     intervalMs: number,           // default poll interval (DB overrides it)
//     enabled: boolean,             // default enabled (DB overrides it)
//     poll: async () => ({ newSnapshots: number, newAircraft?: number, ... }),
//     onError?: (err) => void,
//   }
// `poll()` should return an object whose `newSnapshots` is the batch size for
// that cycle (used for throughput + the `last_batch_size` column).

const THROUGHPUT_WINDOW_MS = 60_000; // rolling window for snapshots/min
const INTERVAL_MIN_MS = 1_000; // 1 second
const INTERVAL_MAX_MS = 3_600_000; // 1 hour

/** @type {import('pg').Pool | null} */
let pool = null;

/**
 * Map of collector name -> internal registry entry. Exported so callers can
 * iterate/inspect, but mutation should go through the functions below.
 *
 * @type {Map<string, object>}
 */
export const registry = new Map();

/**
 * Inject the Postgres pool used for config + stats persistence. Must be called
 * once on startup before {@link loadConfigFromDb}. Collectors can still be
 * registered before the pool exists (registration is pure in-memory).
 *
 * @param {import('pg').Pool} p
 */
export function setRegistryPool(p) {
  pool = p;
}

function freshState() {
  return {
    lastRunAt: null,
    lastSuccessAt: null,
    lastError: null,
    lastErrorAt: null,
    totalRuns: 0,
    totalFailures: 0,
    lastDurationMs: null,
    lastBatchSize: null,
    recent: [], // [{ at: epochMs, n: batchSize }] pruned to THROUGHPUT_WINDOW_MS
  };
}

/**
 * Register (or re-register) a collector. Re-registering preserves the existing
 * runtime state and timer so a hot module reload doesn't reset counters.
 *
 * @param {{name: string, intervalMs: number, enabled?: boolean, poll: () => Promise<object>, onError?: (err: Error) => void}} collector
 * @returns {object} The internal registry entry
 * @throws {Error} If name/poll/intervalMs are invalid
 */
export function registerCollector(collector) {
  const { name, intervalMs, enabled = true, poll, onError } = collector ?? {};
  if (typeof name !== 'string' || name.length === 0) {
    throw new Error('registerCollector: collector.name is required');
  }
  if (typeof poll !== 'function') {
    throw new Error(`registerCollector: collector ${name} requires a poll() function`);
  }
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new Error(`registerCollector: collector ${name} requires a positive intervalMs`);
  }

  const existing = registry.get(name);
  const entry = {
    name,
    defaultIntervalMs: intervalMs,
    intervalMs,
    enabled: enabled !== false,
    poll,
    onError: typeof onError === 'function' ? onError : null,
    timer: null,
    inFlight: false,
    state: existing ? existing.state : freshState(),
  };
  registry.set(name, entry);
  return entry;
}

function pruneRecent(entry) {
  const cutoff = Date.now() - THROUGHPUT_WINDOW_MS;
  entry.state.recent = entry.state.recent.filter((e) => e.at >= cutoff);
}

function throughputPerMin(entry) {
  pruneRecent(entry);
  return entry.state.recent.reduce((sum, e) => sum + (e.n || 0), 0);
}

/**
 * Snapshot the public-facing state of one collector (the shape the admin
 * `/admin/api/status` endpoint serves).
 *
 * @param {string} name
 * @returns {object|null} Null when the collector is not registered
 */
export function getCollectorState(name) {
  const entry = registry.get(name);
  if (!entry) return null;
  const s = entry.state;
  return {
    name: entry.name,
    enabled: entry.enabled,
    intervalMs: entry.intervalMs,
    running: entry.timer != null,
    lastRunAt: s.lastRunAt,
    lastSuccessAt: s.lastSuccessAt,
    lastError: s.lastError,
    lastErrorAt: s.lastErrorAt,
    totalRuns: s.totalRuns,
    totalFailures: s.totalFailures,
    lastDurationMs: s.lastDurationMs,
    lastBatchSize: s.lastBatchSize,
    throughputPerMin: throughputPerMin(entry),
  };
}

/**
 * Snapshot every registered collector's state.
 *
 * @returns {object[]}
 */
export function listCollectorStates() {
  return [...registry.keys()].map((name) => getCollectorState(name));
}

async function runCollector(entry) {
  if (entry.inFlight) {
    // Overlap guard: a slow upstream/DB cycle must never run in parallel.
    console.warn(`[registry] ${entry.name}: previous cycle still in flight; skipping tick`);
    return;
  }
  entry.inFlight = true;
  const startedMs = Date.now();
  const s = entry.state;
  s.lastRunAt = new Date(startedMs).toISOString();
  s.totalRuns += 1;
  try {
    const result = await entry.poll();
    const batch = Number(result?.newSnapshots ?? 0) || 0;
    s.lastSuccessAt = new Date().toISOString();
    s.lastDurationMs = Date.now() - startedMs;
    s.lastBatchSize = batch;
    s.lastError = null;
    s.lastErrorAt = null;
    s.recent.push({ at: Date.now(), n: batch });
    pruneRecent(entry);
  } catch (err) {
    s.totalFailures += 1;
    s.lastDurationMs = Date.now() - startedMs;
    s.lastError = err?.message ?? String(err);
    s.lastErrorAt = new Date().toISOString();
    if (entry.onError) {
      try {
        entry.onError(err);
      } catch (hookErr) {
        console.error(`[registry] ${entry.name}: onError hook threw:`, hookErr.message);
      }
    }
    console.error(`[registry] ${entry.name}: cycle failed:`, s.lastError);
  } finally {
    entry.inFlight = false;
    // Persist stats after every cycle so they survive a restart. Non-fatal:
    // a transient DB hiccup must not break the collection loop.
    persistState(entry).catch((e) =>
      console.error(`[registry] ${entry.name}: stat persist failed:`, e.message),
    );
  }
}

function startTimer(entry, { immediate = true } = {}) {
  if (entry.timer) return;
  if (immediate) runCollector(entry);
  entry.timer = setInterval(() => runCollector(entry), entry.intervalMs);
}

function stopTimer(entry) {
  if (entry.timer) {
    clearInterval(entry.timer);
    entry.timer = null;
  }
}

/**
 * Start the interval loop for every enabled collector. Disabled (paused)
 * collectors are left stopped. Call after {@link loadConfigFromDb}.
 */
export function startAllCollectors() {
  for (const entry of registry.values()) {
    if (entry.enabled) {
      console.log(`[registry] ${entry.name}: starting — interval ${entry.intervalMs}ms`);
      startTimer(entry);
    } else {
      console.log(`[registry] ${entry.name}: disabled (paused) — not starting`);
    }
  }
}

/**
 * Stop every collector's interval loop. Useful for graceful shutdown/tests.
 */
export function stopAllCollectors() {
  for (const entry of registry.values()) stopTimer(entry);
}

/**
 * Permanently remove a collector from the registry: stop its interval loop and
 * drop it from the in-memory map, so it no longer appears in
 * {@link listCollectorStates} (and therefore disappears from the admin
 * dashboard / health check). Unlike {@link pauseCollector}, this does NOT persist
 * `enabled = false`; the collector's `collectors` row — and its final cumulative
 * stats, written by the last cycle — is left intact, so a later restart can
 * re-register it from scratch if its work is needed again.
 *
 * Intended for self-retiring, FINITE collectors (e.g. the one-shot rollup history
 * backfill) that should go fully dormant once their job is done rather than keep
 * ticking forever doing no-op cycles. Safe to call from inside a collector's own
 * `poll()`: the in-flight cycle finishes normally (the caller still holds the
 * entry reference) and only future ticks are cancelled. Idempotent — removing an
 * unknown or already-removed collector is a harmless no-op.
 *
 * @param {string} name
 * @returns {boolean} True if a collector was found and removed; false otherwise.
 */
export function deregisterCollector(name) {
  const entry = registry.get(name);
  if (!entry) return false;
  stopTimer(entry);
  registry.delete(name);
  console.log(`[registry] ${name}: deregistered — dormant (removed from registry)`);
  return true;
}

// ---------------------------------------------------------------------------
// Postgres persistence
// ---------------------------------------------------------------------------

async function ensureRow(entry) {
  if (!pool) return;
  await pool.query(
    `INSERT INTO collectors (name, enabled, interval_ms)
     VALUES ($1, $2, $3)
     ON CONFLICT (name) DO NOTHING`,
    [entry.name, entry.enabled, entry.intervalMs],
  );
}

async function persistConfig(entry) {
  if (!pool) return;
  await pool.query(
    `UPDATE collectors SET enabled = $2, interval_ms = $3, updated_at = now() WHERE name = $1`,
    [entry.name, entry.enabled, entry.intervalMs],
  );
}

async function persistState(entry) {
  if (!pool) return;
  const s = entry.state;
  await pool.query(
    `UPDATE collectors SET
       last_run_at = $2, last_success_at = $3, last_error = $4, last_error_at = $5,
       total_runs = $6, total_failures = $7, last_duration_ms = $8, last_batch_size = $9,
       updated_at = now()
     WHERE name = $1`,
    [
      entry.name,
      s.lastRunAt,
      s.lastSuccessAt,
      s.lastError,
      s.lastErrorAt,
      s.totalRuns,
      s.totalFailures,
      s.lastDurationMs,
      s.lastBatchSize,
    ],
  );
}

/**
 * Seed a `collectors` row for every registered collector (defaults), then load
 * the persisted `enabled` + `interval_ms` config AND prior cumulative stats
 * back into memory. This makes pause/resume/interval changes — and the running
 * totals — survive proxy restarts.
 *
 * @returns {Promise<void>}
 */
export async function loadConfigFromDb() {
  if (!pool) return;
  for (const entry of registry.values()) {
    await ensureRow(entry);
  }
  const names = [...registry.keys()];
  if (names.length === 0) return;
  const { rows } = await pool.query(
    `SELECT name, enabled, interval_ms, last_run_at, last_success_at, last_error, last_error_at,
            total_runs, total_failures, last_duration_ms, last_batch_size
     FROM collectors WHERE name = ANY($1)`,
    [names],
  );
  for (const row of rows) {
    const entry = registry.get(row.name);
    if (!entry) continue;
    entry.enabled = row.enabled;
    entry.intervalMs = row.interval_ms;
    const s = entry.state;
    s.lastRunAt = row.last_run_at ? new Date(row.last_run_at).toISOString() : null;
    s.lastSuccessAt = row.last_success_at ? new Date(row.last_success_at).toISOString() : null;
    s.lastError = row.last_error ?? null;
    s.lastErrorAt = row.last_error_at ? new Date(row.last_error_at).toISOString() : null;
    s.totalRuns = Number(row.total_runs) || 0;
    s.totalFailures = Number(row.total_failures) || 0;
    s.lastDurationMs = row.last_duration_ms ?? null;
    s.lastBatchSize = row.last_batch_size ?? null;
    console.log(
      `[registry] ${entry.name}: loaded config (enabled=${entry.enabled}, intervalMs=${entry.intervalMs}, totalRuns=${s.totalRuns})`,
    );
  }
}

// ---------------------------------------------------------------------------
// Admin control operations (used by /admin/api/* routes)
// ---------------------------------------------------------------------------

/**
 * Pause a collector: stop its interval and persist `enabled = false`.
 *
 * @param {string} name
 * @returns {Promise<object>} The updated collector state
 * @throws {Error} If the collector is unknown
 */
export async function pauseCollector(name) {
  const entry = registry.get(name);
  if (!entry) throw new Error(`unknown collector: ${name}`);
  entry.enabled = false;
  stopTimer(entry);
  await persistConfig(entry);
  console.log(`[registry] ${name}: paused`);
  return getCollectorState(name);
}

/**
 * Resume a collector: persist `enabled = true` and (re)start its interval.
 *
 * @param {string} name
 * @returns {Promise<object>} The updated collector state
 * @throws {Error} If the collector is unknown
 */
export async function resumeCollector(name) {
  const entry = registry.get(name);
  if (!entry) throw new Error(`unknown collector: ${name}`);
  entry.enabled = true;
  await persistConfig(entry);
  startTimer(entry);
  console.log(`[registry] ${name}: resumed`);
  return getCollectorState(name);
}

/**
 * Change a collector's poll interval. Validated to [1s, 1h]. Persists to the DB
 * and reschedules the running timer (no immediate poll on reschedule).
 *
 * @param {string} name
 * @param {number} intervalMs
 * @returns {Promise<object>} The updated collector state
 * @throws {Error} `INVALID_INTERVAL` if out of range, or if collector unknown
 */
export async function setCollectorInterval(name, intervalMs) {
  const entry = registry.get(name);
  if (!entry) throw new Error(`unknown collector: ${name}`);
  const ms = Math.trunc(Number(intervalMs));
  if (!Number.isFinite(ms) || ms < INTERVAL_MIN_MS || ms > INTERVAL_MAX_MS) {
    const err = new Error(
      `intervalMs must be an integer between ${INTERVAL_MIN_MS} and ${INTERVAL_MAX_MS}`,
    );
    err.code = 'INVALID_INTERVAL';
    throw err;
  }
  entry.intervalMs = ms;
  await persistConfig(entry);
  if (entry.enabled && entry.timer) {
    stopTimer(entry);
    startTimer(entry, { immediate: false });
  }
  console.log(`[registry] ${name}: interval set to ${ms}ms`);
  return getCollectorState(name);
}

/**
 * Database-level stats for the admin dashboard: table count, flight_snapshots
 * row count, and total database size in MB.
 *
 * @returns {Promise<{totalTables: number, flightSnapshotsRows: number, dbSizeMb: number}|null>}
 */
export async function getAdminDbStats() {
  if (!pool) return null;
  const { rows } = await pool.query(`
    SELECT
      (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public') AS total_tables,
      (SELECT CASE
                WHEN to_regclass('public.flight_snapshots') IS NULL THEN 0
                ELSE (SELECT count(*) FROM flight_snapshots)
              END)                                                                   AS flight_snapshots_rows,
      round((pg_database_size(current_database()) / 1024.0 / 1024.0)::numeric, 2)    AS db_size_mb`);
  const r = rows[0];
  return {
    totalTables: Number(r.total_tables),
    flightSnapshotsRows: Number(r.flight_snapshots_rows),
    dbSizeMb: Number(r.db_size_mb),
  };
}
