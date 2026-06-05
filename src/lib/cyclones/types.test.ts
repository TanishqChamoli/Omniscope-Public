import { describe, it, expect } from 'vitest';
import {
  parseCyclonesResponse,
  categorizeStorm,
  categoryMeta,
  shortCategoryLabel,
  formatIntensity,
  formatPressure,
  formatMovement,
  CYCLONE_CATEGORY_META,
  type CycloneCategory,
  type Storm,
} from './types';

// Fixture modeled on the proxy's normalized `/api/cyclones` output (see
// proxy/cyclones.mjs#normalizeStorm + enrichStorm): a major hurricane with a
// forecast cone (GeoJSON Polygon) + forecast track, a weak tropical storm with
// NO cone (cone:null — best-effort GIS enrichment can fail per-storm), and two
// intentionally-invalid rows that must be dropped.
const STORMS_FIXTURE = {
  storms: [
    {
      id: 'al092024',
      name: 'Helene',
      basin: 'Atlantic',
      classification: 'HU',
      category: 'Category 4 Hurricane',
      lat: 27.5,
      lon: -84.2,
      intensityKt: 115,
      pressureMb: 938,
      movement: { dir: 15, cardinal: 'NNE', speedMph: 23 },
      advisoryTime: '2024-09-26T21:00:00.000Z',
      advisoryUrl: 'https://www.nhc.noaa.gov/text/refresh/MIATCPAT4+shtml/262100.shtml',
      coneSource: 'https://www.nhc.noaa.gov/storm_graphics/api/AL092024_CONE.kmz',
      trackSource: 'https://www.nhc.noaa.gov/storm_graphics/api/AL092024_TRACK.kmz',
      cone: {
        type: 'Polygon',
        coordinates: [
          [
            [-84.2, 27.5],
            [-84.0, 29.0],
            [-83.4, 31.2],
            [-82.6, 33.0],
            [-83.6, 33.1],
            [-84.6, 31.3],
            [-85.0, 29.1],
            [-84.6, 27.6],
            [-84.2, 27.5],
          ],
        ],
      },
      forecastTrack: [
        { lat: 27.5, lon: -84.2, ts: '2024-09-26T21:00:00.000Z', category: 'Category 4 Hurricane', windKt: 115, forecastHour: 0 },
        { lat: 29.6, lon: -83.9, ts: '2024-09-27T06:00:00.000Z', category: 'Category 2 Hurricane', windKt: 85, forecastHour: 12 },
        { lat: 32.4, lon: -83.3, ts: '2024-09-27T18:00:00.000Z', category: 'Tropical Storm', windKt: 45, forecastHour: 24 },
      ],
    },
    {
      id: 'ep102024',
      name: 'Kirk',
      basin: 'Eastern Pacific',
      classification: 'TS',
      category: 'Tropical Storm',
      lat: 14.1,
      lon: -110.4,
      intensityKt: 50,
      pressureMb: 1000,
      movement: { dir: 280, cardinal: 'W', speedMph: 12 },
      advisoryTime: '2024-09-26T15:00:00.000Z',
      advisoryUrl: null,
      coneSource: null,
      trackSource: null,
      cone: null,
      forecastTrack: [],
    },
    // Invalid: no usable center coordinate → dropped by the normalizer.
    {
      id: 'al102024',
      name: 'Phantom',
      classification: 'LO',
      lat: null,
      lon: null,
      cone: null,
      forecastTrack: [],
    },
    // Invalid: missing id (schema-invalid) → dropped.
    {
      name: 'No-ID Storm',
      lat: 10,
      lon: 10,
    },
  ],
  fetchedAt: 1_727_383_200_000,
};

describe('parseCyclonesResponse', () => {
  const storms = parseCyclonesResponse(STORMS_FIXTURE);

  it('keeps only the valid, placeable storms (drops missing-coord and missing-id rows)', () => {
    expect(storms.map((s) => s.id)).toEqual(['al092024', 'ep102024']);
  });

  it('derives the Saffir–Simpson bucket from classification + intensity', () => {
    expect(storms[0]?.saffirSimpson).toBe('cat4');
    expect(storms[1]?.saffirSimpson).toBe('ts');
  });

  it('preserves the descriptive fields used by the inspector', () => {
    const helene = storms[0]!;
    expect(helene.name).toBe('Helene');
    expect(helene.basin).toBe('Atlantic');
    expect(helene.category).toBe('Category 4 Hurricane');
    expect(helene.intensityKt).toBe(115);
    expect(helene.pressureMb).toBe(938);
    expect(helene.movement).toEqual({ dir: 15, cardinal: 'NNE', speedMph: 23 });
    expect(helene.advisoryTime).toBe('2024-09-26T21:00:00.000Z');
    expect(helene.advisoryUrl).toContain('nhc.noaa.gov');
  });

  it('normalizes the cone into a GeoJSON Polygon with a closed ring', () => {
    const cone = storms[0]?.cone;
    expect(cone?.type).toBe('Polygon');
    expect(cone?.coordinates).toHaveLength(1);
    const ring = cone!.coordinates[0]!;
    expect(ring.length).toBeGreaterThanOrEqual(4);
    expect(ring[0]).toEqual(ring[ring.length - 1]); // closed
    // each position is [lon, lat]
    expect(ring[0]).toEqual([-84.2, 27.5]);
  });

  it('normalizes the forecast track points in order', () => {
    const track = storms[0]!.forecastTrack;
    expect(track).toHaveLength(3);
    expect(track.map((p) => p.forecastHour)).toEqual([0, 12, 24]);
    expect(track[1]).toEqual({
      lat: 29.6,
      lon: -83.9,
      ts: '2024-09-27T06:00:00.000Z',
      category: 'Category 2 Hurricane',
      windKt: 85,
      forecastHour: 12,
    });
  });

  it('handles a storm with no cone and an empty forecast track (best-effort GIS)', () => {
    const kirk = storms[1]!;
    expect(kirk.cone).toBeNull();
    expect(kirk.forecastTrack).toEqual([]);
  });

  it('returns an empty array for the off-season / no-active-storm case', () => {
    expect(parseCyclonesResponse({ storms: [], fetchedAt: 1_727_383_200_000 })).toEqual([]);
    expect(parseCyclonesResponse({ storms: [], fetchedAt: null })).toEqual([]);
  });

  it('defaults a missing storms array to empty', () => {
    expect(parseCyclonesResponse({ fetchedAt: null })).toEqual([]);
  });

  it('drops a malformed cone without dropping the storm', () => {
    const result = parseCyclonesResponse({
      storms: [
        {
          id: 'al112024',
          name: 'Broken',
          classification: 'HU',
          lat: 20,
          lon: -60,
          intensityKt: 90,
          // Degenerate ring (only 2 positions) → cone narrows to null.
          cone: { type: 'Polygon', coordinates: [[[-60, 20], [-61, 21]]] },
          forecastTrack: [],
        },
      ],
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.cone).toBeNull();
    expect(result[0]?.saffirSimpson).toBe('cat2');
  });

  it('throws on a structurally invalid envelope', () => {
    expect(() => parseCyclonesResponse({ storms: 'not-an-array' })).toThrow();
  });
});

describe('categorizeStorm', () => {
  const cases: Array<[string | null, number | null, CycloneCategory]> = [
    ['TD', 25, 'td'],
    ['TS', 50, 'ts'],
    ['HU', 70, 'cat1'],
    ['HU', 90, 'cat2'],
    ['HU', 105, 'cat3'],
    ['HU', 120, 'cat4'],
    ['HU', 140, 'cat5'],
    ['MH', 145, 'cat5'],
    ['STD', 28, 'td'], // subtropical depression caps at TD
    ['STS', 45, 'ts'], // subtropical storm caps at TS
    ['PTC', 30, 'other'], // potential TC → other
    ['PT', 35, 'other'], // post-tropical → other
    ['EX', 60, 'other'], // extratropical → other
    ['RL', 20, 'other'], // remnant low → other
    [null, 75, 'cat1'], // unknown code → derive from wind
    [null, null, 'other'], // unknown everything → other
  ];

  it.each(cases)('classification=%s intensity=%s → %s', (code, kt, expected) => {
    expect(categorizeStorm(code, kt)).toBe(expected);
  });

  it('floors a hurricane code at Cat 1 even with sub-hurricane wind', () => {
    expect(categorizeStorm('HU', 55)).toBe('cat1');
    expect(categorizeStorm('HU', null)).toBe('cat1');
  });
});

describe('categoryMeta + CYCLONE_CATEGORY_META', () => {
  it('returns the expected colour per category', () => {
    expect(categoryMeta('td').color).toBe('#38bdf8');
    expect(categoryMeta('ts').color).toBe('#22c55e');
    expect(categoryMeta('cat4').color).toBe('#ef4444');
    expect(categoryMeta('cat5').color).toBe('#e879f9');
    expect(categoryMeta('other').color).toBe('#94a3b8');
  });

  it('marker scale escalates with intensity', () => {
    expect(categoryMeta('td').scale).toBeLessThan(categoryMeta('cat1').scale);
    expect(categoryMeta('cat1').scale).toBeLessThan(categoryMeta('cat5').scale);
  });

  it('every category appears exactly once in the legend with a valid colour + label', () => {
    const categories = CYCLONE_CATEGORY_META.map((m) => m.category);
    expect(new Set(categories).size).toBe(categories.length);
    expect(categories).toHaveLength(8);
    for (const meta of CYCLONE_CATEGORY_META) {
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.color).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});

describe('shortCategoryLabel', () => {
  function storm(partial: Partial<Storm>): Storm {
    return {
      id: 'x',
      name: null,
      basin: null,
      classification: null,
      category: null,
      saffirSimpson: 'other',
      lat: 0,
      lon: 0,
      intensityKt: null,
      pressureMb: null,
      movement: { dir: null, cardinal: null, speedMph: null },
      advisoryTime: null,
      advisoryUrl: null,
      forecastTrack: [],
      cone: null,
      ...partial,
    };
  }

  it('uses the bucket label for tropical/hurricane storms', () => {
    expect(shortCategoryLabel(storm({ saffirSimpson: 'cat4' }))).toBe('Cat 4');
    expect(shortCategoryLabel(storm({ saffirSimpson: 'ts' }))).toBe('TS');
  });

  it('falls back to the raw classification for other-bucket systems', () => {
    expect(shortCategoryLabel(storm({ saffirSimpson: 'other', classification: 'PTC' }))).toBe('PTC');
    expect(shortCategoryLabel(storm({ saffirSimpson: 'other', classification: null }))).toBe('Other');
  });
});

describe('formatters', () => {
  it('formatIntensity', () => {
    expect(formatIntensity(115)).toBe('115 kt');
    expect(formatIntensity(64.6)).toBe('65 kt');
    expect(formatIntensity(null)).toBe('—');
  });

  it('formatPressure', () => {
    expect(formatPressure(938)).toBe('938 mb');
    expect(formatPressure(null)).toBe('—');
  });

  it('formatMovement', () => {
    expect(formatMovement({ dir: 15, cardinal: 'NNE', speedMph: 23 })).toBe('NNE at 23 mph');
    expect(formatMovement({ dir: null, cardinal: null, speedMph: 0 })).toBe('Stationary');
    expect(formatMovement({ dir: null, cardinal: null, speedMph: null })).toBe('—');
    expect(formatMovement({ dir: null, cardinal: 'W', speedMph: null })).toBe('W at —');
  });
});
