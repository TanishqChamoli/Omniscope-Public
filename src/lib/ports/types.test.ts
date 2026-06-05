import { describe, it, expect } from 'vitest';
import { ZodError } from 'zod';
import {
  normalizePortsResponse,
  harborSizeRank,
  harborSizeLabel,
  harborTypeLabel,
  HARBOR_SIZE_LABELS,
  HARBOR_TYPE_LABELS,
} from './types';

// ─── normalizePortsResponse (normalizer) ──────────────────────────────────────

describe('normalizePortsResponse', () => {
  it('normalizes a real-shaped /api/ports envelope', () => {
    const json = {
      ports: [
        {
          id: 'wpi:14710',
          name: 'ROTTERDAM',
          lat: 51.95,
          lon: 4.13,
          harborSize: 'L',
          harborType: 'CB',
          country: 'NETHERLANDS',
        },
        {
          id: 'wpi:560',
          name: 'SINGAPORE',
          lat: 1.26,
          lon: 103.85,
          harborSize: 'L',
          harborType: 'CN',
          country: 'SINGAPORE',
        },
      ],
      fetchedAt: 1700000000000,
    };
    const out = normalizePortsResponse(json);
    expect(out).toHaveLength(2);
    expect(out[0]!.id).toBe('wpi:14710');
    expect(out[0]!.name).toBe('ROTTERDAM');
    expect(out[0]!.lat).toBe(51.95);
    expect(out[0]!.lon).toBe(4.13);
    expect(out[0]!.harborSize).toBe('L');
    expect(out[0]!.harborType).toBe('CB');
    expect(out[0]!.country).toBe('NETHERLANDS');
    expect(out[1]!.name).toBe('SINGAPORE');
  });

  it('keeps coordinate-valid rows whose optional string fields are null', () => {
    const out = normalizePortsResponse({
      ports: [
        { id: 'wpi:1', name: null, lat: 0, lon: 0, harborSize: null, harborType: null, country: null },
      ],
      fetchedAt: null,
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.name).toBeNull();
    expect(out[0]!.harborSize).toBeNull();
    expect(out[0]!.harborType).toBeNull();
    expect(out[0]!.country).toBeNull();
  });

  it('coerces blank/whitespace string fields to null and trims values', () => {
    const out = normalizePortsResponse({
      ports: [
        { id: 'wpi:2', name: '  HAMBURG  ', lat: 53.5, lon: 9.9, harborSize: '   ', harborType: '', country: ' GERMANY ' },
      ],
      fetchedAt: null,
    });
    expect(out[0]!.name).toBe('HAMBURG');
    expect(out[0]!.harborSize).toBeNull();
    expect(out[0]!.harborType).toBeNull();
    expect(out[0]!.country).toBe('GERMANY');
  });

  it('drops rows with out-of-range coordinates', () => {
    const out = normalizePortsResponse({
      ports: [
        { id: 'b', name: 'too north', lat: 91, lon: 10, harborSize: 'M', harborType: 'CN', country: 'X' },
        { id: 'c', name: 'too east', lat: 10, lon: 181, harborSize: 'M', harborType: 'CN', country: 'X' },
        { id: 'd', name: 'good', lat: 10, lon: 10, harborSize: 'M', harborType: 'CN', country: 'X' },
      ],
      fetchedAt: null,
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe('d');
  });

  it('rejects NaN coordinates at the schema boundary (JSON cannot carry NaN)', () => {
    expect(() =>
      normalizePortsResponse({
        ports: [{ id: 'a', name: 'NaN', lat: Number.NaN, lon: 10 }],
        fetchedAt: null,
      }),
    ).toThrow(ZodError);
  });

  it('returns an empty array for an empty ports list', () => {
    expect(normalizePortsResponse({ ports: [], fetchedAt: null })).toEqual([]);
  });

  it('throws ZodError on a structurally invalid envelope', () => {
    expect(() => normalizePortsResponse({ foo: 'bar' })).toThrow(ZodError);
    expect(() => normalizePortsResponse({ ports: 'nope', fetchedAt: null })).toThrow(ZodError);
    expect(() => normalizePortsResponse(null)).toThrow(ZodError);
  });

  it('throws ZodError when a port has non-numeric coordinates', () => {
    expect(() =>
      normalizePortsResponse({ ports: [{ id: 'x', lat: 'nope', lon: 0 }], fetchedAt: null }),
    ).toThrow(ZodError);
  });
});

// ─── harbor size rank / label ──────────────────────────────────────────────────

describe('harborSizeRank', () => {
  it('orders L > M > S > V > unknown', () => {
    expect(harborSizeRank('L')).toBeGreaterThan(harborSizeRank('M'));
    expect(harborSizeRank('M')).toBeGreaterThan(harborSizeRank('S'));
    expect(harborSizeRank('S')).toBeGreaterThan(harborSizeRank('V'));
    expect(harborSizeRank('V')).toBeGreaterThan(harborSizeRank(null));
  });

  it('is case-insensitive and treats unknown/blank as lowest', () => {
    expect(harborSizeRank('l')).toBe(harborSizeRank('L'));
    expect(harborSizeRank('?')).toBe(-1);
    expect(harborSizeRank(undefined)).toBe(-1);
  });
});

describe('harborSizeLabel', () => {
  it('maps known codes to human labels', () => {
    expect(harborSizeLabel('L')).toBe(HARBOR_SIZE_LABELS.L);
    expect(harborSizeLabel('v')).toBe(HARBOR_SIZE_LABELS.V);
  });

  it('falls back to the raw code, then Unknown', () => {
    expect(harborSizeLabel('ZZ')).toBe('ZZ');
    expect(harborSizeLabel(null)).toBe('Unknown');
    expect(harborSizeLabel('')).toBe('Unknown');
  });
});

describe('harborTypeLabel', () => {
  it('maps known codes to human labels', () => {
    expect(harborTypeLabel('CN')).toBe(HARBOR_TYPE_LABELS.CN);
    expect(harborTypeLabel('rb')).toBe(HARBOR_TYPE_LABELS.RB);
  });

  it('falls back to the raw code, then Unknown', () => {
    expect(harborTypeLabel('QQ')).toBe('QQ');
    expect(harborTypeLabel(null)).toBe('Unknown');
  });
});
