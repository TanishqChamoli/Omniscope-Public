// @vitest-environment node
//
// Tests for the OpenAIP restricted/special-use airspace source module
// (proxy/airspace.mjs):
//
//   • normalizeAltLimit — the OpenAIP vertical-limit (numeric enum) → labelled
//     { value, unit, referenceDatum, label } transform (FL / GND / ft-MSL).
//   • normalizeGeometry — Polygon pass-through + non-Polygon / empty rejection.
//   • normalizeAirspace / normalizeAirspaces — the OpenAIP item → compact-shape
//     transform, exercised with REAL-shaped fixtures (numeric type/icaoClass
//     enums, _id, nested limits, GeoJSON Polygon), incl. dedup + drop-on-no-id /
//     drop-on-no-polygon. NO mocks, NO network.
//   • KEY-GATING: with OPENAIP_API_KEY ABSENT, refreshAirspaceData() makes NO
//     upstream call and serves { airspaces: [], fetchedAt: null }.
//   • Cache state machine (injected page-fetcher): successful multi-page fetch
//     populates the shared cache; a later failure SERVES STALE (last good cache).
//   • createAirspaceCollector — registration metadata + 24-h cadence invariant.

import { describe, expect, it, beforeEach, afterEach } from 'vitest';

import {
  normalizeAltLimit,
  normalizeGeometry,
  normalizeAirspace,
  normalizeAirspaces,
  getAirspaceData,
  refreshAirspaceData,
  isAirspaceCacheStale,
  createAirspaceCollector,
  AIRSPACE_COLLECTOR_NAME,
  AIRSPACE_CACHE_TTL_MS,
  OPENAIP_AIRSPACES_URL,
  __setAirspaceFetcherForTest,
  __resetAirspaceCacheForTest,
} from '../../airspace.mjs';
import { getCollectorState } from '../registry.mjs';

// ---------------------------------------------------------------------------
// Real-shaped OpenAIP Core API airspace fixtures (numeric enum codes)
// ---------------------------------------------------------------------------

const POLY = (lon, lat) => ({
  type: 'Polygon',
  coordinates: [[[lon, lat], [lon + 0.5, lat], [lon + 0.5, lat + 0.5], [lon, lat + 0.5], [lon, lat]]],
});

/** A US restricted area: type 1 (Restricted), icaoClass 8 (SUA), GND→FL195. */
const RAW_RESTRICTED = {
  _id: '5e6c7d2f3a1b2c0011223344',
  name: 'R-2508 COMPLEX',
  type: 1, // Restricted
  icaoClass: 8, // SUA / Special-Use
  country: 'US',
  lowerLimit: { value: 0, unit: 1, referenceDatum: 0 }, // GND
  upperLimit: { value: 195, unit: 6, referenceDatum: 2 }, // FL195
  geometry: POLY(-117.8, 35.0),
};

/** A prohibited area with an ft-MSL ceiling: type 3 (Prohibited). */
const RAW_PROHIBITED = {
  _id: 'p56000000000000000000001',
  name: 'P-56 WASHINGTON DC',
  type: 3, // Prohibited
  icaoClass: 8,
  country: 'US',
  lowerLimit: { value: 0, unit: 1, referenceDatum: 0 }, // GND
  upperLimit: { value: 18000, unit: 1, referenceDatum: 1 }, // 18000 ft MSL
  geometry: POLY(-77.05, 38.88),
};

/** Unknown type code + no class + no limits → 'Other', null class, null alts. */
const RAW_UNKNOWN = {
  _id: 'x000000000000000000000002',
  name: 'MYSTERY ZONE',
  type: 99, // not in the label table → 'Other'
  geometry: POLY(10.0, 50.0),
};

/** No _id → undrawable identity → MUST be dropped. */
const RAW_NO_ID = { name: 'No Id', type: 1, geometry: POLY(0, 0) };

/** No polygon → cannot render → MUST be dropped. */
const RAW_NO_GEOM = { _id: 'nogeom-0003', name: 'No Geom', type: 1, geometry: null };

// ---------------------------------------------------------------------------
// normalizeAltLimit
// ---------------------------------------------------------------------------

describe('normalizeAltLimit', () => {
  it('labels a flight level (unit 6) as FL<value>', () => {
    expect(normalizeAltLimit({ value: 195, unit: 6, referenceDatum: 2 })).toEqual({
      value: 195,
      unit: 'FL',
      referenceDatum: 'STD',
      label: 'FL195',
    });
  });

  it('labels a ground/surface limit (value 0, datum GND) as GND', () => {
    expect(normalizeAltLimit({ value: 0, unit: 1, referenceDatum: 0 })).toEqual({
      value: 0,
      unit: 'ft',
      referenceDatum: 'GND',
      label: 'GND',
    });
  });

  it('labels a feet-MSL limit as "<value> ft MSL"', () => {
    expect(normalizeAltLimit({ value: 18000, unit: 1, referenceDatum: 1 })).toEqual({
      value: 18000,
      unit: 'ft',
      referenceDatum: 'MSL',
      label: '18000 ft MSL',
    });
  });

  it('returns null for absent / non-finite values', () => {
    expect(normalizeAltLimit(null)).toBeNull();
    expect(normalizeAltLimit(undefined)).toBeNull();
    expect(normalizeAltLimit({})).toBeNull();
    expect(normalizeAltLimit({ value: 'NaN', unit: 1 })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// normalizeGeometry
// ---------------------------------------------------------------------------

describe('normalizeGeometry', () => {
  it('passes a valid Polygon through unchanged', () => {
    const g = POLY(0, 0);
    expect(normalizeGeometry(g)).toBe(g);
  });

  it('rejects non-Polygon geometries', () => {
    expect(normalizeGeometry({ type: 'Point', coordinates: [0, 0] })).toBeNull();
    expect(normalizeGeometry({ type: 'LineString', coordinates: [[0, 0], [1, 1]] })).toBeNull();
  });

  it('rejects empty / malformed coordinate arrays and non-objects', () => {
    expect(normalizeGeometry({ type: 'Polygon', coordinates: [] })).toBeNull();
    expect(normalizeGeometry({ type: 'Polygon', coordinates: [[]] })).toBeNull();
    expect(normalizeGeometry(null)).toBeNull();
    expect(normalizeGeometry('nope')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// normalizeAirspace — single OpenAIP item → compact shape
// ---------------------------------------------------------------------------

describe('normalizeAirspace', () => {
  it('maps a full restricted airspace (numeric enums → labels)', () => {
    expect(normalizeAirspace(RAW_RESTRICTED)).toEqual({
      id: '5e6c7d2f3a1b2c0011223344',
      name: 'R-2508 COMPLEX',
      type: 'Restricted',
      typeCode: 1,
      class: 'SUA',
      icaoClass: 8,
      lowerAlt: { value: 0, unit: 'ft', referenceDatum: 'GND', label: 'GND' },
      upperAlt: { value: 195, unit: 'FL', referenceDatum: 'STD', label: 'FL195' },
      country: 'US',
      geometry: RAW_RESTRICTED.geometry,
    });
  });

  it('maps a prohibited airspace with a ft-MSL ceiling', () => {
    const n = normalizeAirspace(RAW_PROHIBITED);
    expect(n.type).toBe('Prohibited');
    expect(n.typeCode).toBe(3);
    expect(n.upperAlt.label).toBe('18000 ft MSL');
    expect(n.lowerAlt.label).toBe('GND');
  });

  it('maps an unknown type to "Other" and tolerates missing class/limits', () => {
    const n = normalizeAirspace(RAW_UNKNOWN);
    expect(n.type).toBe('Other');
    expect(n.typeCode).toBe(99);
    expect(n.class).toBeNull();
    expect(n.icaoClass).toBeNull();
    expect(n.lowerAlt).toBeNull();
    expect(n.upperAlt).toBeNull();
    expect(n.country).toBeNull();
    expect(n.geometry).toBe(RAW_UNKNOWN.geometry);
  });

  it('drops an airspace with no id (returns null)', () => {
    expect(normalizeAirspace(RAW_NO_ID)).toBeNull();
  });

  it('drops an airspace with no usable polygon (returns null)', () => {
    expect(normalizeAirspace(RAW_NO_GEOM)).toBeNull();
  });

  it('returns null for non-object input', () => {
    expect(normalizeAirspace(null)).toBeNull();
    expect(normalizeAirspace('nope')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// normalizeAirspaces — payload → deduped array
// ---------------------------------------------------------------------------

describe('normalizeAirspaces', () => {
  it('normalizes a bare array, dropping no-id / no-polygon entries', () => {
    const out = normalizeAirspaces([RAW_RESTRICTED, RAW_NO_ID, RAW_NO_GEOM, RAW_PROHIBITED]);
    expect(out.map((a) => a.id)).toEqual([
      '5e6c7d2f3a1b2c0011223344',
      'p56000000000000000000001',
    ]);
  });

  it('accepts the paginated { items: [...] } response shape', () => {
    const out = normalizeAirspaces({ items: [RAW_RESTRICTED, RAW_PROHIBITED] });
    expect(out).toHaveLength(2);
  });

  it('dedupes by id (first occurrence wins)', () => {
    const dup = { ...RAW_RESTRICTED, name: 'STALE DUP' };
    const out = normalizeAirspaces([RAW_RESTRICTED, dup]);
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('R-2508 COMPLEX');
  });

  it('returns [] for null / shapeless payloads', () => {
    expect(normalizeAirspaces(null)).toEqual([]);
    expect(normalizeAirspaces(undefined)).toEqual([]);
    expect(normalizeAirspaces({ detail: 'whoops' })).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Key-gating + cache state machine (injected page-fetcher; no network)
// ---------------------------------------------------------------------------

describe('refreshAirspaceData / getAirspaceData — key-gating + cache', () => {
  const SAVED_KEY = process.env.OPENAIP_API_KEY;

  beforeEach(() => __resetAirspaceCacheForTest());
  afterEach(() => {
    __setAirspaceFetcherForTest(null);
    __resetAirspaceCacheForTest();
    if (SAVED_KEY === undefined) delete process.env.OPENAIP_API_KEY;
    else process.env.OPENAIP_API_KEY = SAVED_KEY;
  });

  /** A page-fetcher returning `{ statusCode, text }` (text = JSON string). */
  function makeFetcher(pages) {
    const calls = { count: 0, urls: [], keys: [] };
    const fn = async (url, key) => {
      calls.count++;
      calls.urls.push(url);
      calls.keys.push(key);
      // page is 1-indexed in the URL; map to a 0-indexed fixture page.
      const m = /[?&]page=(\d+)/.exec(url);
      const pageNum = m ? parseInt(m[1], 10) : 1;
      const body = pages[pageNum - 1] ?? { items: [], nextPage: null };
      return { statusCode: 200, text: JSON.stringify(body) };
    };
    return { fn, calls };
  }

  it('starts empty: getAirspaceData() is { airspaces: [], fetchedAt: null }', () => {
    expect(getAirspaceData()).toEqual({ airspaces: [], fetchedAt: null });
    expect(isAirspaceCacheStale()).toBe(true);
  });

  it('KEY ABSENT → no upstream call, serves { airspaces: [], fetchedAt: null }', async () => {
    delete process.env.OPENAIP_API_KEY;
    const { fn, calls } = makeFetcher([{ items: [RAW_RESTRICTED], nextPage: null }]);
    __setAirspaceFetcherForTest(fn);

    const result = await refreshAirspaceData();
    expect(result).toEqual({ airspaces: [], fetchedAt: null });
    expect(getAirspaceData()).toEqual({ airspaces: [], fetchedAt: null });
    expect(calls.count).toBe(0); // upstream NEVER touched without a key
  });

  it('KEY PRESENT → fetches, normalizes, and populates the shared cache', async () => {
    process.env.OPENAIP_API_KEY = 'test-key-123';
    const { fn, calls } = makeFetcher([
      { items: [RAW_RESTRICTED, RAW_PROHIBITED], nextPage: null },
    ]);
    __setAirspaceFetcherForTest(fn);

    const result = await refreshAirspaceData();
    expect(result.airspaces.map((a) => a.id)).toEqual([
      '5e6c7d2f3a1b2c0011223344',
      'p56000000000000000000001',
    ]);
    expect(typeof result.fetchedAt).toBe('number');
    expect(getAirspaceData()).toBe(result); // the route reads this very snapshot
    expect(isAirspaceCacheStale()).toBe(false);
    // The API key is forwarded to the fetcher.
    expect(calls.keys[0]).toBe('test-key-123');
  });

  it('walks all pages until nextPage is exhausted', async () => {
    process.env.OPENAIP_API_KEY = 'test-key-123';
    const { fn, calls } = makeFetcher([
      { items: [RAW_RESTRICTED], nextPage: 2 },
      { items: [RAW_PROHIBITED], nextPage: null },
    ]);
    __setAirspaceFetcherForTest(fn);

    const result = await refreshAirspaceData();
    expect(calls.count).toBe(2); // two pages walked
    expect(result.airspaces.map((a) => a.id)).toEqual([
      '5e6c7d2f3a1b2c0011223344',
      'p56000000000000000000001',
    ]);
  });

  it('serves the LAST GOOD cache when a later refresh fails (serve-stale)', async () => {
    process.env.OPENAIP_API_KEY = 'test-key-123';
    // 1. Prime with a good fetch.
    __setAirspaceFetcherForTest(
      makeFetcher([{ items: [RAW_RESTRICTED], nextPage: null }]).fn,
    );
    const primed = await refreshAirspaceData();
    expect(primed.airspaces).toHaveLength(1);
    const goodFetchedAt = primed.fetchedAt;

    // 2. A transport error must NOT clobber the good cache.
    __setAirspaceFetcherForTest(async () => {
      throw new Error('ECONNRESET');
    });
    const afterError = await refreshAirspaceData();
    expect(afterError.airspaces).toHaveLength(1);
    expect(afterError.fetchedAt).toBe(goodFetchedAt); // unchanged → stale served

    // 3. A non-2xx must also serve stale.
    __setAirspaceFetcherForTest(async () => ({ statusCode: 503, text: '' }));
    const after503 = await refreshAirspaceData();
    expect(after503.airspaces).toHaveLength(1);
    expect(after503.fetchedAt).toBe(goodFetchedAt);
  });
});

// ---------------------------------------------------------------------------
// createAirspaceCollector — registration + cadence invariants
// ---------------------------------------------------------------------------

describe('createAirspaceCollector — registration + cadence', () => {
  it('registers under the expected name with the 24-hour interval', () => {
    const handle = createAirspaceCollector();
    expect(typeof handle.stop).toBe('function');
    const state = getCollectorState(AIRSPACE_COLLECTOR_NAME);
    expect(state).not.toBeNull();
    expect(state.name).toBe(AIRSPACE_COLLECTOR_NAME);
    expect(state.intervalMs).toBe(AIRSPACE_CACHE_TTL_MS);
    expect(state.enabled).toBe(true);
    expect(state.running).toBe(false); // not started until startAllCollectors()
  });

  it('uses a 24-h cadence (static dataset) and targets the OpenAIP Core API', () => {
    expect(AIRSPACE_CACHE_TTL_MS).toBe(24 * 60 * 60 * 1000);
    expect(OPENAIP_AIRSPACES_URL).toBe('https://api.core.openaip.net/api/airspaces');
  });
});
