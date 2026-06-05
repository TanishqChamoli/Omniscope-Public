import { describe, it, expect } from 'vitest';
import { ZodError } from 'zod';
import {
  classifyBoundaryType,
  extractSegments,
  parseTectonicResponse,
  BOUNDARY_COLORS,
  BOUNDARY_LABELS,
  type BoundaryType,
} from './types';

// ─── classifyBoundaryType ─────────────────────────────────────────────────────

describe('classifyBoundaryType', () => {
  it('maps the real PB2002 "subduction" Type to subduction', () => {
    expect(classifyBoundaryType('subduction')).toBe('subduction');
  });

  it('maps empty / null / undefined Type to "other" (the unclassified network)', () => {
    expect(classifyBoundaryType('')).toBe('other');
    expect(classifyBoundaryType(null)).toBe('other');
    expect(classifyBoundaryType(undefined)).toBe('other');
    expect(classifyBoundaryType('   ')).toBe('other');
  });

  it('is case-insensitive and tolerant of synonyms', () => {
    expect(classifyBoundaryType('SUBDUCTION')).toBe('subduction');
    expect(classifyBoundaryType('Convergent margin')).toBe('subduction');
    expect(classifyBoundaryType('oceanic trench')).toBe('subduction');
    expect(classifyBoundaryType('Transform fault')).toBe('transform');
    expect(classifyBoundaryType('mid-ocean ridge')).toBe('ridge');
    expect(classifyBoundaryType('Divergent rift')).toBe('divergent');
  });

  it('falls back to "other" for unrecognized values', () => {
    expect(classifyBoundaryType('banana')).toBe('other');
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

  it('drops invalid vertices and segments with < 2 points', () => {
    const segs = extractSegments({
      type: 'LineString',
      coordinates: [[0, 0], ['x', 'y'], [Number.NaN, 5]],
    } as never);
    expect(segs).toHaveLength(0);
  });

  it('returns [] for null geometry or unknown geometry type', () => {
    expect(extractSegments(null)).toEqual([]);
    expect(extractSegments({ type: 'Point', coordinates: [0, 0] })).toEqual([]);
  });
});

// ─── parseTectonicResponse (normalizer) ───────────────────────────────────────

describe('parseTectonicResponse', () => {
  it('normalizes a real-shaped PB2002 FeatureCollection', () => {
    const json = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { Name: 'AF-AN', PlateA: 'AF', PlateB: 'AN', Type: '', Source: 'Bird 2003' },
          geometry: {
            type: 'LineString',
            coordinates: [
              [10, -50],
              [11, -51],
            ],
          },
        },
        {
          type: 'Feature',
          properties: { Name: 'NA-PA', PlateA: 'NA', PlateB: 'PA', Type: 'subduction', Source: 'Bird 2003' },
          geometry: {
            type: 'LineString',
            coordinates: [
              [-120, 40],
              [-121, 41],
            ],
          },
        },
      ],
    };
    const out = parseTectonicResponse(json);
    expect(out).toHaveLength(2);
    expect(out[0]!.type).toBe('other');
    expect(out[0]!.name).toBe('AF-AN');
    expect(out[0]!.plateA).toBe('AF');
    expect(out[1]!.type).toBe('subduction');
    expect(out[1]!.coordinates).toHaveLength(2);
  });

  it('synthesizes a name from plate codes when Name is missing', () => {
    const out = parseTectonicResponse({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { PlateA: 'EU', PlateB: 'IN', Type: '' },
          geometry: { type: 'LineString', coordinates: [[0, 0], [1, 0]] },
        },
      ],
    });
    expect(out[0]!.name).toBe('EU-IN');
  });

  it('drops features with fewer than two valid vertices', () => {
    const out = parseTectonicResponse({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { Name: 'X', Type: '' },
          geometry: { type: 'LineString', coordinates: [[0, 0]] },
        },
      ],
    });
    expect(out).toHaveLength(0);
  });

  it('assigns stable, unique ids', () => {
    const out = parseTectonicResponse({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { Name: 'AF-AN', Type: '' },
          geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] },
        },
        {
          type: 'Feature',
          properties: { Name: 'AF-AN', Type: '' },
          geometry: { type: 'LineString', coordinates: [[2, 2], [3, 3]] },
        },
      ],
    });
    expect(out[0]!.id).not.toBe(out[1]!.id);
  });

  it('throws ZodError on a structurally invalid envelope', () => {
    expect(() => parseTectonicResponse({ foo: 'bar' })).toThrow(ZodError);
  });
});

// ─── color / label maps ───────────────────────────────────────────────────────

describe('boundary color & label maps', () => {
  const types: BoundaryType[] = ['subduction', 'ridge', 'transform', 'divergent', 'other'];

  it('defines a hex color and label for every boundary type', () => {
    for (const t of types) {
      expect(BOUNDARY_COLORS[t]).toMatch(/^#[0-9a-f]{6}$/i);
      expect(BOUNDARY_LABELS[t]).toBeTruthy();
    }
  });
});
