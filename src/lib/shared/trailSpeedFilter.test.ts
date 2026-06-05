import { describe, it, expect } from 'vitest';
import { MS_PER_KNOT, velocityMsToKnots, passesMinSpeed } from './trailSpeedFilter';

describe('velocityMsToKnots', () => {
  it('converts m/s to knots using the 0.514444 factor', () => {
    // 100 m/s ≈ 194.384 kn
    expect(velocityMsToKnots(100)).toBeCloseTo(100 / MS_PER_KNOT, 6);
    expect(velocityMsToKnots(MS_PER_KNOT)).toBeCloseTo(1, 6);
  });

  it('treats null/undefined velocity as 0 kts (unknown ⇒ stationary)', () => {
    expect(velocityMsToKnots(null)).toBe(0);
    expect(velocityMsToKnots(undefined)).toBe(0);
  });

  it('returns 0 for a 0 m/s velocity', () => {
    expect(velocityMsToKnots(0)).toBe(0);
  });
});

describe('passesMinSpeed', () => {
  it('shows everything when the threshold is 0 (default "show all")', () => {
    expect(passesMinSpeed(0, 0)).toBe(true);
    expect(passesMinSpeed(null, 0)).toBe(true);
    expect(passesMinSpeed(250, 0)).toBe(true);
  });

  it('hides entities below the threshold', () => {
    expect(passesMinSpeed(4, 5)).toBe(false);
    expect(passesMinSpeed(0, 1)).toBe(false);
  });

  it('keeps entities at or above the threshold (inclusive boundary)', () => {
    expect(passesMinSpeed(5, 5)).toBe(true);
    expect(passesMinSpeed(6, 5)).toBe(true);
  });

  it('treats null/undefined speed as 0 ⇒ hidden when threshold > 0', () => {
    expect(passesMinSpeed(null, 5)).toBe(false);
    expect(passesMinSpeed(undefined, 5)).toBe(false);
  });

  it('matches the billboard layers: passesMinSpeed === !(speed < min)', () => {
    // Mirror of ShipLayer `(ship.sog ?? 0) < minSog` and
    // PlaybackLayer `(pos.sog ?? 0) < minSpeedKnots`.
    const cases: Array<[number | null, number]> = [
      [0, 0], [0, 5], [5, 5], [10, 5], [3, 5], [null, 0], [null, 7],
    ];
    for (const [speed, min] of cases) {
      expect(passesMinSpeed(speed, min)).toBe(!((speed ?? 0) < min));
    }
  });
});
