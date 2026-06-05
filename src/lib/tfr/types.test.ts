import { describe, it, expect } from 'vitest';
import {
  classifyTfr,
  parseTfrResponse,
  isTfrActiveAt,
  tfrsActiveAt,
  hasGeometry,
  formatTfrTs,
  formatTfrWindow,
  TFR_COLORS,
  TFR_CATEGORY_LABELS,
  type TfrCategory,
  type TfrRecord,
} from './types';

const POLY = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };

function rawTfr(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    notam_id: '0/1234',
    name: 'WASHINGTON DC SECURITY',
    type: 'SECURITY',
    geometry: POLY,
    effectiveTs: 1_700_000_000_000,
    expireTs: 1_700_086_400_000,
    ingestedAt: 1_699_999_999_000,
    ...overrides,
  };
}

// ─── classifyTfr ─────────────────────────────────────────────────────────────────

describe('classifyTfr', () => {
  it('maps known TFR types to their category', () => {
    expect(classifyTfr('SECURITY')).toBe('security');
    expect(classifyTfr('National Defense Airspace')).toBe('security');
    expect(classifyTfr('HAZARDS')).toBe('hazard');
    expect(classifyTfr('Wildfire')).toBe('hazard');
    expect(classifyTfr('VIP')).toBe('vip');
    expect(classifyTfr('Presidential Movement')).toBe('vip');
    expect(classifyTfr('Sporting Event')).toBe('sport');
    expect(classifyTfr('Airshow')).toBe('sport');
  });

  it('falls back to "other" for empty / null / unknown', () => {
    expect(classifyTfr('')).toBe('other');
    expect(classifyTfr(null)).toBe('other');
    expect(classifyTfr(undefined)).toBe('other');
    expect(classifyTfr('Miscellaneous')).toBe('other');
  });

  it('is case-insensitive', () => {
    expect(classifyTfr('security')).toBe('security');
    expect(classifyTfr('vip movement')).toBe('vip');
  });
});

// ─── isTfrActiveAt (pure active-at-time filter) ─────────────────────────────────

describe('isTfrActiveAt', () => {
  const tfr = { effectiveTs: 100, expireTs: 200 };

  it('is active inside the window (inclusive bounds)', () => {
    expect(isTfrActiveAt(tfr, 100)).toBe(true); // start boundary
    expect(isTfrActiveAt(tfr, 150)).toBe(true); // middle
    expect(isTfrActiveAt(tfr, 200)).toBe(true); // end boundary
  });

  it('is inactive outside the window', () => {
    expect(isTfrActiveAt(tfr, 99)).toBe(false);
    expect(isTfrActiveAt(tfr, 201)).toBe(false);
  });

  it('excludes TFRs with a null effective or expire bound', () => {
    expect(isTfrActiveAt({ effectiveTs: null, expireTs: 200 }, 150)).toBe(false);
    expect(isTfrActiveAt({ effectiveTs: 100, expireTs: null }, 150)).toBe(false);
    expect(isTfrActiveAt({ effectiveTs: null, expireTs: null }, 150)).toBe(false);
  });
});

describe('tfrsActiveAt', () => {
  it('filters a list to those active at t', () => {
    const list: TfrRecord[] = [
      rawTfrTyped({ notam_id: 'a', effectiveTs: 0, expireTs: 100 }),
      rawTfrTyped({ notam_id: 'b', effectiveTs: 50, expireTs: 150 }),
      rawTfrTyped({ notam_id: 'c', effectiveTs: 200, expireTs: 300 }),
      rawTfrTyped({ notam_id: 'd', effectiveTs: null, expireTs: null }),
    ];
    const active = tfrsActiveAt(list, 75);
    expect(active.map((t) => t.notam_id)).toEqual(['a', 'b']);
  });
});

// ─── parseTfrResponse (normalizer) ──────────────────────────────────────────────

describe('parseTfrResponse', () => {
  it('normalizes a real-shaped active/window envelope', () => {
    const out = parseTfrResponse({
      tfrs: [rawTfr(), rawTfr({ notam_id: '0/5678', name: 'CAMP DAVID', type: 'VIP' })],
      count: 2,
      t: 1_700_050_000_000,
      tIso: '2023-11-15T08:46:40.000Z',
      fetchedAt: '2023-11-15T09:00:00.000Z',
    });
    expect(out).toHaveLength(2);
    expect(out[0]!.notam_id).toBe('0/1234');
    expect(out[0]!.type).toBe('SECURITY');
    expect(out[0]!.effectiveTs).toBe(1_700_000_000_000);
    expect(out[1]!.name).toBe('CAMP DAVID');
  });

  it('handles the empty payload gracefully', () => {
    expect(parseTfrResponse({ tfrs: [], count: 0 })).toEqual([]);
  });

  it('keeps TFRs with null geometry (counted, not drawn)', () => {
    const out = parseTfrResponse({ tfrs: [rawTfr({ geometry: null })] });
    expect(out).toHaveLength(1);
    expect(out[0]!.geometry).toBeNull();
    expect(hasGeometry(out[0]!)).toBe(false);
  });

  it('tolerates null name / type / bounds', () => {
    const out = parseTfrResponse({
      tfrs: [rawTfr({ name: null, type: null, effectiveTs: null, expireTs: null, ingestedAt: null })],
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.name).toBeNull();
    expect(out[0]!.type).toBeNull();
    expect(out[0]!.effectiveTs).toBeNull();
  });

  it('drops rows lacking a usable notam_id and de-dupes by id', () => {
    const out = parseTfrResponse({
      tfrs: [rawTfr(), rawTfr(), rawTfr({ notam_id: '' }), { type: 'SECURITY' }],
    });
    expect(out).toHaveLength(1);
  });

  it('returns [] for a structurally invalid envelope', () => {
    expect(parseTfrResponse({ foo: 'bar' })).toEqual([]);
    expect(parseTfrResponse(null)).toEqual([]);
    expect(parseTfrResponse(undefined)).toEqual([]);
  });
});

// ─── formatting helpers ──────────────────────────────────────────────────────────

describe('formatTfrTs / formatTfrWindow', () => {
  it('formats an epoch ms as YYYY-MM-DD HH:MMZ', () => {
    expect(formatTfrTs(Date.UTC(2026, 5, 1, 14, 30, 0))).toBe('2026-06-01 14:30Z');
  });

  it('renders null / non-finite as an em-dash placeholder', () => {
    expect(formatTfrTs(null)).toBe('—');
    expect(formatTfrTs(Number.NaN)).toBe('—');
  });

  it('formats a full effective→expire window', () => {
    const w = formatTfrWindow({
      effectiveTs: Date.UTC(2026, 5, 1, 14, 0, 0),
      expireTs: Date.UTC(2026, 5, 2, 2, 0, 0),
    });
    expect(w).toBe('2026-06-01 14:00Z → 2026-06-02 02:00Z');
  });
});

// ─── color / label maps ──────────────────────────────────────────────────────────

describe('TFR color & label maps', () => {
  const cats: TfrCategory[] = ['security', 'hazard', 'vip', 'sport', 'other'];

  it('defines a hex color and label for every category', () => {
    for (const c of cats) {
      expect(TFR_COLORS[c]).toMatch(/^#[0-9a-f]{6}$/i);
      expect(TFR_CATEGORY_LABELS[c]).toBeTruthy();
    }
  });
});

// Helper: build a fully-typed TfrRecord for the pure-filter tests.
function rawTfrTyped(overrides: Partial<TfrRecord> & { notam_id: string }): TfrRecord {
  return {
    notam_id: overrides.notam_id,
    name: overrides.name ?? null,
    type: overrides.type ?? null,
    geometry: overrides.geometry ?? null,
    effectiveTs: overrides.effectiveTs ?? null,
    expireTs: overrides.expireTs ?? null,
    ingestedAt: overrides.ingestedAt ?? null,
  };
}
