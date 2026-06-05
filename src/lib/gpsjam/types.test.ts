import { describe, it, expect } from 'vitest';
import {
  classifyInspectorSeverity,
  classifySeverity,
  hexCenter,
  h3ApproxRadiusKm,
  GPSJAM_H3_RESOLUTION,
  computeBadPct,
  parseGpsJamCsv,
  csvRowToHex,
} from './types';

describe('classifyInspectorSeverity', () => {
  it('classifies low (2-5%)', () => {
    expect(classifyInspectorSeverity(2)).toBe('low');
    expect(classifyInspectorSeverity(4.9)).toBe('low');
  });

  it('classifies moderate (5-15%)', () => {
    expect(classifyInspectorSeverity(5)).toBe('moderate');
    expect(classifyInspectorSeverity(14.9)).toBe('moderate');
  });

  it('classifies high (15-30%)', () => {
    expect(classifyInspectorSeverity(15)).toBe('high');
    expect(classifyInspectorSeverity(29.9)).toBe('high');
  });

  it('classifies severe (30%+)', () => {
    expect(classifyInspectorSeverity(30)).toBe('severe');
    expect(classifyInspectorSeverity(87.5)).toBe('severe');
  });

  it('stays consistent with the coarse layer classifier at shared boundaries', () => {
    // The layer's "high" splits into inspector high+severe; below that they agree.
    expect(classifySeverity(4)).toBe('low');
    expect(classifyInspectorSeverity(4)).toBe('low');
    expect(classifySeverity(10)).toBe('medium');
    expect(classifyInspectorSeverity(10)).toBe('moderate');
  });
});

describe('hexCenter', () => {
  it('returns [0, 0] for an empty boundary', () => {
    expect(hexCenter([])).toEqual([0, 0]);
  });

  it('averages lng/lat and returns [lat, lng]', () => {
    const boundary: [number, number][] = [
      [0, 0],
      [10, 0],
      [10, 20],
      [0, 20],
    ];
    const [lat, lon] = hexCenter(boundary);
    expect(lon).toBeCloseTo(5);
    expect(lat).toBeCloseTo(10);
  });

  it('handles negative coordinates', () => {
    const boundary: [number, number][] = [
      [-10, -10],
      [-20, -30],
    ];
    const [lat, lon] = hexCenter(boundary);
    expect(lon).toBeCloseTo(-15);
    expect(lat).toBeCloseTo(-20);
  });

  it('de-duplicates a closed GeoJSON ring (last vertex === first)', () => {
    const boundary: [number, number][] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ];
    const [lat, lon] = hexCenter(boundary);
    expect(lon).toBeCloseTo(5);
    expect(lat).toBeCloseTo(5);
  });

  it('computes a correct center across the antimeridian (±180°)', () => {
    const boundary: [number, number][] = [
      [179, 0],
      [-179, 0],
    ];
    const [lat, lon] = hexCenter(boundary);
    expect(lat).toBeCloseTo(0);
    // True center is at ±180, NOT 0 (which a naive mean would give)
    expect(Math.abs(lon)).toBeCloseTo(180);
  });
});

describe('h3ApproxRadiusKm', () => {
  it('returns ~60km for resolution 4 (the layer resolution)', () => {
    expect(h3ApproxRadiusKm(GPSJAM_H3_RESOLUTION)).toBe(60);
    expect(GPSJAM_H3_RESOLUTION).toBe(4);
  });

  it('falls back to 60 for unknown resolutions', () => {
    expect(h3ApproxRadiusKm(99)).toBe(60);
  });
});

describe('computeBadPct', () => {
  it('derives a percentage from good/bad aircraft counts', () => {
    expect(computeBadPct(8, 2)).toBe(20);
    expect(computeBadPct(0, 5)).toBe(100);
    expect(computeBadPct(10, 0)).toBe(0);
  });

  it('returns 0 when no aircraft were observed (no divide-by-zero)', () => {
    expect(computeBadPct(0, 0)).toBe(0);
  });
});

describe('parseGpsJamCsv', () => {
  const CSV = [
    'hex,count_good_aircraft,count_bad_aircraft',
    '84004b5ffffffff,8,2',
    '8401227ffffffff,4,0',
    '', // blank line tolerated
    '840124bffffffff,1,9',
  ].join('\n');

  it('parses valid rows and skips blank lines', () => {
    const rows = parseGpsJamCsv(CSV);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({
      hex: '84004b5ffffffff',
      count_good_aircraft: 8,
      count_bad_aircraft: 2,
    });
  });

  it('returns [] for empty or header-only input', () => {
    expect(parseGpsJamCsv('')).toEqual([]);
    expect(parseGpsJamCsv('hex,count_good_aircraft,count_bad_aircraft')).toEqual([]);
  });

  it('tolerates a reordered header and skips malformed rows', () => {
    const reordered = [
      'count_bad_aircraft,hex,count_good_aircraft',
      '3,84004b5ffffffff,7',
      'too,few', // wrong column count → skipped
    ].join('\n');
    const rows = parseGpsJamCsv(reordered);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.hex).toBe('84004b5ffffffff');
    expect(rows[0]?.count_bad_aircraft).toBe(3);
    expect(rows[0]?.count_good_aircraft).toBe(7);
  });
});

describe('csvRowToHex', () => {
  it('derives a boundary polygon and badPct from a valid row', () => {
    const hex = csvRowToHex({
      hex: '84004b5ffffffff',
      count_good_aircraft: 8,
      count_bad_aircraft: 2,
    });
    expect(hex).not.toBeNull();
    if (!hex) return;

    expect(hex.h3Index).toBe('84004b5ffffffff');
    expect(hex.badPct).toBeCloseTo(20);
    // h3-js cellToBoundary returns a closed [lng, lat] ring (6 verts + close).
    expect(hex.boundary.length).toBeGreaterThanOrEqual(6);

    const first = hex.boundary[0];
    expect(first).toBeDefined();
    if (!first) return;
    const [lng, lat] = first;
    expect(lng).toBeGreaterThanOrEqual(-180);
    expect(lng).toBeLessThanOrEqual(180);
    expect(lat).toBeGreaterThanOrEqual(-90);
    expect(lat).toBeLessThanOrEqual(90);
  });

  it('returns null for an invalid H3 index', () => {
    expect(
      csvRowToHex({ hex: 'not-a-hex', count_good_aircraft: 1, count_bad_aircraft: 1 }),
    ).toBeNull();
  });
});
