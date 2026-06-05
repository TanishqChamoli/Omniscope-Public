import { describe, it, expect } from 'vitest';
import { ZodError } from 'zod';
import {
  parseAuroraResponse,
  normalizeLongitude,
  auroraRgb,
  MIN_AURORA_PROBABILITY,
} from './types';

function envelope(coordinates: number[][]) {
  return {
    'Observation Time': '2026-06-02T02:57:00Z',
    'Forecast Time': '2026-06-02T04:03:00Z',
    'Data Format': '[Longitude, Latitude, Aurora]',
    coordinates,
  };
}

describe('normalizeLongitude', () => {
  it('passes through values already in [-180, 180]', () => {
    expect(normalizeLongitude(0)).toBe(0);
    expect(normalizeLongitude(-120)).toBe(-120);
    expect(normalizeLongitude(180)).toBe(180);
  });

  it('wraps NOAA 0–360 longitudes into [-180, 180]', () => {
    expect(normalizeLongitude(190)).toBe(-170);
    expect(normalizeLongitude(359)).toBe(-1);
    expect(normalizeLongitude(270)).toBe(-90);
  });
});

describe('parseAuroraResponse', () => {
  it('parses the verified NOAA envelope shape and preserves timestamps', () => {
    const res = parseAuroraResponse(envelope([[0, -90, 6], [10, 70, 80]]));
    expect(res.observationTime).toBe('2026-06-02T02:57:00Z');
    expect(res.forecastTime).toBe('2026-06-02T04:03:00Z');
    expect(res.points).toHaveLength(2);
  });

  it('filters out cells below MIN_AURORA_PROBABILITY', () => {
    const res = parseAuroraResponse(
      envelope([
        [0, 70, 0],
        [0, 71, MIN_AURORA_PROBABILITY - 1],
        [0, 72, MIN_AURORA_PROBABILITY],
        [0, 73, 90],
      ]),
    );
    // only the last two (>= threshold) survive
    expect(res.points).toHaveLength(2);
    expect(res.points.every((p) => p.probability >= MIN_AURORA_PROBABILITY)).toBe(true);
  });

  it('normalizes longitudes into [-180, 180]', () => {
    const res = parseAuroraResponse(envelope([[270, 65, 50]]));
    expect(res.points[0]!.lon).toBe(-90);
    expect(res.points[0]!.lat).toBe(65);
  });

  it('clamps probability to 0–100 and rounds to an integer', () => {
    const res = parseAuroraResponse(envelope([[0, 70, 130], [0, 71, 42.6]]));
    expect(res.points[0]!.probability).toBe(100);
    expect(res.points[1]!.probability).toBe(43);
  });

  it('drops non-finite coordinates and out-of-range latitudes', () => {
    const res = parseAuroraResponse(
      envelope([
        [Number.NaN, 70, 50],
        [0, 200, 50],
        [0, 70, 50],
      ]),
    );
    expect(res.points).toHaveLength(1);
    expect(res.points[0]!.lat).toBe(70);
  });

  it('returns an empty point list for an all-quiet grid', () => {
    const res = parseAuroraResponse(envelope([[0, 70, 0], [1, 71, 1]]));
    expect(res.points).toEqual([]);
  });

  it('throws ZodError on a structurally invalid envelope', () => {
    expect(() => parseAuroraResponse({ foo: 'bar' })).toThrow(ZodError);
    expect(() => parseAuroraResponse({ ...envelope([]), coordinates: 'nope' })).toThrow(ZodError);
  });
});

describe('auroraRgb', () => {
  it('returns components in [0, 1] across the probability range', () => {
    for (const p of [0, 5, 25, 50, 75, 100]) {
      const { red, green, blue } = auroraRgb(p);
      for (const c of [red, green, blue]) {
        expect(c).toBeGreaterThanOrEqual(0);
        expect(c).toBeLessThanOrEqual(1);
      }
    }
  });

  it('ramps from green (low) toward red (high)', () => {
    const low = auroraRgb(5);
    const high = auroraRgb(95);
    // green channel dominates at low probability
    expect(low.green).toBeGreaterThan(low.red);
    // red channel dominates at high probability
    expect(high.red).toBeGreaterThan(high.green);
  });

  it('clamps out-of-range input', () => {
    expect(() => auroraRgb(-50)).not.toThrow();
    expect(() => auroraRgb(150)).not.toThrow();
    const c = auroraRgb(150);
    expect(c.red).toBeLessThanOrEqual(1);
  });
});
