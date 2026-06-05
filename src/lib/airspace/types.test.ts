import { describe, it, expect } from 'vitest';
import {
  classifyAirspace,
  normalizePolygon,
  normalizeAirspace,
  parseAirspaceResponse,
  deriveAltLabel,
  formatAltBand,
  AIRSPACE_COLORS,
  AIRSPACE_CATEGORY_LABELS,
  AIRSPACE_DEFAULT_ENABLED_CATEGORIES,
  type AirspaceCategory,
  type AltLimit,
} from './types';

// A minimal valid GeoJSON Polygon (square) reused across fixtures.
const SQUARE: number[][][] = [
  [
    [10, 50],
    [11, 50],
    [11, 51],
    [10, 51],
    [10, 50],
  ],
];

function rawAirspace(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'as-1',
    name: 'PARIS TMA',
    type: 'TMA',
    typeCode: 7,
    class: 'A',
    icaoClass: 0,
    lowerAlt: { value: 0, unit: 'm', referenceDatum: 'GND', label: 'GND' },
    upperAlt: { value: 195, unit: 'FL', referenceDatum: 'STD', label: 'FL195' },
    country: 'FR',
    geometry: { type: 'Polygon', coordinates: SQUARE },
    ...overrides,
  };
}

// ─── classifyAirspace ───────────────────────────────────────────────────────────

describe('classifyAirspace', () => {
  it('maps prohibited / restricted / danger labels to their buckets', () => {
    expect(classifyAirspace('Prohibited')).toBe('prohibited');
    expect(classifyAirspace('Restricted')).toBe('restricted');
    expect(classifyAirspace('Danger')).toBe('danger');
    expect(classifyAirspace('Warning Area')).toBe('danger');
    expect(classifyAirspace('Alert Area')).toBe('danger');
  });

  it('maps control / terminal airspace types to "control"', () => {
    expect(classifyAirspace('CTR')).toBe('control');
    expect(classifyAirspace('TMA')).toBe('control');
    expect(classifyAirspace('CTA')).toBe('control');
    expect(classifyAirspace('FIR')).toBe('control');
  });

  it('maps TFR / overflight restrictions to "restricted"', () => {
    expect(classifyAirspace('TFR')).toBe('restricted');
    expect(classifyAirspace('Low Altitude Overflight Restriction')).toBe('restricted');
  });

  it('falls back to "other" for empty / null / unknown', () => {
    expect(classifyAirspace('')).toBe('other');
    expect(classifyAirspace(null)).toBe('other');
    expect(classifyAirspace(undefined)).toBe('other');
    expect(classifyAirspace('Gliding Sector')).toBe('other');
  });

  it('is case-insensitive', () => {
    expect(classifyAirspace('PROHIBITED')).toBe('prohibited');
    expect(classifyAirspace('tma')).toBe('control');
  });

  it('maps military special-use types (MOA / TRA / TSA / MATZ / MTA / MTR / MCTR) to "military"', () => {
    expect(classifyAirspace('Military')).toBe('military');
    expect(classifyAirspace('MOA')).toBe('military');
    expect(classifyAirspace('TRA')).toBe('military');
    expect(classifyAirspace('TSA')).toBe('military');
    expect(classifyAirspace('MATZ')).toBe('military');
    expect(classifyAirspace('MTA')).toBe('military');
    expect(classifyAirspace('MTR')).toBe('military');
    expect(classifyAirspace('MCTR')).toBe('military');
  });

  it('matches short ICAO abbreviations as whole tokens, not substrings', () => {
    // "Transition Area" must NOT be read as a TRA (military).
    expect(classifyAirspace('Transition Area')).toBe('other');
    // "MCTR" must read as military (its own token), NOT as a CTR (control).
    expect(classifyAirspace('MCTR')).toBe('military');
  });

  it('promotes an otherwise-unclassified airspace to "control" via ICAO class A–E', () => {
    // Numeric ICAO class codes 0..4 == letters A..E.
    for (const icaoClass of [0, 1, 2, 3, 4]) {
      expect(classifyAirspace({ type: 'Other', icaoClass })).toBe('control');
    }
    // The letter form resolves identically.
    for (const cls of ['A', 'B', 'C', 'D', 'E']) {
      expect(classifyAirspace({ type: '', class: cls })).toBe('control');
    }
  });

  it('does NOT treat ICAO class F/G (5/6) or SUA (8) as control', () => {
    expect(classifyAirspace({ type: '', icaoClass: 5 })).toBe('other');
    expect(classifyAirspace({ type: '', icaoClass: 6 })).toBe('other');
    expect(classifyAirspace({ type: '', icaoClass: 8 })).toBe('other');
    expect(classifyAirspace({ type: '', class: 'G' })).toBe('other');
  });

  it('lets the type label win over the ICAO class (a Class C Prohibited reads prohibited)', () => {
    expect(classifyAirspace({ type: 'Prohibited', icaoClass: 2 })).toBe('prohibited');
    expect(classifyAirspace({ type: 'Danger', icaoClass: 0 })).toBe('danger');
    expect(classifyAirspace({ type: 'TRA', icaoClass: 1 })).toBe('military');
  });

  it('accepts a full Airspace-shaped object (reads its type field)', () => {
    expect(classifyAirspace({ type: 'Restricted' })).toBe('restricted');
    expect(classifyAirspace({ type: 'TMA' })).toBe('control');
    expect(classifyAirspace({})).toBe('other');
  });
});

// ─── deriveAltLabel + formatAltBand (alt-band label parsing) ────────────────────

describe('deriveAltLabel', () => {
  it('renders flight levels as FLnnn', () => {
    expect(deriveAltLabel(195, 'FL', 'STD')).toBe('FL195');
    expect(deriveAltLabel(100, 'FL', null)).toBe('FL100');
  });

  it('renders ground/surface as GND', () => {
    expect(deriveAltLabel(0, 'm', 'GND')).toBe('GND');
    expect(deriveAltLabel(0, null, 'GND')).toBe('GND');
  });

  it('renders a value + unit + datum band', () => {
    expect(deriveAltLabel(4500, 'ft', 'MSL')).toBe('4500 ft MSL');
    expect(deriveAltLabel(3000, 'm', 'MSL')).toBe('3000 m MSL');
  });

  it('omits a missing unit / datum cleanly', () => {
    expect(deriveAltLabel(2000, null, null)).toBe('2000');
    expect(deriveAltLabel(2000, 'ft', null)).toBe('2000 ft');
  });
});

describe('formatAltBand', () => {
  const gnd: AltLimit = { value: 0, unit: 'm', referenceDatum: 'GND', label: 'GND' };
  const fl195: AltLimit = { value: 195, unit: 'FL', referenceDatum: 'STD', label: 'FL195' };
  const ft4500: AltLimit = { value: 4500, unit: 'ft', referenceDatum: 'MSL', label: '4500 ft MSL' };

  it('joins lower and upper labels with an en dash', () => {
    expect(formatAltBand(gnd, fl195)).toBe('GND – FL195');
    expect(formatAltBand(gnd, ft4500)).toBe('GND – 4500 ft MSL');
  });

  it('uses SFC for a null lower and UNL for a null upper', () => {
    expect(formatAltBand(null, fl195)).toBe('SFC – FL195');
    expect(formatAltBand(gnd, null)).toBe('GND – UNL');
    expect(formatAltBand(null, null)).toBe('SFC – UNL');
  });
});

// ─── normalizePolygon ───────────────────────────────────────────────────────────

describe('normalizePolygon', () => {
  it('accepts a valid Polygon with a >=3-vertex outer ring', () => {
    const poly = normalizePolygon({ type: 'Polygon', coordinates: SQUARE });
    expect(poly).not.toBeNull();
    expect(poly!.type).toBe('Polygon');
    expect(poly!.coordinates[0]).toHaveLength(5);
  });

  it('rejects non-Polygon geometries', () => {
    expect(normalizePolygon({ type: 'Point', coordinates: [0, 0] })).toBeNull();
    expect(
      normalizePolygon({ type: 'MultiPolygon', coordinates: [SQUARE] }),
    ).toBeNull();
  });

  it('rejects degenerate rings (< 3 vertices) and null', () => {
    expect(normalizePolygon({ type: 'Polygon', coordinates: [[[0, 0], [1, 1]]] })).toBeNull();
    expect(normalizePolygon(null)).toBeNull();
    expect(normalizePolygon({ type: 'Polygon', coordinates: [] })).toBeNull();
  });
});

// ─── normalizeAirspace ──────────────────────────────────────────────────────────

describe('normalizeAirspace', () => {
  it('normalizes a real-shaped airspace and preserves the alt bands', () => {
    const a = normalizeAirspace(rawAirspace());
    expect(a).not.toBeNull();
    expect(a!.id).toBe('as-1');
    expect(a!.name).toBe('PARIS TMA');
    expect(a!.type).toBe('TMA');
    expect(a!.class).toBe('A');
    expect(a!.lowerAlt).toEqual({ value: 0, unit: 'm', referenceDatum: 'GND', label: 'GND' });
    expect(a!.upperAlt).toEqual({ value: 195, unit: 'FL', referenceDatum: 'STD', label: 'FL195' });
    expect(formatAltBand(a!.lowerAlt, a!.upperAlt)).toBe('GND – FL195');
  });

  it('derives a missing alt-limit label from its parts', () => {
    const a = normalizeAirspace(
      rawAirspace({ upperAlt: { value: 4500, unit: 'ft', referenceDatum: 'MSL' } }),
    );
    expect(a!.upperAlt!.label).toBe('4500 ft MSL');
  });

  it('tolerates null alt limits, class, and name', () => {
    const a = normalizeAirspace(
      rawAirspace({ name: null, class: null, icaoClass: null, lowerAlt: null, upperAlt: null }),
    );
    expect(a!.name).toBeNull();
    expect(a!.class).toBeNull();
    expect(a!.lowerAlt).toBeNull();
    expect(a!.upperAlt).toBeNull();
    expect(formatAltBand(a!.lowerAlt, a!.upperAlt)).toBe('SFC – UNL');
  });

  it('defaults a missing type label to "Other"', () => {
    const a = normalizeAirspace(rawAirspace({ type: null }));
    expect(a!.type).toBe('Other');
  });

  it('drops an airspace with no id or no renderable polygon', () => {
    expect(normalizeAirspace(rawAirspace({ id: '' }))).toBeNull();
    expect(normalizeAirspace(rawAirspace({ geometry: null }))).toBeNull();
    expect(
      normalizeAirspace(rawAirspace({ geometry: { type: 'Point', coordinates: [0, 0] } })),
    ).toBeNull();
  });
});

// ─── parseAirspaceResponse (normalizer + empty-payload case) ────────────────────

describe('parseAirspaceResponse', () => {
  it('normalizes a full payload and de-dupes by id', () => {
    const res = parseAirspaceResponse({
      airspaces: [rawAirspace(), rawAirspace({ id: 'as-2', name: 'LONDON TMA' }), rawAirspace()],
      fetchedAt: 1_700_000_000_000,
    });
    expect(res.airspaces).toHaveLength(2);
    expect(res.airspaces.map((a) => a.id)).toEqual(['as-1', 'as-2']);
    expect(res.fetchedAt).toBe(1_700_000_000_000);
  });

  it('handles the key-absent empty payload gracefully', () => {
    const res = parseAirspaceResponse({ airspaces: [], fetchedAt: null });
    expect(res.airspaces).toEqual([]);
    expect(res.fetchedAt).toBeNull();
  });

  it('drops malformed rows but keeps valid ones', () => {
    const res = parseAirspaceResponse({
      airspaces: [rawAirspace(), { id: 'bad', geometry: null }, 42, null],
      fetchedAt: 1,
    });
    expect(res.airspaces).toHaveLength(1);
    expect(res.airspaces[0]!.id).toBe('as-1');
  });

  it('returns a safe empty result for a structurally invalid envelope', () => {
    expect(parseAirspaceResponse({ foo: 'bar' })).toEqual({ airspaces: [], fetchedAt: null });
    expect(parseAirspaceResponse(null)).toEqual({ airspaces: [], fetchedAt: null });
    expect(parseAirspaceResponse(undefined)).toEqual({ airspaces: [], fetchedAt: null });
  });
});

// ─── color / label maps ─────────────────────────────────────────────────────────

describe('airspace color & label maps', () => {
  const cats: AirspaceCategory[] = [
    'prohibited',
    'restricted',
    'danger',
    'military',
    'control',
    'other',
  ];

  it('defines a hex color and label for every category', () => {
    for (const c of cats) {
      expect(AIRSPACE_COLORS[c]).toMatch(/^#[0-9a-f]{6}$/i);
      expect(AIRSPACE_CATEGORY_LABELS[c]).toBeTruthy();
    }
  });

  it('uses a distinct color per category', () => {
    const colors = cats.map((c) => AIRSPACE_COLORS[c]);
    expect(new Set(colors).size).toBe(cats.length);
  });
});

describe('AIRSPACE_DEFAULT_ENABLED_CATEGORIES', () => {
  it('enables the operationally-significant buckets and disables the dense ones', () => {
    const set = new Set<AirspaceCategory>(AIRSPACE_DEFAULT_ENABLED_CATEGORIES);
    expect(set.has('prohibited')).toBe(true);
    expect(set.has('restricted')).toBe(true);
    expect(set.has('danger')).toBe(true);
    expect(set.has('military')).toBe(true);
    // Controlled + Other start OFF so the render cap surfaces the relevant
    // airspace first (the dataset is dominated by control airspace).
    expect(set.has('control')).toBe(false);
    expect(set.has('other')).toBe(false);
  });
});
