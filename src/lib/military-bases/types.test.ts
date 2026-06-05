import { describe, it, expect } from 'vitest';
import { ZodError } from 'zod';
import {
  normalizeMilitaryBasesResponse,
  militaryKindRank,
  militaryKindLabel,
  MILITARY_KIND_LABELS,
} from './types';

// ─── normalizeMilitaryBasesResponse (normalizer) ──────────────────────────────

describe('normalizeMilitaryBasesResponse', () => {
  it('normalizes a real-shaped /api/military-bases envelope', () => {
    const json = {
      bases: [
        { id: 'way/12345', name: 'Fort Bragg', kind: 'base', lat: 35.14, lon: -79.0 },
        { id: 'node/99', name: 'RAF Lakenheath', kind: 'airfield', lat: 52.4, lon: 0.56 },
        { id: 'relation/77', name: 'Naval Base San Diego', kind: 'naval_base', lat: 32.68, lon: -117.12 },
      ],
      fetchedAt: 1700000000000,
    };
    const out = normalizeMilitaryBasesResponse(json);
    expect(out).toHaveLength(3);
    expect(out[0]!.id).toBe('way/12345');
    expect(out[0]!.name).toBe('Fort Bragg');
    expect(out[0]!.kind).toBe('base');
    expect(out[0]!.lat).toBe(35.14);
    expect(out[0]!.lon).toBe(-79.0);
    expect(out[2]!.kind).toBe('naval_base');
  });

  it('keeps coordinate-valid bases whose name is null', () => {
    const out = normalizeMilitaryBasesResponse({
      bases: [{ id: 'node/1', name: null, kind: 'barracks', lat: 51.5, lon: -0.1 }],
      fetchedAt: null,
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.name).toBeNull();
    expect(out[0]!.kind).toBe('barracks');
  });

  it('trims a whitespace-padded name and kind', () => {
    const out = normalizeMilitaryBasesResponse({
      bases: [{ id: 'way/2', name: '  Camp X  ', kind: ' base ', lat: 10, lon: 10 }],
      fetchedAt: null,
    });
    expect(out[0]!.name).toBe('Camp X');
    expect(out[0]!.kind).toBe('base');
  });

  it('drops bases with blank kind or out-of-range coordinates', () => {
    const out = normalizeMilitaryBasesResponse({
      bases: [
        { id: 'a', name: 'blank kind', kind: '   ', lat: 10, lon: 10 },
        { id: 'c', name: 'oob', kind: 'base', lat: 10, lon: 999 },
        { id: 'd', name: 'good', kind: 'base', lat: 10, lon: 10 },
      ],
      fetchedAt: null,
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe('d');
  });

  it('rejects NaN coordinates at the schema boundary (JSON cannot carry NaN)', () => {
    expect(() =>
      normalizeMilitaryBasesResponse({
        bases: [{ id: 'b', name: 'nan', kind: 'base', lat: Number.NaN, lon: 10 }],
        fetchedAt: null,
      }),
    ).toThrow(ZodError);
  });

  it('collapses duplicate ids (first wins)', () => {
    const out = normalizeMilitaryBasesResponse({
      bases: [
        { id: 'way/5', name: 'First', kind: 'base', lat: 1, lon: 1 },
        { id: 'way/5', name: 'Second', kind: 'airfield', lat: 2, lon: 2 },
      ],
      fetchedAt: null,
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.name).toBe('First');
  });

  it('returns an empty array for an empty bases list', () => {
    expect(normalizeMilitaryBasesResponse({ bases: [], fetchedAt: null })).toEqual([]);
  });

  it('throws ZodError on a structurally invalid envelope', () => {
    expect(() => normalizeMilitaryBasesResponse({ foo: 'bar' })).toThrow(ZodError);
    expect(() => normalizeMilitaryBasesResponse({ bases: 'nope', fetchedAt: null })).toThrow(ZodError);
    expect(() => normalizeMilitaryBasesResponse(null)).toThrow(ZodError);
  });

  it('throws ZodError when a base is missing its kind field', () => {
    expect(() =>
      normalizeMilitaryBasesResponse({ bases: [{ id: 'x', lat: 0, lon: 0 }], fetchedAt: null }),
    ).toThrow(ZodError);
  });
});

// ─── militaryKindRank / label ──────────────────────────────────────────────────

describe('militaryKindRank', () => {
  it('orders naval_base > airfield > base > barracks > other', () => {
    expect(militaryKindRank('naval_base')).toBeGreaterThan(militaryKindRank('airfield'));
    expect(militaryKindRank('airfield')).toBeGreaterThan(militaryKindRank('base'));
    expect(militaryKindRank('base')).toBeGreaterThan(militaryKindRank('barracks'));
    expect(militaryKindRank('barracks')).toBeGreaterThan(militaryKindRank('bunker'));
  });

  it('is case-insensitive and treats unknown/blank as lowest', () => {
    expect(militaryKindRank('NAVAL_BASE')).toBe(militaryKindRank('naval_base'));
    expect(militaryKindRank('whatever')).toBe(0);
    expect(militaryKindRank(null)).toBe(0);
  });
});

describe('militaryKindLabel', () => {
  it('maps known kinds to human labels', () => {
    expect(militaryKindLabel('naval_base')).toBe(MILITARY_KIND_LABELS.naval_base);
    expect(militaryKindLabel('AIRFIELD')).toBe(MILITARY_KIND_LABELS.airfield);
  });

  it('title-cases an unknown underscored kind', () => {
    expect(militaryKindLabel('training_ground')).toBe('Training Ground');
  });

  it('falls back to "Military" for null/blank', () => {
    expect(militaryKindLabel(null)).toBe('Military');
    expect(militaryKindLabel(undefined)).toBe('Military');
  });
});
