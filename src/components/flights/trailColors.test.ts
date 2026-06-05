// @vitest-environment node
/**
 * Unit tests for the flight-trail gradient color-stop helper.
 * No Cesium or DOM dependency — trailColors.ts is pure math.
 */
import { describe, expect, it } from 'vitest';
import { trailColorStop, N_COLOR_STOPS } from './trailColors';

describe('trailColorStop — oldest end (t=0)', () => {
  it('is pale / near-white (high r channel)', () => {
    const [r] = trailColorStop(0);
    expect(r).toBeGreaterThan(150); // light, washed-out
  });

  it('is near-transparent (low alpha)', () => {
    const [, , , a] = trailColorStop(0);
    expect(a).toBeLessThan(0.2);
  });
});

describe('trailColorStop — newest end (t=1)', () => {
  it('matches accent cyan #22d3ee (rgb 34 211 238)', () => {
    const [r, g, b] = trailColorStop(1);
    expect(r).toBe(34);
    expect(g).toBe(211);
    expect(b).toBe(238);
  });

  it('is near-fully opaque (high alpha)', () => {
    const [, , , a] = trailColorStop(1);
    expect(a).toBeGreaterThanOrEqual(0.9);
  });
});

describe('trailColorStop — monotone gradient', () => {
  it('r decreases monotonically from oldest to newest (light→deep)', () => {
    const stops = [0, 0.25, 0.5, 0.75, 1].map(trailColorStop);
    for (let i = 1; i < stops.length; i++) {
      expect(stops[i]![0]).toBeLessThanOrEqual(stops[i - 1]![0]!);
    }
  });

  it('alpha increases monotonically from oldest to newest (transparent→opaque)', () => {
    const stops = [0, 0.25, 0.5, 0.75, 1].map(trailColorStop);
    for (let i = 1; i < stops.length; i++) {
      expect(stops[i]![3]).toBeGreaterThanOrEqual(stops[i - 1]![3]!);
    }
  });

  it('returns integers for r/g/b channels', () => {
    for (const t of [0, 0.33, 0.66, 1]) {
      const [r, g, b] = trailColorStop(t);
      expect(Number.isInteger(r)).toBe(true);
      expect(Number.isInteger(g)).toBe(true);
      expect(Number.isInteger(b)).toBe(true);
    }
  });

  it('channels stay in valid [0,255] / [0,1] ranges', () => {
    for (const t of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
      const [r, g, b, a] = trailColorStop(t);
      expect(r).toBeGreaterThanOrEqual(0);
      expect(r).toBeLessThanOrEqual(255);
      expect(g).toBeGreaterThanOrEqual(0);
      expect(g).toBeLessThanOrEqual(255);
      expect(b).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThanOrEqual(255);
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThanOrEqual(1);
    }
  });
});

describe('trailColorStop — clamping', () => {
  it('clamps t < 0 to t=0', () => {
    expect(trailColorStop(-1)).toEqual(trailColorStop(0));
  });

  it('clamps t > 1 to t=1', () => {
    expect(trailColorStop(2)).toEqual(trailColorStop(1));
  });
});

describe('N_COLOR_STOPS', () => {
  it('is a small positive integer suitable for a material cache', () => {
    expect(Number.isInteger(N_COLOR_STOPS)).toBe(true);
    expect(N_COLOR_STOPS).toBeGreaterThanOrEqual(3);
    expect(N_COLOR_STOPS).toBeLessThanOrEqual(16);
  });

  it('stop indices cover the full 0→1 range', () => {
    // The last stop (index N-1) should resolve to t=1 (newest = deep opaque).
    const [, , , a_last] = trailColorStop((N_COLOR_STOPS - 1) / (N_COLOR_STOPS - 1));
    expect(a_last).toBeGreaterThanOrEqual(0.9);
    // The first stop (index 0) resolves to t=0 (oldest = pale).
    const [r_first] = trailColorStop(0 / (N_COLOR_STOPS - 1));
    expect(r_first).toBeGreaterThan(150);
  });
});
