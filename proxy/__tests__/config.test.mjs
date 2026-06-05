// @vitest-environment node
/**
 * Unit tests for the central history-retention config (proxy/config.mjs) and the
 * cascade into every retention/window consumer.
 *
 * Three layers, all pure (no DB, no network):
 *   1. parseRetentionDays — the env parser in isolation.
 *   2. Live module defaults — HISTORY_RETENTION_DAYS defaults to 1 day when the
 *      env var is unset (the value the rest of the suite/app runs with).
 *   3. Env override + downstream cascade — re-import the module graph with a
 *      stubbed env to prove every derived horizon (rollup, events, tfr, liveuamap,
 *      window caps) reads the single knob.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HISTORY_RETENTION_DAYS,
  HISTORY_RETENTION_HOURS,
  HISTORY_RETENTION_MS,
  DEFAULT_HISTORY_RETENTION_DAYS,
  parseRetentionDays,
} from '../config.mjs';

// ===========================================================================
// 1. parseRetentionDays — pure env parsing
// ===========================================================================

describe('parseRetentionDays', () => {
  it('returns the fallback for unset / empty / non-numeric values', () => {
    expect(parseRetentionDays(undefined, 1)).toBe(1);
    expect(parseRetentionDays('', 1)).toBe(1);
    expect(parseRetentionDays('abc', 1)).toBe(1);
    expect(parseRetentionDays(null, 3)).toBe(3);
  });

  it('returns the fallback for zero / negative values (must be > 0)', () => {
    expect(parseRetentionDays('0', 1)).toBe(1);
    expect(parseRetentionDays('-3', 1)).toBe(1);
    expect(parseRetentionDays('-0.1', 1)).toBe(1);
  });

  it('accepts positive integers and fractional days', () => {
    expect(parseRetentionDays('1', 9)).toBe(1);
    expect(parseRetentionDays('7', 1)).toBe(7);
    expect(parseRetentionDays('30', 1)).toBe(30);
    expect(parseRetentionDays('0.5', 1)).toBe(0.5);
  });
});

// ===========================================================================
// 2. Live module defaults — default is 1 day
// ===========================================================================

describe('history retention config — defaults', () => {
  it('DEFAULT_HISTORY_RETENTION_DAYS is 1', () => {
    expect(DEFAULT_HISTORY_RETENTION_DAYS).toBe(1);
  });

  it('defaults to 1 day (24h / 86_400_000 ms) when HISTORY_RETENTION_DAYS is unset', () => {
    // The suite runs without the env var set, so the live exports ARE the default.
    if (!process.env.HISTORY_RETENTION_DAYS) {
      expect(HISTORY_RETENTION_DAYS).toBe(1);
      expect(HISTORY_RETENTION_HOURS).toBe(24);
      expect(HISTORY_RETENTION_MS).toBe(24 * 60 * 60 * 1000);
    }
  });

  it('keeps hours/ms strictly derived from the days value', () => {
    expect(HISTORY_RETENTION_HOURS).toBe(HISTORY_RETENTION_DAYS * 24);
    expect(HISTORY_RETENTION_MS).toBe(HISTORY_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  });
});

// ===========================================================================
// 3. Env override + downstream cascade (re-import with a stubbed env)
// ===========================================================================

describe('history retention config — env override + cascade', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('reads HISTORY_RETENTION_DAYS from the environment', async () => {
    vi.stubEnv('HISTORY_RETENTION_DAYS', '7');
    vi.resetModules();
    const cfg = await import('../config.mjs');
    expect(cfg.HISTORY_RETENTION_DAYS).toBe(7);
    expect(cfg.HISTORY_RETENTION_HOURS).toBe(168);
    expect(cfg.HISTORY_RETENTION_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it('falls back to the 1-day default for an invalid override', async () => {
    vi.stubEnv('HISTORY_RETENTION_DAYS', 'not-a-number');
    vi.resetModules();
    const cfg = await import('../config.mjs');
    expect(cfg.HISTORY_RETENTION_DAYS).toBe(1);
  });

  it('cascades into every prune + window-cap consumer (default 1 day)', async () => {
    vi.resetModules();
    const cfg = await import('../config.mjs');
    const rollup = await import('../db/rollupConfig.mjs');
    const queries = await import('../db/queries.mjs');
    const liveuamap = await import('../db/liveuamapCollector.mjs');

    // Rollup horizon (backs flight_snapshots_1m / ship_snapshots_1m prunes + the
    // /api/{flights,ships}/window cap) = days × 24.
    expect(rollup.ROLLUP_RETENTION_HOURS).toBe(cfg.HISTORY_RETENTION_HOURS);

    // Unified events store + its playback /window cap.
    expect(queries.EVENTS_RETENTION_DAYS).toBe(cfg.HISTORY_RETENTION_DAYS);
    expect(queries.EVENTS_WINDOW_MAX_DURATION_MS).toBe(cfg.HISTORY_RETENTION_MS);

    // TFR replay store.
    expect(queries.TFR_RETENTION_DAYS).toBe(cfg.HISTORY_RETENTION_DAYS);

    // The flights/ships window read-routing horizon (raw-vs-rollup) = rollup horizon.
    expect(queries.ROLLUP_RETENTION_MS).toBe(cfg.HISTORY_RETENTION_MS);

    // Source-scoped Liveuamap rolling prune.
    expect(liveuamap.LIVEUAMAP_RETENTION_DAYS).toBe(cfg.HISTORY_RETENTION_DAYS);
  });

  it('cascades a raised horizon (7 days) through every consumer', async () => {
    vi.stubEnv('HISTORY_RETENTION_DAYS', '7');
    vi.resetModules();
    const cfg = await import('../config.mjs');
    const rollup = await import('../db/rollupConfig.mjs');
    const queries = await import('../db/queries.mjs');
    const liveuamap = await import('../db/liveuamapCollector.mjs');

    expect(cfg.HISTORY_RETENTION_DAYS).toBe(7);
    expect(rollup.ROLLUP_RETENTION_HOURS).toBe(168);
    expect(queries.EVENTS_RETENTION_DAYS).toBe(7);
    expect(queries.TFR_RETENTION_DAYS).toBe(7);
    expect(queries.EVENTS_WINDOW_MAX_DURATION_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(queries.ROLLUP_RETENTION_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(liveuamap.LIVEUAMAP_RETENTION_DAYS).toBe(7);
  });
});
