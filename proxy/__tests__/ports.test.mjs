// @vitest-environment node
//
// Tests for proxy/ports.mjs (NGA World Port Index "Seaports" layer).
//
//   • Delimiter detection + delimited parsing: detectDelimiter and
//     parseDelimitedRecords (pipe-delimited WPI rows; a comma inside a field must
//     NOT split when the delimiter is a pipe).
//   • Pure normalization: normalizePortRecord / normalizePorts across the THREE
//     shapes the upstream may serve — pipe-delimited CSV text, a JSON array, and
//     a GeoJSON FeatureCollection ([lon, lat] geometry) — plus the coordinate
//     validity guard (records without a usable lat/lon are dropped).
//   • Orchestration: never-throw doFetch + serve-stale on error/non-2xx, the 429
//     backoff window, the empty-parse guard, and lazy background-refresh-on-stale.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  detectDelimiter,
  parseDelimitedRecords,
  parseCoordinate,
  normalizePortRecord,
  normalizePorts,
  getPortsData,
  refreshPortsData,
  isPortsCacheStale,
  PORTS_CACHE_TTL_MS,
  __setPortsFetcherForTest,
  __resetPortsCacheForTest,
} from '../ports.mjs';

// A representative slice of the WPI in its traditional pipe-delimited form
// (header row + data rows). The "Rotterdam, Europoort" name carries a comma to
// prove a pipe-parse does NOT split on commas; the "Ghost Port" row has blank
// coordinates and MUST be dropped by the coordinate guard.
const WPI_PIPE_FIXTURE = [
  'WORLD_PORT_INDEX_NUMBER|MAIN_PORT_NAME|COUNTRY_CODE|LATITUDE|LONGITUDE|HARBOR_SIZE|HARBOR_TYPE',
  '55430|Singapore|SG|1.26|103.85|L|CN',
  '12345|Rotterdam, Europoort|NL|51.95|4.13|L|CB',
  '99999|Ghost Port|XX|||M|CN',
  '', // trailing blank line → must NOT produce a spurious record
].join('\n');

const WPI_JSON_ARRAY_FIXTURE = JSON.stringify([
  {
    PORT_NUMBER: '100',
    PORT_NAME: 'Hamburg',
    LATITUDE: 53.5,
    LONGITUDE: 9.9,
    HARBOR_SIZE: 'L',
    HARBOR_TYPE: 'CB',
    COUNTRY: 'Germany',
  },
]);

const WPI_GEOJSON_FIXTURE = JSON.stringify({
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: {
        PORT_NUMBER: '200',
        MAIN_PORT_NAME: 'Busan',
        HARBOR_SIZE: 'L',
        HARBOR_TYPE: 'CN',
        COUNTRY_CODE: 'KR',
      },
      // GeoJSON is [lon, lat] — the normalizer must NOT swap them.
      geometry: { type: 'Point', coordinates: [129.04, 35.1] },
    },
  ],
});

// The live NGA MSI "world-port-index" shape: a { ports: [...] } wrapper whose
// coordinates are DMS strings with a hemisphere letter (NOT decimals). The
// southern/western port MUST come out negative.
const WPI_NGA_JSON_FIXTURE = JSON.stringify({
  ports: [
    {
      portNumber: 48430,
      portName: 'Abadan',
      countryCode: 'IR',
      countryName: 'Iran',
      latitude: "30°20'00\"N",
      longitude: "48°17'00\"E",
      harborSize: 'M',
      harborType: 'RN',
    },
    {
      portNumber: 63090,
      portName: 'Admiralty Bay',
      countryCode: 'AQ',
      countryName: 'Antarctica',
      latitude: "62°05'00\"S",
      longitude: "58°25'00\"W",
      harborSize: 'S',
      harborType: 'CN',
    },
  ],
});

/** Build a successful upstream response for the injected fetcher. */
const ok = (text) => async () => ({ statusCode: 200, headers: {}, text });

beforeEach(() => {
  __resetPortsCacheForTest();
});

afterEach(() => {
  __setPortsFetcherForTest(null);
  __resetPortsCacheForTest();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// detectDelimiter
// ---------------------------------------------------------------------------

describe('detectDelimiter', () => {
  it('prefers pipe when present (WPI traditional format)', () => {
    expect(detectDelimiter('A|B|C')).toBe('|');
    expect(detectDelimiter('A|B,with comma|C')).toBe('|');
  });

  it('falls back to comma when there is no pipe', () => {
    expect(detectDelimiter('A,B,C')).toBe(',');
    expect(detectDelimiter('')).toBe(',');
    expect(detectDelimiter(null)).toBe(',');
  });
});

// ---------------------------------------------------------------------------
// parseDelimitedRecords
// ---------------------------------------------------------------------------

describe('parseDelimitedRecords', () => {
  it('maps each pipe-delimited row onto header-keyed objects', () => {
    const recs = parseDelimitedRecords(WPI_PIPE_FIXTURE, '|');
    expect(recs).toHaveLength(3); // header + 3 data rows, trailing blank dropped
    expect(recs[0].MAIN_PORT_NAME).toBe('Singapore');
    expect(recs[0].LATITUDE).toBe('1.26');
    expect(recs[0].COUNTRY_CODE).toBe('SG');
  });

  it('does not split a comma inside a field when delimiter is a pipe', () => {
    const recs = parseDelimitedRecords(WPI_PIPE_FIXTURE, '|');
    expect(recs[1].MAIN_PORT_NAME).toBe('Rotterdam, Europoort');
    expect(recs[1].HARBOR_TYPE).toBe('CB');
  });

  it('returns [] when there is no data row', () => {
    expect(parseDelimitedRecords('ONLY_HEADER|X', '|')).toEqual([]);
    expect(parseDelimitedRecords('', '|')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// parseCoordinate (decimal + DMS, the live NGA shape)
// ---------------------------------------------------------------------------

describe('parseCoordinate', () => {
  it('returns finite numbers and decimal strings as-is', () => {
    expect(parseCoordinate(51.95)).toBe(51.95);
    expect(parseCoordinate('129.04')).toBe(129.04);
    expect(parseCoordinate('-33.87')).toBe(-33.87);
  });

  it('parses N/E DMS strings to positive decimal degrees', () => {
    expect(parseCoordinate("30°20'00\"N")).toBeCloseTo(30.3333, 3);
    expect(parseCoordinate("48°17'00\"E")).toBeCloseTo(48.2833, 3);
  });

  it('parses S/W DMS strings to NEGATIVE decimal degrees', () => {
    expect(parseCoordinate("62°05'00\"S")).toBeCloseTo(-62.0833, 3);
    expect(parseCoordinate("58°25'00\"W")).toBeCloseTo(-58.4167, 3);
  });

  it('returns null for missing / unparseable values', () => {
    expect(parseCoordinate(null)).toBeNull();
    expect(parseCoordinate('')).toBeNull();
    expect(parseCoordinate('   ')).toBeNull();
    expect(parseCoordinate('not a coordinate')).toBeNull();
    expect(parseCoordinate(NaN)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// normalizePortRecord
// ---------------------------------------------------------------------------

describe('normalizePortRecord', () => {
  it('normalizes a delimited record into the canonical port shape', () => {
    const [singapore] = parseDelimitedRecords(WPI_PIPE_FIXTURE, '|');
    expect(normalizePortRecord(singapore, 0)).toEqual({
      id: '55430',
      name: 'Singapore',
      lat: 1.26,
      lon: 103.85,
      harborSize: 'L',
      harborType: 'CN',
      country: 'SG',
    });
  });

  it('drops a record with no usable coordinate', () => {
    const recs = parseDelimitedRecords(WPI_PIPE_FIXTURE, '|');
    const ghost = recs.find((r) => r.MAIN_PORT_NAME === 'Ghost Port');
    expect(normalizePortRecord(ghost, 3)).toBeNull();
  });

  it('rejects out-of-range coordinates', () => {
    expect(normalizePortRecord({ LATITUDE: 200, LONGITUDE: 5 }, 0)).toBeNull();
    expect(normalizePortRecord({ LATITUDE: 5, LONGITUDE: 999 }, 0)).toBeNull();
  });

  it('synthesizes an id when no id-like field is present', () => {
    const p = normalizePortRecord({ PORT_NAME: 'Nameless', LAT: 10, LON: 20 }, 7);
    expect(p.id).toBe('wpi:7');
    expect(p.name).toBe('Nameless');
  });
});

// ---------------------------------------------------------------------------
// normalizePorts — all three upstream shapes
// ---------------------------------------------------------------------------

describe('normalizePorts', () => {
  it('parses pipe-delimited WPI text and drops coordinate-less rows', () => {
    const ports = normalizePorts(WPI_PIPE_FIXTURE);
    expect(ports.map((p) => p.name)).toEqual(['Singapore', 'Rotterdam, Europoort']);
    expect(ports.every((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon))).toBe(true);
  });

  it('parses a JSON array payload', () => {
    const ports = normalizePorts(WPI_JSON_ARRAY_FIXTURE);
    expect(ports).toHaveLength(1);
    expect(ports[0]).toMatchObject({ id: '100', name: 'Hamburg', lat: 53.5, lon: 9.9, country: 'Germany' });
  });

  it('parses a GeoJSON FeatureCollection without swapping lon/lat', () => {
    const ports = normalizePorts(WPI_GEOJSON_FIXTURE);
    expect(ports).toHaveLength(1);
    expect(ports[0]).toMatchObject({ id: '200', name: 'Busan', lat: 35.1, lon: 129.04, country: 'KR' });
  });

  it('parses the live NGA { ports:[...] } JSON with DMS coordinates', () => {
    const ports = normalizePorts(WPI_NGA_JSON_FIXTURE);
    expect(ports).toHaveLength(2);
    expect(ports[0]).toMatchObject({ id: '48430', name: 'Abadan', harborSize: 'M', harborType: 'RN', country: 'IR' });
    expect(ports[0].lat).toBeCloseTo(30.3333, 3);
    expect(ports[0].lon).toBeCloseTo(48.2833, 3);
    // S/W hemisphere must be negative.
    expect(ports[1]).toMatchObject({ id: '63090', name: 'Admiralty Bay' });
    expect(ports[1].lat).toBeCloseTo(-62.0833, 3);
    expect(ports[1].lon).toBeCloseTo(-58.4167, 3);
  });

  it('returns [] for empty / unparseable input', () => {
    expect(normalizePorts('')).toEqual([]);
    expect(normalizePorts(null)).toEqual([]);
    expect(normalizePorts('not,a,known,header\njust,some,text,here')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Orchestration (injected fetcher seam)
// ---------------------------------------------------------------------------

describe('ports cache orchestration', () => {
  it('serves empty before the first fetch, then the parsed snapshot after refresh', async () => {
    __setPortsFetcherForTest(ok(WPI_PIPE_FIXTURE));

    expect(getPortsData()).toEqual({ ports: [], fetchedAt: null });

    const result = await refreshPortsData();
    expect(result.ports).toHaveLength(2);
    expect(result.fetchedAt).toBeTypeOf('number');
    expect(getPortsData().ports.map((p) => p.name)).toEqual(['Singapore', 'Rotterdam, Europoort']);
  });

  it('lazy background-refresh: a stale read kicks off a coalesced refresh', async () => {
    let calls = 0;
    __setPortsFetcherForTest(async () => {
      calls += 1;
      return { statusCode: 200, headers: {}, text: WPI_PIPE_FIXTURE };
    });

    expect(isPortsCacheStale()).toBe(true);
    expect(getPortsData().ports).toEqual([]); // synchronous, before the fetch lands
    await refreshPortsData(); // coalesces onto the same in-flight background fetch
    expect(calls).toBe(1);
    expect(getPortsData().ports).toHaveLength(2);
  });

  it('serve-stale: a later transport error keeps the last good snapshot', async () => {
    __setPortsFetcherForTest(ok(WPI_PIPE_FIXTURE));
    await refreshPortsData();

    __setPortsFetcherForTest(async () => { throw new Error('ENOTFOUND msi.nga.mil'); });
    const result = await refreshPortsData();
    expect(result.ports).toHaveLength(2); // unchanged
  });

  it('serve-stale on a non-2xx (403 from NGA without proxy)', async () => {
    __setPortsFetcherForTest(ok(WPI_PIPE_FIXTURE));
    await refreshPortsData();
    __setPortsFetcherForTest(async () => ({ statusCode: 403, headers: {}, text: 'Forbidden' }));
    const result = await refreshPortsData();
    expect(result.ports).toHaveLength(2);
  });

  it('does NOT zero a good cache when a 200 parses to 0 ports', async () => {
    __setPortsFetcherForTest(ok(WPI_PIPE_FIXTURE));
    await refreshPortsData();
    __setPortsFetcherForTest(ok('HEADER_ONLY|X\n'));
    const result = await refreshPortsData();
    expect(result.ports).toHaveLength(2);
  });

  it('honors a 429 with a backoff window and stops hitting the upstream', async () => {
    let calls = 0;
    __setPortsFetcherForTest(async () => {
      calls += 1;
      return { statusCode: 429, headers: { 'retry-after': '30' }, text: '' };
    });

    await refreshPortsData(); // → 429, arms backoff
    expect(calls).toBe(1);
    await refreshPortsData(); // within backoff → no upstream call
    expect(calls).toBe(1);
    expect(getPortsData().ports).toEqual([]);
  });

  it('isPortsCacheStale flips with the 7-day TTL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    __setPortsFetcherForTest(ok(WPI_PIPE_FIXTURE));
    await refreshPortsData();
    expect(isPortsCacheStale()).toBe(false);

    vi.setSystemTime(2_000_000 + PORTS_CACHE_TTL_MS + 1);
    expect(isPortsCacheStale()).toBe(true);
  });
});
