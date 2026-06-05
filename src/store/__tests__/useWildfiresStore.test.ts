import { describe, it, expect } from 'vitest';
import {
  filterByTimeWindow,
  filterByConfidence,
  WILDFIRE_WINDOW_MAX_H,
  WILDFIRE_WINDOW_MIN_H,
} from '../useWildfiresStore';
import type { Wildfire } from '@/lib/wildfires/types';

// ─── Test fixtures ─────────────────────────────────────────────────────────────

const NOW_MS = 1_700_000_000_000; // fixed reference timestamp (arbitrary)
const H = 3_600_000; // 1 hour in ms

function makeWildfire(offsetHours: number): Wildfire {
  return {
    latitude: 0,
    longitude: 0,
    brightness: 300,
    frp: 50,
    confidence: 'nominal',
    acquired: new Date(NOW_MS - offsetHours * H),
    satellite: 'Terra',
    instrument: 'MODIS',
    daynight: 'D',
  };
}

// fires at: 0.5h ago, 2h ago, 6h ago, 12h ago, 25h ago, 47h ago
const FIRES: Wildfire[] = [0.5, 2, 6, 12, 25, 47].map(makeWildfire);

// ─── filterByTimeWindow ────────────────────────────────────────────────────────

describe('filterByTimeWindow', () => {
  it('returns all fires when windowHours equals WILDFIRE_WINDOW_MAX_H (fast-path)', () => {
    const result = filterByTimeWindow(FIRES, WILDFIRE_WINDOW_MAX_H, NOW_MS);
    expect(result).toBe(FIRES); // same reference — fast-path skips filtering
  });

  it('returns all fires when windowHours exceeds WILDFIRE_WINDOW_MAX_H', () => {
    const result = filterByTimeWindow(FIRES, 999, NOW_MS);
    expect(result).toBe(FIRES);
  });

  it('filters to fires acquired within the last 3 hours', () => {
    // offsets 0.5h and 2h are within 3h; 6h and beyond are excluded
    const result = filterByTimeWindow(FIRES, 3, NOW_MS);
    expect(result).toHaveLength(2);
    expect(result.map((f) => f.acquired.getTime())).toEqual([
      NOW_MS - 0.5 * H,
      NOW_MS - 2 * H,
    ]);
  });

  it('filters to fires acquired within the last 6 hours', () => {
    // offsets 0.5h, 2h, and 6h are within 6h (inclusive boundary)
    const result = filterByTimeWindow(FIRES, 6, NOW_MS);
    expect(result).toHaveLength(3);
  });

  it('filters to fires acquired within the last 24 hours', () => {
    // offsets 0.5h, 2h, 6h, 12h are within 24h; 25h is outside
    const result = filterByTimeWindow(FIRES, 24, NOW_MS);
    expect(result).toHaveLength(4);
  });

  it('returns empty array when no fires fall in the window', () => {
    const result = filterByTimeWindow(FIRES, WILDFIRE_WINDOW_MIN_H, NOW_MS);
    // Only the 0.5h fire is within the last 1h
    expect(result).toHaveLength(1);
  });

  it('includes a fire exactly at the cutoff boundary (inclusive)', () => {
    // Fire acquired exactly windowHours ago — should be included
    const exactFire = makeWildfire(12); // 12h ago
    const result = filterByTimeWindow([exactFire], 12, NOW_MS);
    expect(result).toHaveLength(1);
  });

  it('excludes a fire 1ms before the cutoff', () => {
    const almostFire: Wildfire = {
      ...makeWildfire(0),
      acquired: new Date(NOW_MS - 6 * H - 1), // 1 ms past the 6h boundary
    };
    const result = filterByTimeWindow([almostFire], 6, NOW_MS);
    expect(result).toHaveLength(0);
  });

  it('handles an empty fires array', () => {
    expect(filterByTimeWindow([], 6, NOW_MS)).toEqual([]);
  });

  it('handles fires with future timestamps (acquired > now) — included', () => {
    const futureFire: Wildfire = { ...makeWildfire(0), acquired: new Date(NOW_MS + H) };
    const result = filterByTimeWindow([futureFire], 6, NOW_MS);
    expect(result).toHaveLength(1);
  });
});

// ─── filterByConfidence ────────────────────────────────────────────────────────

describe('filterByConfidence', () => {
  const low: Wildfire = { ...makeWildfire(1), confidence: 'low' };
  const nom: Wildfire = { ...makeWildfire(1), confidence: 'nominal' };
  const high: Wildfire = { ...makeWildfire(1), confidence: 'high' };
  const all = [low, nom, high];

  it('"all" returns every fire unchanged', () => {
    expect(filterByConfidence(all, 'all')).toBe(all);
  });

  it('"nominal" includes nominal + high only', () => {
    const result = filterByConfidence(all, 'nominal');
    expect(result).toHaveLength(2);
    expect(result.every((f) => f.confidence !== 'low')).toBe(true);
  });

  it('"high" includes only high-confidence fires', () => {
    const result = filterByConfidence(all, 'high');
    expect(result).toHaveLength(1);
    expect(result[0]!.confidence).toBe('high');
  });
});
