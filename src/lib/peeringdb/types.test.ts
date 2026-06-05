import { describe, it, expect } from 'vitest';
import {
  normalizeFacilities,
  facilityConnectivity,
  facilitiesResponseSchema,
  type Facility,
} from './types';

/**
 * Build a `/api/fac` envelope from raw row objects, mirroring the real
 * PeeringDB shape `{ data: [...], meta: {} }`.
 */
function envelope(...rows: Record<string, unknown>[]): unknown {
  return { data: rows, meta: {} };
}

/** A representative real-shaped `/api/fac` row (Equinix Ashburn — fac id 1). */
function realRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1,
    org_id: 2,
    org_name: 'Equinix, Inc.',
    name: 'Equinix DC1-DC15,DC21-DC22 - Ashburn',
    name_long: '',
    aka: '',
    website: 'http://www.equinix.com/',
    clli: 'ASBNVA',
    city: 'Ashburn',
    country: 'US',
    state: 'VA',
    zipcode: '20147-6205',
    net_count: 503,
    ix_count: 8,
    carrier_count: 13,
    region_continent: 'North America',
    status: 'ok',
    latitude: 39.016363,
    longitude: -77.459023,
    ...overrides,
  };
}

// ─── normalizeFacilities — happy path ─────────────────────────────────────────

describe('normalizeFacilities', () => {
  it('normalizes real-shaped /api/fac rows into typed Facilities (extra columns ignored)', () => {
    const out = normalizeFacilities(
      envelope(
        realRow(),
        realRow({
          id: 2,
          org_name: 'Digital Realty',
          name: 'Digital Realty SFO (200 Paul)',
          city: 'San Francisco',
          country: 'US',
          net_count: 44,
          ix_count: 2,
          carrier_count: 2,
          region_continent: 'North America',
          latitude: 37.723407,
          longitude: -122.397923,
        }),
      ),
    );
    expect(out).toHaveLength(2);

    const a = out[0]!;
    expect(a.id).toBe('1'); // numeric id stringified
    expect(a.name).toBe('Equinix DC1-DC15,DC21-DC22 - Ashburn');
    expect(a.city).toBe('Ashburn');
    expect(a.country).toBe('US');
    expect(a.lat).toBeCloseTo(39.016363);
    expect(a.lon).toBeCloseTo(-77.459023);
    expect(a.org).toBe('Equinix, Inc.');
    expect(a.netCount).toBe(503);
    expect(a.ixCount).toBe(8);
    expect(a.carrierCount).toBe(13);
    expect(a.region).toBe('North America');

    const b = out[1]!;
    expect(b.id).toBe('2');
    expect(b.org).toBe('Digital Realty');
    expect(b.city).toBe('San Francisco');
  });

  it('accepts a string id and stringifies it', () => {
    const out = normalizeFacilities(envelope(realRow({ id: '4242' })));
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe('4242');
  });

  // ─── null-coord drop ─────────────────────────────────────────────────────────

  it('drops rows with null latitude or longitude (PeeringDB has many coordinate-less facilities)', () => {
    const out = normalizeFacilities(
      envelope(
        realRow({ id: 10, latitude: null, longitude: -77.4 }), // null lat
        realRow({ id: 11, latitude: 39.0, longitude: null }), // null lon
        realRow({ id: 12, latitude: null, longitude: null }), // both null
        realRow({ id: 13, latitude: 39.0, longitude: -77.4 }), // valid
      ),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe('13');
  });

  it('drops rows with missing (absent) latitude/longitude keys', () => {
    const rowNoLat = realRow({ id: 20 });
    delete rowNoLat.latitude;
    const rowNoLon = realRow({ id: 21 });
    delete rowNoLon.longitude;
    const out = normalizeFacilities(envelope(rowNoLat, rowNoLon, realRow({ id: 22 })));
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe('22');
  });

  it('drops rows with out-of-range or non-finite coordinates', () => {
    const out = normalizeFacilities(
      envelope(
        realRow({ id: 30, latitude: 95, longitude: -77 }), // lat OOR
        realRow({ id: 31, latitude: 39, longitude: 200 }), // lon OOR
        realRow({ id: 32, latitude: -91, longitude: 0 }), // lat OOR
        realRow({ id: 33, latitude: 0, longitude: -181 }), // lon OOR
        realRow({ id: 34, latitude: 39, longitude: -77 }), // valid
      ),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe('34');
  });

  it('accepts boundary coordinates (poles / antimeridian)', () => {
    const out = normalizeFacilities(
      envelope(
        realRow({ id: 40, latitude: -90, longitude: -180 }),
        realRow({ id: 41, latitude: 90, longitude: 180 }),
        realRow({ id: 42, latitude: 0, longitude: 0 }),
      ),
    );
    expect(out).toHaveLength(3);
  });

  // ─── dedupe ──────────────────────────────────────────────────────────────────

  it('deduplicates by id, keeping the first occurrence', () => {
    const out = normalizeFacilities(
      envelope(
        realRow({ id: 7, name: 'First', latitude: 1, longitude: 1 }),
        realRow({ id: 7, name: 'Second (dupe)', latitude: 2, longitude: 2 }),
        realRow({ id: '7', name: 'Third (string dupe)', latitude: 3, longitude: 3 }),
        realRow({ id: 8, name: 'Other', latitude: 4, longitude: 4 }),
      ),
    );
    expect(out).toHaveLength(2);
    expect(out[0]!.id).toBe('7');
    expect(out[0]!.name).toBe('First'); // first wins
    expect(out[1]!.id).toBe('8');
  });

  // ─── field coercion ────────────────────────────────────────────────────────

  it('coerces null / missing / negative / non-integer count fields to non-negative integers', () => {
    const rowMissing = realRow({ id: 50 });
    delete rowMissing.net_count;
    delete rowMissing.ix_count;
    delete rowMissing.carrier_count;
    const out = normalizeFacilities(
      envelope(
        realRow({ id: 51, net_count: null, ix_count: null, carrier_count: null }),
        realRow({ id: 52, net_count: -5, ix_count: -1, carrier_count: -3 }),
        realRow({ id: 53, net_count: 12.9, ix_count: 2.1, carrier_count: 0 }),
        rowMissing,
      ),
    );
    expect(out).toHaveLength(4);
    const byId = Object.fromEntries(out.map((f) => [f.id, f]));
    expect(byId['51']!.netCount).toBe(0);
    expect(byId['51']!.ixCount).toBe(0);
    expect(byId['51']!.carrierCount).toBe(0);
    expect(byId['52']!.netCount).toBe(0); // negative rejected
    expect(byId['53']!.netCount).toBe(12); // truncated
    expect(byId['53']!.ixCount).toBe(2); // truncated
    expect(byId['50']!.netCount).toBe(0); // missing → 0
  });

  it('trims blank string fields to null (name / city / country / org / region)', () => {
    const out = normalizeFacilities(
      envelope(
        realRow({
          id: 60,
          name: '',
          city: '   ',
          country: null,
          org_name: '  ',
          name_long: '',
          region_continent: '',
        }),
      ),
    );
    expect(out).toHaveLength(1);
    const f = out[0]!;
    expect(f.name).toBeNull();
    expect(f.city).toBeNull();
    expect(f.country).toBeNull();
    expect(f.org).toBeNull();
    expect(f.region).toBeNull();
  });

  it('trims surrounding whitespace on populated string fields', () => {
    const out = normalizeFacilities(envelope(realRow({ id: 61, city: '  Ashburn  ', country: ' US ' })));
    expect(out[0]!.city).toBe('Ashburn');
    expect(out[0]!.country).toBe('US');
  });

  it('returns an empty array for an empty data list', () => {
    expect(normalizeFacilities(envelope())).toEqual([]);
  });

  // ─── envelope validation ─────────────────────────────────────────────────────

  it('throws (ZodError) when the { data: [...] } envelope is structurally invalid', () => {
    expect(() => normalizeFacilities({ notData: [] })).toThrow();
    expect(() => normalizeFacilities(null)).toThrow();
    expect(() => normalizeFacilities({ data: 'not-an-array' })).toThrow();
  });

  it('throws when a row is missing the required id field', () => {
    const rowNoId = realRow();
    delete rowNoId.id;
    expect(() => normalizeFacilities(envelope(rowNoId))).toThrow();
  });
});

// ─── facilitiesResponseSchema ─────────────────────────────────────────────────

describe('facilitiesResponseSchema', () => {
  it('parses a minimal valid envelope', () => {
    const parsed = facilitiesResponseSchema.parse({ data: [{ id: 1 }] });
    expect(parsed.data).toHaveLength(1);
  });

  it('tolerates rows with only an id (all other fields optional)', () => {
    expect(() => facilitiesResponseSchema.parse({ data: [{ id: 1 }, { id: '2' }] })).not.toThrow();
  });
});

// ─── facilityConnectivity ─────────────────────────────────────────────────────

describe('facilityConnectivity', () => {
  const base: Facility = {
    id: '1',
    name: 'X',
    city: null,
    country: null,
    lat: 0,
    lon: 0,
    org: null,
    netCount: 0,
    ixCount: 0,
    carrierCount: 0,
    region: null,
  };

  it('sums networks + IXes + carriers', () => {
    expect(facilityConnectivity({ ...base, netCount: 503, ixCount: 8, carrierCount: 13 })).toBe(524);
  });

  it('is zero when a facility has no connectivity', () => {
    expect(facilityConnectivity(base)).toBe(0);
  });

  it('orders a more-connected facility above a less-connected one', () => {
    const big = { ...base, netCount: 500, ixCount: 10, carrierCount: 10 };
    const small = { ...base, netCount: 1, ixCount: 0, carrierCount: 0 };
    expect(facilityConnectivity(big)).toBeGreaterThan(facilityConnectivity(small));
  });
});
