// @vitest-environment node
/**
 * Unit tests for the Nominatim places client (src/lib/search/nominatim.ts).
 *
 * The pure {@link normalizeNominatim} mapper is exercised against a realistic
 * response fixture (London + Paris, with bounding boxes) plus a battery of
 * malformed rows to prove it's defensive. {@link searchPlaces} is tested with a
 * stubbed global `fetch` to verify the min-length short-circuit, the request URL
 * shape, and the fail-safe `[]` behavior on non-OK responses and thrown errors.
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  normalizeNominatim,
  searchPlaces,
  MIN_PLACE_QUERY_LENGTH,
  type NominatimRawResult,
} from '../nominatim';

/** A realistic two-result Nominatim `format=json` response fixture. */
const NOMINATIM_FIXTURE: NominatimRawResult[] = [
  {
    place_id: 338007618,
    display_name: 'London, Greater London, England, United Kingdom',
    name: 'London',
    lat: '51.5074456',
    lon: '-0.1277653',
    boundingbox: ['51.2867602', '51.6918741', '-0.5103751', '0.3340155'],
  },
  {
    place_id: 282235101,
    display_name: 'Paris, Ile-de-France, Metropolitan France, France',
    name: 'Paris',
    lat: '48.8588897',
    lon: '2.3200410',
    boundingbox: ['48.8155755', '48.9021560', '2.2241220', '2.4697602'],
  },
];

describe('normalizeNominatim — happy path fixture', () => {
  it('maps each row to a clean PlaceResult', () => {
    const out = normalizeNominatim(NOMINATIM_FIXTURE);
    expect(out).toHaveLength(2);

    const [london, paris] = out;
    expect(london).toEqual({
      kind: 'place',
      id: '338007618',
      label: 'London, Greater London, England, United Kingdom',
      lat: 51.5074456,
      lon: -0.1277653,
      bbox: [51.2867602, 51.6918741, -0.5103751, 0.3340155],
    });
    expect(paris!.label).toBe('Paris, Ile-de-France, Metropolitan France, France');
    expect(paris!.lat).toBeCloseTo(48.8588897, 5);
  });

  it('preserves the [south, north, west, east] bbox ordering as numbers', () => {
    const [london] = normalizeNominatim(NOMINATIM_FIXTURE);
    const [south, north, west, east] = london!.bbox!;
    expect(south).toBeLessThan(north);
    expect(west).toBeLessThan(east);
  });
});

describe('normalizeNominatim — defensive against bad input', () => {
  it('returns [] for non-array input', () => {
    expect(normalizeNominatim(null)).toEqual([]);
    expect(normalizeNominatim(undefined)).toEqual([]);
    expect(normalizeNominatim({})).toEqual([]);
    expect(normalizeNominatim('nope')).toEqual([]);
  });

  it('skips rows with missing or non-numeric coordinates', () => {
    const out = normalizeNominatim([
      { display_name: 'No coords' },
      { display_name: 'Bad lat', lat: 'abc', lon: '10' },
      { display_name: 'Good', lat: '10', lon: '20' },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.label).toBe('Good');
  });

  it('skips rows with out-of-range coordinates', () => {
    const out = normalizeNominatim([
      { display_name: 'Lat too high', lat: '120', lon: '0' },
      { display_name: 'Lon too low', lat: '0', lon: '-999' },
    ]);
    expect(out).toEqual([]);
  });

  it('skips rows with no display label', () => {
    const out = normalizeNominatim([{ lat: '10', lon: '20' }]);
    expect(out).toEqual([]);
  });

  it('falls back to name when display_name is absent', () => {
    const out = normalizeNominatim([{ name: 'Atlantis', lat: '0', lon: '0' }]);
    expect(out[0]!.label).toBe('Atlantis');
  });

  it('omits bbox when the bounding box is malformed', () => {
    const out = normalizeNominatim([
      {
        display_name: 'NoBox',
        lat: '10',
        lon: '20',
        boundingbox: ['a', 'b', 'c', 'd'],
      },
    ]);
    expect(out[0]!.bbox).toBeUndefined();
  });

  it('accepts numeric (non-string) lat/lon', () => {
    const out = normalizeNominatim([{ display_name: 'NumCoords', lat: 12.5, lon: -7.25 }]);
    expect(out[0]).toMatchObject({ lat: 12.5, lon: -7.25 });
  });

  it('derives a lat,lon id when place_id is missing', () => {
    const out = normalizeNominatim([{ display_name: 'NoId', lat: '1.5', lon: '2.5' }]);
    expect(out[0]!.id).toBe('1.5,2.5');
  });
});

describe('searchPlaces — request behavior & fail-safety', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it(`returns [] without fetching for queries shorter than ${MIN_PLACE_QUERY_LENGTH} chars`, async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    await expect(searchPlaces('lo')).resolves.toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('requests the Nominatim search endpoint with format/limit/q params', async () => {
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      json: async () => NOMINATIM_FIXTURE,
    })) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchSpy);

    const out = await searchPlaces('London', undefined, 5);
    expect(out).toHaveLength(2);

    const calledUrl = (fetchSpy as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0] as string;
    expect(calledUrl).toContain('nominatim.openstreetmap.org/search');
    expect(calledUrl).toContain('format=json');
    expect(calledUrl).toContain('limit=5');
    expect(calledUrl).toContain('q=London');
  });

  it('returns [] on a non-OK HTTP response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 429, json: async () => [] })) as unknown as typeof fetch,
    );
    await expect(searchPlaces('London')).resolves.toEqual([]);
  });

  it('returns [] when fetch throws (network error / abort)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }) as unknown as typeof fetch,
    );
    await expect(searchPlaces('London')).resolves.toEqual([]);
  });
});
