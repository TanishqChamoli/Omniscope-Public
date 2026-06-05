// @vitest-environment node
//
// Tests for proxy/sanctions.mjs (OFAC SDN sanctioned-vessels layer).
//
//   • Pure CSV parsing: parseCsv (quoted fields with embedded commas / escaped
//     quotes / CRLF / trailing newline) and cleanField (the `-0-` empty sentinel).
//   • Pure extraction: extractImo / extractMmsi from free-text REMARKS, including
//     the 7-/9-digit boundary (an 8+ digit run must NOT match a 7-digit IMO).
//   • Pure normalization: normalizeSdnVessels on a representative SDN fixture —
//     the col[2]==='vessel' row filter and the byImo / byMmsi indexes.
//   • Orchestration: never-throw doFetch + serve-stale on error/non-2xx, the 429
//     backoff window, the empty-parse guard, and lazy background-refresh-on-stale.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  parseCsv,
  cleanField,
  extractImo,
  extractMmsi,
  normalizeSdnVessels,
  getSanctionsData,
  refreshSanctionsData,
  isSanctionsCacheStale,
  SANCTIONS_CACHE_TTL_MS,
  __setSanctionsFetcherForTest,
  __resetSanctionsCacheForTest,
} from '../sanctions.mjs';

// A representative slice of the OFAC SDN CSV (NO header row; comma-separated;
// fields quoted; `-0-` = empty). Mixes types so the vessel filter is exercised,
// and includes an embedded comma inside a quoted TONNAGE field ("160,888") so a
// broken parser would shift REMARKS out of column 11 and fail IMO extraction.
const SDN_FIXTURE = [
  '12345,"EXAMPLE PERSON","individual","CUBA","-0-","-0-","-0-","-0-","-0-","-0-","-0-","DOB 01 Jan 1970; nationality Cuba."',
  '15036,"ALBA NAFTOMACH","vessel","RUSSIA-EO13662","-0-","UBNF","Crude Oil Tanker","160,888","-0-","Liberia","-0-","Secondary sanctions risk. Vessel Registration Identification IMO 9229843 (vessel) [RUSSIA-EO13662]."',
  '20001,"SOME ENTITY","-0-","IRAN","-0-","-0-","-0-","-0-","-0-","-0-","-0-","Additional Sanctions Information - Subject to Secondary Sanctions."',
  '30002,"SEA WOLF","vessel","DPRK4","-0-","-0-","Cargo","9,000","-0-","Korea, North","-0-","Identification Number IMO 8675309; Former Name SEA FOX; MMSI 445123456 (vessel)."',
  '40003,"NO IMO SHIP","vessel","SDGT","-0-","-0-","Tanker","-0-","-0-","Panama","-0-","Linked To: SOME ENTITY. (No IMO listed)."',
  '50004,"AIRPLANE ONE","aircraft","CUBA","-0-","CU-T1234","-0-","-0-","-0-","-0-","-0-","Aircraft Manufacture Date 1990."',
  '', // trailing newline → must NOT produce a spurious empty row
].join('\n');

/** Build a successful upstream response for the injected fetcher. */
const ok = (text) => async () => ({ statusCode: 200, headers: {}, text });

beforeEach(() => {
  __resetSanctionsCacheForTest();
});

afterEach(() => {
  __setSanctionsFetcherForTest(null);
  __resetSanctionsCacheForTest();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// parseCsv
// ---------------------------------------------------------------------------

describe('parseCsv', () => {
  it('keeps a comma inside a quoted field as a single column', () => {
    const rows = parseCsv('a,"b,c",d');
    expect(rows).toEqual([['a', 'b,c', 'd']]);
  });

  it('handles escaped double-quotes ("") inside a quoted field', () => {
    const rows = parseCsv('"he said ""hi""",x');
    expect(rows).toEqual([['he said "hi"', 'x']]);
  });

  it('splits CRLF rows and ignores a trailing newline', () => {
    const rows = parseCsv('a,b\r\nc,d\r\n');
    expect(rows).toEqual([['a', 'b'], ['c', 'd']]);
  });

  it('parses the SDN fixture into 6 data rows (no spurious trailing row)', () => {
    const rows = parseCsv(SDN_FIXTURE);
    expect(rows).toHaveLength(6);
    // The quoted "160,888" tonnage must keep REMARKS at column index 11.
    const alba = rows[1];
    expect(alba[2]).toBe('vessel');
    expect(alba[7]).toBe('160,888');
    expect(alba[11]).toMatch(/IMO 9229843/);
  });
});

// ---------------------------------------------------------------------------
// cleanField
// ---------------------------------------------------------------------------

describe('cleanField', () => {
  it('maps the -0- sentinel and empty strings to null', () => {
    expect(cleanField('-0-')).toBeNull();
    expect(cleanField('   ')).toBeNull();
    expect(cleanField('')).toBeNull();
  });

  it('trims and preserves real values', () => {
    expect(cleanField('  RUSSIA-EO13662 ')).toBe('RUSSIA-EO13662');
    expect(cleanField(undefined)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// extractImo / extractMmsi
// ---------------------------------------------------------------------------

describe('extractImo', () => {
  it('extracts the spec-exact "IMO 1234567" form', () => {
    expect(extractImo('Vessel Registration Identification IMO 9229843 (vessel).')).toBe('9229843');
  });

  it('tolerates separators after IMO (colon, hash, "No.")', () => {
    expect(extractImo('IMO: 1234567')).toBe('1234567');
    expect(extractImo('IMO #7654321')).toBe('7654321');
    expect(extractImo('IMO No. 1112223')).toBe('1112223');
  });

  it('does NOT match an 8+ digit run as a 7-digit IMO', () => {
    expect(extractImo('IMO 12345678')).toBeNull();
  });

  it('returns null when there is no IMO number', () => {
    expect(extractImo('Linked To: SOME ENTITY. (No IMO listed).')).toBeNull();
    expect(extractImo('')).toBeNull();
    expect(extractImo(null)).toBeNull();
  });
});

describe('extractMmsi', () => {
  it('extracts a 9-digit MMSI', () => {
    expect(extractMmsi('Former Name SEA FOX; MMSI 445123456 (vessel).')).toBe('445123456');
  });

  it('returns null without an MMSI', () => {
    expect(extractMmsi('Crude Oil Tanker IMO 9229843.')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// normalizeSdnVessels
// ---------------------------------------------------------------------------

describe('normalizeSdnVessels', () => {
  it('keeps only vessel-type rows and builds the byImo / byMmsi indexes', () => {
    const { vessels, byImo, byMmsi } = normalizeSdnVessels(parseCsv(SDN_FIXTURE));

    // 3 of the 6 rows are vessels (individual / entity / aircraft are dropped).
    expect(vessels.map((v) => v.name)).toEqual(['ALBA NAFTOMACH', 'SEA WOLF', 'NO IMO SHIP']);

    const alba = byImo['9229843'];
    expect(alba).toBeDefined();
    expect(alba.name).toBe('ALBA NAFTOMACH');
    expect(alba.program).toBe('RUSSIA-EO13662');
    expect(alba.mmsi).toBeNull();
    expect(alba.raw[0]).toBe('15036'); // raw row preserved for traceability

    const wolf = byImo['8675309'];
    expect(wolf.name).toBe('SEA WOLF');
    expect(wolf.mmsi).toBe('445123456');
    expect(byMmsi['445123456']).toBe(wolf); // same object referenced by both indexes

    // The vessel with no parseable IMO is in the list but not in byImo.
    const noImo = vessels.find((v) => v.name === 'NO IMO SHIP');
    expect(noImo.imo).toBeNull();
    // JS iterates integer-like string keys in ascending NUMERIC order (not
    // insertion order), so compare as a set rather than a fixed sequence.
    expect(new Set(Object.keys(byImo))).toEqual(new Set(['9229843', '8675309']));
    expect(Object.keys(byImo)).toHaveLength(2);
    expect(Object.keys(byMmsi)).toEqual(['445123456']);
  });

  it('is defensive against non-array / malformed input', () => {
    expect(normalizeSdnVessels(null)).toEqual({ vessels: [], byImo: {}, byMmsi: {} });
    expect(normalizeSdnVessels([null, 42, ['x']])).toEqual({ vessels: [], byImo: {}, byMmsi: {} });
  });
});

// ---------------------------------------------------------------------------
// Orchestration (injected fetcher seam)
// ---------------------------------------------------------------------------

describe('sanctions cache orchestration', () => {
  it('serves empty before the first fetch, then the parsed snapshot after refresh', async () => {
    __setSanctionsFetcherForTest(ok(SDN_FIXTURE));

    const before = getSanctionsData();
    expect(before).toEqual({ vessels: [], byImo: {}, byMmsi: {}, fetchedAt: null });

    const result = await refreshSanctionsData();
    expect(result.vessels).toHaveLength(3);
    expect(result.fetchedAt).toBeTypeOf('number');

    const after = getSanctionsData();
    expect(after.vessels).toHaveLength(3);
    expect(after.byImo['9229843'].name).toBe('ALBA NAFTOMACH');
  });

  it('lazy background-refresh: a stale read kicks off a coalesced refresh', async () => {
    let calls = 0;
    __setSanctionsFetcherForTest(async () => {
      calls += 1;
      return { statusCode: 200, headers: {}, text: SDN_FIXTURE };
    });

    // Cold cache is stale → the read triggers a background refresh.
    expect(isSanctionsCacheStale()).toBe(true);
    const snap = getSanctionsData();
    expect(snap.vessels).toEqual([]); // returned synchronously, before the fetch lands
    // refreshSanctionsData coalesces onto the same in-flight background fetch.
    await refreshSanctionsData();
    expect(calls).toBe(1);
    expect(getSanctionsData().vessels).toHaveLength(3);
  });

  it('serve-stale: a later upstream error keeps the last good snapshot', async () => {
    __setSanctionsFetcherForTest(ok(SDN_FIXTURE));
    await refreshSanctionsData();
    expect(getSanctionsData().vessels).toHaveLength(3);

    __setSanctionsFetcherForTest(async () => { throw new Error('ENOTFOUND treasury.gov'); });
    const result = await refreshSanctionsData();
    expect(result.vessels).toHaveLength(3); // unchanged — last good cache
  });

  it('serve-stale on a non-2xx response', async () => {
    __setSanctionsFetcherForTest(ok(SDN_FIXTURE));
    await refreshSanctionsData();
    __setSanctionsFetcherForTest(async () => ({ statusCode: 503, headers: {}, text: 'down' }));
    const result = await refreshSanctionsData();
    expect(result.vessels).toHaveLength(3);
  });

  it('does NOT zero a good cache when a 200 parses to 0 vessels', async () => {
    __setSanctionsFetcherForTest(ok(SDN_FIXTURE));
    await refreshSanctionsData();
    __setSanctionsFetcherForTest(ok('99999,"ONLY PERSON","individual","CUBA","-0-"'));
    const result = await refreshSanctionsData();
    expect(result.vessels).toHaveLength(3); // kept the prior good snapshot
  });

  it('honors a 429 with a backoff window and stops hitting the upstream', async () => {
    let calls = 0;
    __setSanctionsFetcherForTest(async () => {
      calls += 1;
      return { statusCode: 429, headers: { 'retry-after': '30' }, text: '' };
    });

    await refreshSanctionsData(); // 1st attempt → 429, arms backoff
    expect(calls).toBe(1);
    await refreshSanctionsData(); // within backoff → no upstream call
    expect(calls).toBe(1);
    expect(getSanctionsData().vessels).toEqual([]); // still empty, never crashed
  });

  it('isSanctionsCacheStale flips with the 24 h TTL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    __setSanctionsFetcherForTest(ok(SDN_FIXTURE));
    await refreshSanctionsData();
    expect(isSanctionsCacheStale()).toBe(false);

    vi.setSystemTime(1_000_000 + SANCTIONS_CACHE_TTL_MS + 1);
    expect(isSanctionsCacheStale()).toBe(true);
  });
});
