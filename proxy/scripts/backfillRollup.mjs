#!/usr/bin/env node
// Manual, off-hours rollup backfill (perf audit 2026-05-31 / notepad p11, F1/#4).
//
// This is the user-run "option B" alternative to the background collector
// (db/rollupBackfill.mjs). It drives the SAME bounded, slice-by-slice walk — and
// the SAME rollup_backfill_state cursor — to completion in one pass, using a
// larger chunk and no inter-slice delay so it catches up fast when run off-hours.
//
// It is STILL bounded: every statement processes only one [lo,hi) chunk via the
// ts index. It NEVER runs a single giant INSERT…SELECT over the full ~24M-row
// table (the approach that previously hung for ~2h).
//
// Because it shares the cursor and uses idempotent ON CONFLICT upserts, it is
// safe to run while the proxy is up, but for a clean fast run prefer pausing the
// `rollup-backfill` collector (or stopping the proxy) so the two don't duplicate
// work on the same cursor.
//
// Usage:
//   node proxy/scripts/backfillRollup.mjs               # resume + run to completion
//   node proxy/scripts/backfillRollup.mjs --reset       # restart the walk from "now"
//   CHUNK_MINUTES=120 node proxy/scripts/backfillRollup.mjs
//   RETENTION_HOURS=24 node proxy/scripts/backfillRollup.mjs
//
// Connects via the standard POSTGRES_* env vars (see db/pool.mjs).

import { createPool, connectWithRetry, bootstrapSchema } from '../db/pool.mjs';
import { runBackfillPass, runForwardPass, BACKFILL_SOURCES } from '../db/rollupBackfill.mjs';
import { ROLLUP_RETENTION_HOURS } from '../db/rollupConfig.mjs';

const args = new Set(process.argv.slice(2));
const RESET = args.has('--reset');
const CHUNK_MINUTES = Number(process.env.CHUNK_MINUTES ?? 60);
const RETENTION_HOURS = Number(process.env.RETENTION_HOURS ?? ROLLUP_RETENTION_HOURS);
const PROGRESS_EVERY = 25; // log a heartbeat every N passes

// Hard ceiling on passes so a misconfiguration can never spin forever. The 24h
// horizon at the default 60-min chunk is ~24 passes/source; 100k is ample slack.
const MAX_PASSES = 100_000;

function fmt(n) {
  return n.toLocaleString('en-US');
}

async function main() {
  if (!Number.isFinite(CHUNK_MINUTES) || CHUNK_MINUTES <= 0) {
    throw new Error(`CHUNK_MINUTES must be a positive number, got ${process.env.CHUNK_MINUTES}`);
  }
  if (!Number.isFinite(RETENTION_HOURS) || RETENTION_HOURS <= 0) {
    throw new Error(`RETENTION_HOURS must be a positive number, got ${process.env.RETENTION_HOURS}`);
  }

  const pool = createPool();
  pool.on('error', (err) => console.error('[backfill] idle client error:', err.message));

  const startedAt = Date.now();
  let totalInserted = 0;
  let passes = 0;

  try {
    await connectWithRetry(pool);
    await bootstrapSchema(pool);
    console.log(
      `[backfill] start — chunk=${CHUNK_MINUTES}min retention=${RETENTION_HOURS}h` +
      ` sources=[${BACKFILL_SOURCES.map((s) => s.source).join(', ')}]${RESET ? ' (RESET)' : ''}`,
    );

    if (RESET) {
      const res = await pool.query('DELETE FROM rollup_backfill_state');
      console.log(`[backfill] reset cursor state (${res.rowCount} row(s) cleared) — walking from now()`);
    }

    // Forward populate once up front so the newest complete buckets are present
    // before the backward walk fills history (the two share rollup_backfill_state
    // but cover disjoint ranges, so this never double-scans).
    const fwd = await runForwardPass(pool, { chunkMinutes: CHUNK_MINUTES, retentionHours: RETENTION_HOURS });
    totalInserted += fwd.inserted;
    console.log(`[backfill] forward populate — +${fmt(fwd.inserted)} rows`);

    for (;;) {
      if (passes >= MAX_PASSES) {
        throw new Error(`exceeded MAX_PASSES (${MAX_PASSES}) without converging — aborting`);
      }
      const { inserted, allDone, perSource } = await runBackfillPass(pool, {
        chunkMinutes: CHUNK_MINUTES,
        retentionHours: RETENTION_HOURS,
      });
      totalInserted += inserted;
      passes += 1;

      if (passes % PROGRESS_EVERY === 0 || allDone) {
        const oldest = perSource
          .map((r) => `${r.source}:${r.done ? 'done' : new Date(r.loMs).toISOString()}`)
          .join(' ');
        console.log(
          `[backfill] pass ${fmt(passes)} — +${fmt(inserted)} rows` +
          ` (total ${fmt(totalInserted)}) — ${oldest}`,
        );
      }
      if (allDone) break;
    }

    const secs = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(
      `[backfill] DONE — ${fmt(totalInserted)} rollup rows upserted across` +
      ` ${fmt(passes)} passes in ${secs}s`,
    );
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[backfill] failed:', err?.stack ?? err?.message ?? err);
  process.exitCode = 1;
});
