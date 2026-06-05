// @vitest-environment node
//
// Tests for the rollup-backfill DORMANCY fix (proxy/db/rollupBackfill.mjs +
// proxy/db/registry.mjs). The historical backward backfill used to keep polling
// every 5 s forever doing no-op (zero-insert) ticks once it had filled history to
// the 24h horizon. The fix splits rollup maintenance into two collectors — a
// CONTINUOUS forward writer and a FINITE backward backfill that RETIRES itself —
// so the backfill goes dormant (deregisters) when done while forward populate
// keeps running untouched.
//
// Everything here exercises REAL code paths with REAL data — NO mocks, NO stubs,
// NO database:
//   • allSourcesComplete  — pure done-detection over rollup_backfill_state rows.
//   • deregisterCollector — the real registry dormancy mechanism (in-memory map).
//   • create*Collector    — real registration wiring proving the split lifecycle:
//     the backfill can retire WITHOUT disturbing the continuous forward writer.
//
// The pool is genuinely unused by collector REGISTRATION (poll() is never invoked
// here), so a null placeholder is passed — it is never dereferenced. The DB-glue
// (isBackfillComplete's SELECT, and poll() driving runBackfillPass) is the thin
// async layer covered by the live-integration suite + node --check, matching this
// repo's convention of unit-testing pure logic and the in-memory registry.

import { describe, expect, it, afterEach } from 'vitest';

import {
  allSourcesComplete,
  createRollupForwardCollector,
  createRollupBackfillCollector,
  ROLLUP_FORWARD_NAME,
  ROLLUP_BACKFILL_NAME,
  BACKFILL_SOURCES,
} from '../rollupBackfill.mjs';
import {
  registerCollector,
  deregisterCollector,
  getCollectorState,
  listCollectorStates,
} from '../registry.mjs';

// Build rollup_backfill_state-shaped rows for every real backfill source. pg
// returns a real JS boolean for the BOOLEAN `done` column, so fixtures use real
// booleans too.
function rowsWithDone(doneBySource) {
  return BACKFILL_SOURCES.map((s) => ({ source: s.source, done: doneBySource[s.source] === true }));
}

const ALL_DONE_ROWS = BACKFILL_SOURCES.map((s) => ({ source: s.source, done: true }));

// ---------------------------------------------------------------------------
// allSourcesComplete — pure backfill completion detection
// ---------------------------------------------------------------------------

describe('allSourcesComplete — backfill completion detection (pure)', () => {
  it('there is more than one backfill source (split-collector precondition)', () => {
    // Sanity: the detection only matters because multiple sources must ALL finish.
    expect(BACKFILL_SOURCES.length).toBeGreaterThanOrEqual(2);
  });

  it('returns false for an empty array (fresh DB — nothing filled yet)', () => {
    expect(allSourcesComplete([])).toBe(false);
  });

  it('returns false for null / undefined input', () => {
    expect(allSourcesComplete(null)).toBe(false);
    expect(allSourcesComplete(undefined)).toBe(false);
  });

  it('returns false when only SOME sources are done (one source missing a row)', () => {
    const onlyFirst = [{ source: BACKFILL_SOURCES[0].source, done: true }];
    expect(allSourcesComplete(onlyFirst)).toBe(false);
  });

  it('returns false when a source row exists but done = false', () => {
    const oneNotDone = { ...Object.fromEntries(BACKFILL_SOURCES.map((s) => [s.source, true])) };
    oneNotDone[BACKFILL_SOURCES[BACKFILL_SOURCES.length - 1].source] = false;
    expect(allSourcesComplete(rowsWithDone(oneNotDone))).toBe(false);
  });

  it('returns TRUE only when EVERY source is done', () => {
    expect(allSourcesComplete(ALL_DONE_ROWS)).toBe(true);
  });

  it('ignores unknown extra sources (all known done ⇒ true even with stragglers)', () => {
    const rows = [...ALL_DONE_ROWS, { source: '__not-a-real-source__', done: false }];
    expect(allSourcesComplete(rows)).toBe(true);
  });

  it('treats a missing `done` field as NOT done', () => {
    const rows = BACKFILL_SOURCES.map((s) => ({ source: s.source })); // no `done`
    expect(allSourcesComplete(rows)).toBe(false);
  });

  it('requires a STRICT boolean true (non-boolean truthy values are not "done")', () => {
    // Guards against a row where `done` is e.g. 1 or "t" — only real `true` counts.
    const rows = BACKFILL_SOURCES.map((s) => ({ source: s.source, done: 1 }));
    expect(allSourcesComplete(rows)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// deregisterCollector — the dormancy mechanism (real registry, in-memory)
// ---------------------------------------------------------------------------

const THROWAWAY = '__dormancy-test-collector__';

describe('deregisterCollector — dormancy mechanism (real registry)', () => {
  afterEach(() => {
    deregisterCollector(THROWAWAY);
  });

  it('removes a registered collector from the registry and reports success', () => {
    registerCollector({ name: THROWAWAY, intervalMs: 5_000, poll: async () => ({ newSnapshots: 0 }) });
    expect(getCollectorState(THROWAWAY)).not.toBeNull();
    expect(listCollectorStates().some((s) => s.name === THROWAWAY)).toBe(true);

    expect(deregisterCollector(THROWAWAY)).toBe(true);

    expect(getCollectorState(THROWAWAY)).toBeNull();
    expect(listCollectorStates().some((s) => s.name === THROWAWAY)).toBe(false);
  });

  it('is idempotent — deregistering twice returns false the second time', () => {
    registerCollector({ name: THROWAWAY, intervalMs: 5_000, poll: async () => ({ newSnapshots: 0 }) });
    expect(deregisterCollector(THROWAWAY)).toBe(true);
    expect(deregisterCollector(THROWAWAY)).toBe(false);
  });

  it('returns false for an unknown collector (no throw)', () => {
    expect(deregisterCollector('__never-registered__')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Split-collector lifecycle wiring (real registry; poll never invoked)
// ---------------------------------------------------------------------------

describe('rollup collectors — split forward/backfill lifecycle wiring', () => {
  afterEach(() => {
    deregisterCollector(ROLLUP_FORWARD_NAME);
    deregisterCollector(ROLLUP_BACKFILL_NAME);
  });

  it('forward and backfill register under DISTINCT names (the split)', () => {
    expect(ROLLUP_FORWARD_NAME).toBe('rollup-forward');
    expect(ROLLUP_BACKFILL_NAME).toBe('rollup-backfill');
    expect(ROLLUP_FORWARD_NAME).not.toBe(ROLLUP_BACKFILL_NAME);
  });

  it('createRollupForwardCollector registers the CONTINUOUS writer (enabled, 5s, not yet running)', () => {
    const handle = createRollupForwardCollector(null);
    expect(typeof handle.stop).toBe('function');

    const state = getCollectorState(ROLLUP_FORWARD_NAME);
    expect(state).not.toBeNull();
    expect(state.name).toBe(ROLLUP_FORWARD_NAME);
    expect(state.enabled).toBe(true);
    expect(state.intervalMs).toBe(5_000);
    expect(state.running).toBe(false); // not started until startAllCollectors()
  });

  it('createRollupBackfillCollector registers the FINITE backfill (enabled, 5s, not yet running)', () => {
    const handle = createRollupBackfillCollector(null);
    expect(typeof handle.stop).toBe('function');

    const state = getCollectorState(ROLLUP_BACKFILL_NAME);
    expect(state).not.toBeNull();
    expect(state.name).toBe(ROLLUP_BACKFILL_NAME);
    expect(state.enabled).toBe(true);
    expect(state.intervalMs).toBe(5_000);
    expect(state.running).toBe(false);
  });

  it('retiring the backfill leaves the continuous forward writer untouched (core design goal)', () => {
    createRollupForwardCollector(null);
    createRollupBackfillCollector(null);
    expect(getCollectorState(ROLLUP_FORWARD_NAME)).not.toBeNull();
    expect(getCollectorState(ROLLUP_BACKFILL_NAME)).not.toBeNull();

    // Simulate the backfill reaching the horizon and going dormant.
    expect(deregisterCollector(ROLLUP_BACKFILL_NAME)).toBe(true);

    // Backfill is gone from the dashboard; forward populate is still registered.
    expect(getCollectorState(ROLLUP_BACKFILL_NAME)).toBeNull();
    expect(getCollectorState(ROLLUP_FORWARD_NAME)).not.toBeNull();
    expect(listCollectorStates().some((s) => s.name === ROLLUP_FORWARD_NAME)).toBe(true);
    expect(listCollectorStates().some((s) => s.name === ROLLUP_BACKFILL_NAME)).toBe(false);
  });
});
