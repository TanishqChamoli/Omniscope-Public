/**
 * Unit tests for the ship trail color-stop helper.
 * These are pure functions with no Cesium dependency.
 */
import { describe, it, expect } from 'vitest';
import { shipTrailColorStop, N_SHIP_COLOR_STOPS } from './shipTrailColors';

describe('shipTrailColorStop', () => {
  it('t=0 returns the oldest (pale warm gold, transparent) color', () => {
    const [r, g, b, a] = shipTrailColorStop(0);
    expect(r).toBe(255);
    expect(g).toBe(240);
    expect(b).toBe(180);
    expect(a).toBeCloseTo(0.12);
  });

  it('t=1 returns the newest (vivid amber #f59e0b, opaque) color', () => {
    const [r, g, b, a] = shipTrailColorStop(1);
    expect(r).toBe(245);
    expect(g).toBe(158);
    expect(b).toBe(11);
    expect(a).toBeCloseTo(0.95);
  });

  it('t=0.5 returns interpolated midpoint values', () => {
    const [r, , , a] = shipTrailColorStop(0.5);
    expect(r).toBeGreaterThanOrEqual(245);  // lerp(255, 245, 0.5) = 250
    expect(r).toBeLessThanOrEqual(255);
    expect(a).toBeGreaterThan(0.12);
    expect(a).toBeLessThan(0.95);
  });

  it('clamps values below 0', () => {
    const [r, g, b, a] = shipTrailColorStop(-1);
    const [r0, g0, b0, a0] = shipTrailColorStop(0);
    expect(r).toBe(r0);
    expect(g).toBe(g0);
    expect(b).toBe(b0);
    expect(a).toBeCloseTo(a0);
  });

  it('clamps values above 1', () => {
    const [r, g, b, a] = shipTrailColorStop(2);
    const [r1, g1, b1, a1] = shipTrailColorStop(1);
    expect(r).toBe(r1);
    expect(g).toBe(g1);
    expect(b).toBe(b1);
    expect(a).toBeCloseTo(a1);
  });

  it('r/g/b values are integers in [0, 255]', () => {
    for (let i = 0; i <= 10; i++) {
      const [r, g, b] = shipTrailColorStop(i / 10);
      expect(Number.isInteger(r)).toBe(true);
      expect(Number.isInteger(g)).toBe(true);
      expect(Number.isInteger(b)).toBe(true);
      expect(r).toBeGreaterThanOrEqual(0);
      expect(r).toBeLessThanOrEqual(255);
      expect(g).toBeGreaterThanOrEqual(0);
      expect(g).toBeLessThanOrEqual(255);
      expect(b).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThanOrEqual(255);
    }
  });

  it('alpha is a float in [0, 1]', () => {
    for (let i = 0; i <= 10; i++) {
      const [, , , a] = shipTrailColorStop(i / 10);
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThanOrEqual(1);
    }
  });

  it('is monotonically increasing alpha (newer = more opaque)', () => {
    const steps = Array.from({ length: 11 }, (_, i) => i / 10);
    const alphas: number[] = steps.map((t) => shipTrailColorStop(t)[3] as number);
    for (let i = 1; i < alphas.length; i++) {
      expect(alphas[i]!).toBeGreaterThanOrEqual(alphas[i - 1]!);
    }
  });
});

describe('N_SHIP_COLOR_STOPS', () => {
  it('is 7 (matching flight trails)', () => {
    expect(N_SHIP_COLOR_STOPS).toBe(7);
  });
});
