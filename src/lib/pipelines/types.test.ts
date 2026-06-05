import { describe, it, expect } from 'vitest';
import { ZodError } from 'zod';
import {
  classifySubstance,
  classifyStatus,
  extractSegments,
  parsePipelinesResponse,
  SUBSTANCE_COLORS,
  SUBSTANCE_LABELS,
  STATUS_LABELS,
  type PipelineSubstance,
  type PipelineStatus,
} from './types';

// ─── classifySubstance ────────────────────────────────────────────────────────

describe('classifySubstance', () => {
  it('maps oil-family keywords to "oil"', () => {
    expect(classifySubstance('oil')).toBe('oil');
    expect(classifySubstance('Crude oil')).toBe('oil');
    expect(classifySubstance('petroleum products')).toBe('oil');
    expect(classifySubstance('NGL')).toBe('oil');
    expect(classifySubstance('condensate')).toBe('oil');
    expect(classifySubstance('refined products')).toBe('oil');
  });

  it('maps gas keywords to "gas"', () => {
    expect(classifySubstance('gas')).toBe('gas');
    expect(classifySubstance('Natural Gas')).toBe('gas');
    expect(classifySubstance('LNG')).toBe('gas');
  });

  it('is case-insensitive', () => {
    expect(classifySubstance('CRUDE')).toBe('oil');
    expect(classifySubstance('NATURAL GAS')).toBe('gas');
  });

  it('falls back to "gas" for empty / null / undefined / unrecognized', () => {
    expect(classifySubstance('')).toBe('gas');
    expect(classifySubstance('   ')).toBe('gas');
    expect(classifySubstance(null)).toBe('gas');
    expect(classifySubstance(undefined)).toBe('gas');
    expect(classifySubstance('banana')).toBe('gas');
  });
});

// ─── classifyStatus ───────────────────────────────────────────────────────────

describe('classifyStatus', () => {
  it('maps the real dataset status strings', () => {
    expect(classifyStatus('operating')).toBe('operating');
    expect(classifyStatus('construction')).toBe('construction');
    expect(classifyStatus('proposed')).toBe('proposed');
    expect(classifyStatus('idle')).toBe('idle');
  });

  it('is tolerant of synonyms and casing', () => {
    expect(classifyStatus('Operational')).toBe('operating');
    expect(classifyStatus('in service')).toBe('operating');
    expect(classifyStatus('Under Construction')).toBe('construction');
    expect(classifyStatus('Planned')).toBe('proposed');
    expect(classifyStatus('announced')).toBe('proposed');
    expect(classifyStatus('Mothballed')).toBe('idle');
    expect(classifyStatus('cancelled')).toBe('idle');
    expect(classifyStatus('retired')).toBe('idle');
  });

  it('maps empty / null / unrecognized to "unknown"', () => {
    expect(classifyStatus('')).toBe('unknown');
    expect(classifyStatus(null)).toBe('unknown');
    expect(classifyStatus(undefined)).toBe('unknown');
    expect(classifyStatus('banana')).toBe('unknown');
  });
});

// ─── extractSegments ──────────────────────────────────────────────────────────

describe('extractSegments', () => {
  it('extracts a single LineString segment', () => {
    const segs = extractSegments({
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 1],
        [2, 2],
      ],
    });
    expect(segs).toHaveLength(1);
    expect(segs[0]).toHaveLength(3);
    expect(segs[0]![0]).toEqual([0, 0]);
  });

  it('splits a MultiLineString into multiple segments', () => {
    const segs = extractSegments({
      type: 'MultiLineString',
      coordinates: [
        [
          [0, 0],
          [1, 1],
        ],
        [
          [10, 10],
          [11, 11],
          [12, 12],
        ],
      ],
    });
    expect(segs).toHaveLength(2);
    expect(segs[1]).toHaveLength(3);
  });

  it('drops invalid and out-of-range vertices, omitting segments with < 2 points', () => {
    const segs = extractSegments({
      type: 'LineString',
      coordinates: [[0, 0], ['x', 'y'], [Number.NaN, 5], [999, 999]],
    } as never);
    expect(segs).toHaveLength(0);
  });

  it('returns [] for null geometry or a non-line geometry type', () => {
    expect(extractSegments(null)).toEqual([]);
    expect(extractSegments({ type: 'Point', coordinates: [0, 0] })).toEqual([]);
  });
});

// ─── parsePipelinesResponse (normalizer) ──────────────────────────────────────

describe('parsePipelinesResponse', () => {
  it('normalizes a real-shaped FeatureCollection (oil + gas, LineString + MultiLineString)', () => {
    const json = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: {
            name: 'Trans-Alaska Pipeline (TAPS)',
            operator: 'Alyeska Pipeline Service Co.',
            substance: 'oil',
            status: 'operating',
            length_km: 1288,
          },
          geometry: {
            type: 'LineString',
            coordinates: [
              [-148.46, 70.25],
              [-147.72, 64.84],
              [-146.35, 61.13],
            ],
          },
        },
        {
          type: 'Feature',
          properties: {
            name: 'Druzhba Pipeline',
            operator: 'Transneft',
            substance: 'oil',
            status: 'operating',
            length_km: 4000,
          },
          geometry: {
            type: 'MultiLineString',
            coordinates: [
              [
                [50.15, 53.2],
                [34.4, 53.25],
                [14.3, 53.06],
              ],
              [
                [29.24, 52.05],
                [18.93, 47.31],
              ],
            ],
          },
        },
        {
          type: 'Feature',
          properties: {
            name: 'Nord Stream',
            operator: 'Nord Stream AG',
            substance: 'gas',
            status: 'idle',
            length_km: 1224,
          },
          geometry: {
            type: 'LineString',
            coordinates: [
              [28.03, 60.7],
              [13.11, 54.14],
            ],
          },
        },
      ],
    };

    const out = parsePipelinesResponse(json);
    expect(out).toHaveLength(3);

    const taps = out[0]!;
    expect(taps.name).toBe('Trans-Alaska Pipeline (TAPS)');
    expect(taps.operator).toBe('Alyeska Pipeline Service Co.');
    expect(taps.substance).toBe('oil');
    expect(taps.status).toBe('operating');
    expect(taps.lengthKm).toBe(1288);
    expect(taps.coordinates).toHaveLength(1);
    expect(taps.totalPoints).toBe(3);

    const druzhba = out[1]!;
    expect(druzhba.coordinates).toHaveLength(2);
    expect(druzhba.totalPoints).toBe(5);

    const nord = out[2]!;
    expect(nord.substance).toBe('gas');
    expect(nord.status).toBe('idle');
  });

  it('reads alternative property keys (owner / commodity / length)', () => {
    const out = parsePipelinesResponse({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { name: 'Alt Keys', owner: 'AcmeCo', commodity: 'Crude', length: 500 },
          geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] },
        },
      ],
    });
    expect(out[0]!.operator).toBe('AcmeCo');
    expect(out[0]!.substance).toBe('oil');
    expect(out[0]!.lengthKm).toBe(500);
  });

  it('synthesizes a name and nulls operator/length when absent', () => {
    const out = parsePipelinesResponse({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { substance: 'gas' },
          geometry: { type: 'LineString', coordinates: [[0, 0], [1, 0]] },
        },
      ],
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.name).toBe('Pipeline 1');
    expect(out[0]!.operator).toBeNull();
    expect(out[0]!.lengthKm).toBeNull();
    expect(out[0]!.substance).toBe('gas');
  });

  it('drops features whose geometry has no valid segment', () => {
    const out = parsePipelinesResponse({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { name: 'Too short', substance: 'oil' },
          geometry: { type: 'LineString', coordinates: [[0, 0]] },
        },
        {
          type: 'Feature',
          properties: { name: 'Null geom', substance: 'gas' },
          geometry: null,
        },
      ],
    });
    expect(out).toHaveLength(0);
  });

  it('assigns stable, unique ids even for duplicate names', () => {
    const out = parsePipelinesResponse({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { name: 'Twin', substance: 'gas' },
          geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] },
        },
        {
          type: 'Feature',
          properties: { name: 'Twin', substance: 'gas' },
          geometry: { type: 'LineString', coordinates: [[2, 2], [3, 3]] },
        },
      ],
    });
    expect(out[0]!.id).not.toBe(out[1]!.id);
    expect(out[0]!.id).toMatch(/^twin-\d+$/);
  });

  it('throws ZodError on a structurally invalid envelope', () => {
    expect(() => parsePipelinesResponse({ foo: 'bar' })).toThrow(ZodError);
  });
});

// ─── color / label maps ───────────────────────────────────────────────────────

describe('substance color & label maps', () => {
  const substances: PipelineSubstance[] = ['oil', 'gas'];
  const statuses: PipelineStatus[] = ['operating', 'construction', 'proposed', 'idle', 'unknown'];

  it('defines a hex color and label for every substance', () => {
    for (const s of substances) {
      expect(SUBSTANCE_COLORS[s]).toMatch(/^#[0-9a-f]{6}$/i);
      expect(SUBSTANCE_LABELS[s]).toBeTruthy();
    }
  });

  it('defines a label for every status', () => {
    for (const st of statuses) {
      expect(STATUS_LABELS[st]).toBeTruthy();
    }
  });
});
