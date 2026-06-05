import { describe, it, expect } from 'vitest';
import {
  parseEonetResponse,
  filterByCategories,
  categoryMeta,
  extractRepresentativePoint,
  type EonetEvent,
} from './types';

// Fixture modeled on a real NASA EONET v3 `/events?status=open` response:
// a tracked typhoon (multi-point geometry), a point wildfire, and a
// polygon-geometry sea-ice event.
const EONET_FIXTURE = {
  title: 'EONET Events',
  events: [
    {
      id: 'EONET_20279',
      title: 'Typhoon Jangmi',
      description: null,
      link: 'https://eonet.gsfc.nasa.gov/api/v3/events/EONET_20279',
      closed: null,
      categories: [{ id: 'severeStorms', title: 'Severe Storms' }],
      sources: [{ id: 'JTWC', url: 'https://www.metoc.navy.mil/jtwc/jtwc.html' }],
      geometry: [
        { magnitudeValue: 35.0, magnitudeUnit: 'kts', date: '2026-05-28T06:00:00Z', type: 'Point', coordinates: [135.9, 13.1] },
        { magnitudeValue: 45.0, magnitudeUnit: 'kts', date: '2026-05-28T18:00:00Z', type: 'Point', coordinates: [134.2, 15.4] },
        { magnitudeValue: 60.0, magnitudeUnit: 'kts', date: '2026-05-29T06:00:00Z', type: 'Point', coordinates: [132.8, 17.9] },
      ],
    },
    {
      id: 'EONET_6789',
      title: 'Dixie Fire, California',
      description: null,
      link: 'https://eonet.gsfc.nasa.gov/api/v3/events/EONET_6789',
      closed: null,
      categories: [{ id: 'wildfires', title: 'Wildfires' }],
      sources: [],
      geometry: [
        { magnitudeValue: null, magnitudeUnit: null, date: '2026-05-30T12:00:00Z', type: 'Point', coordinates: [-121.4, 40.1] },
      ],
    },
    {
      id: 'EONET_5555',
      title: 'Iceberg A-76',
      description: null,
      link: null,
      closed: '2026-05-15T00:00:00Z',
      categories: [{ id: 'seaLakeIce', title: 'Sea and Lake Ice' }],
      sources: [],
      geometry: [
        {
          magnitudeValue: null,
          magnitudeUnit: null,
          date: '2026-05-10T00:00:00Z',
          type: 'Polygon',
          coordinates: [[[-60, -73], [-58, -73], [-58, -75], [-60, -75], [-60, -73]]],
        },
      ],
    },
  ],
};

describe('parseEonetResponse', () => {
  it('parses the fixture into three normalized events', () => {
    const events = parseEonetResponse(EONET_FIXTURE);
    expect(events).toHaveLength(3);
  });

  it('flattens a multi-point storm into a chronological track with current = newest', () => {
    const events = parseEonetResponse(EONET_FIXTURE);
    const storm = events.find((e) => e.id === 'EONET_20279')!;
    expect(storm).toBeDefined();
    expect(storm.track).toHaveLength(3);
    // oldest → newest
    expect(storm.track[0]!.date.getTime()).toBeLessThan(storm.track[2]!.date.getTime());
    // current is the most recent point
    expect(storm.current.lon).toBeCloseTo(132.8);
    expect(storm.current.lat).toBeCloseTo(17.9);
    expect(storm.current.magnitudeValue).toBe(60);
    expect(storm.current.magnitudeUnit).toBe('kts');
    expect(storm.categoryId).toBe('severeStorms');
    expect(storm.closed).toBe(false);
  });

  it('handles a single-point event (no track trail)', () => {
    const events = parseEonetResponse(EONET_FIXTURE);
    const fire = events.find((e) => e.id === 'EONET_6789')!;
    expect(fire.track).toHaveLength(1);
    expect(fire.current.magnitudeValue).toBeNull();
    expect(fire.categoryId).toBe('wildfires');
  });

  it('reduces a polygon geometry to its centroid and marks closed events', () => {
    const events = parseEonetResponse(EONET_FIXTURE);
    const ice = events.find((e) => e.id === 'EONET_5555')!;
    expect(ice.track).toHaveLength(1);
    // centroid of the 5-vertex closed ring
    expect(ice.current.lon).toBeCloseTo(-59.2, 1);
    expect(ice.current.lat).toBeCloseTo(-73.8, 1);
    expect(ice.closed).toBe(true);
  });

  it('drops events whose geometry has no usable coordinates', () => {
    const bad = {
      events: [
        {
          id: 'EONET_BAD',
          title: 'Broken',
          categories: [{ id: 'floods', title: 'Floods' }],
          geometry: [{ date: '2026-05-01T00:00:00Z', type: 'Point', coordinates: [] }],
        },
      ],
    };
    expect(parseEonetResponse(bad)).toHaveLength(0);
  });

  it('throws on a structurally invalid envelope', () => {
    expect(() => parseEonetResponse({ nope: true })).toThrow();
  });
});

describe('extractRepresentativePoint', () => {
  it('returns the coordinate of a Point geometry', () => {
    const pt = extractRepresentativePoint({ date: 'x', type: 'Point', coordinates: [10, 20] });
    expect(pt).toEqual([10, 20]);
  });

  it('returns the centroid of a Polygon outer ring', () => {
    const pt = extractRepresentativePoint({
      date: 'x',
      type: 'Polygon',
      coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10]]],
    });
    expect(pt).not.toBeNull();
    expect(pt![0]).toBeCloseTo(5);
    expect(pt![1]).toBeCloseTo(5);
  });

  it('returns null for malformed coordinates', () => {
    expect(extractRepresentativePoint({ date: 'x', type: 'Point', coordinates: ['a', 'b'] })).toBeNull();
    expect(extractRepresentativePoint({ date: 'x', type: 'Point', coordinates: null })).toBeNull();
  });
});

describe('filterByCategories', () => {
  const events = [
    { id: 'a', categoryId: 'severeStorms' },
    { id: 'b', categoryId: 'wildfires' },
    { id: 'c', categoryId: 'volcanoes' },
  ] as EonetEvent[];

  it('returns everything when nothing is hidden', () => {
    expect(filterByCategories(events, [])).toHaveLength(3);
  });

  it('excludes hidden categories', () => {
    const result = filterByCategories(events, ['wildfires']);
    expect(result.map((e) => e.id)).toEqual(['a', 'c']);
  });

  it('can hide multiple categories', () => {
    expect(filterByCategories(events, ['wildfires', 'volcanoes'])).toHaveLength(1);
  });
});

describe('categoryMeta', () => {
  it('resolves metadata for a known category', () => {
    const meta = categoryMeta('volcanoes');
    expect(meta.label).toBe('Volcanoes');
    expect(meta.emoji).toBeTruthy();
    expect(meta.color).toMatch(/^#/);
  });

  it('falls back to a neutral style for unknown categories, surfacing the id', () => {
    const meta = categoryMeta('manmade');
    expect(meta.label).toBe('manmade');
    expect(meta.color).toMatch(/^#/);
  });
});
