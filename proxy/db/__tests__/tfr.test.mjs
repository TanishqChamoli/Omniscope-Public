// @vitest-environment node
//
// Tests for the FAA TFR (Temporary Flight Restrictions) source module
// (proxy/tfr.mjs) + the pure TFR query helpers (proxy/db/queries.mjs):
//
//   • parseTfrDates — the pure date-prose extractor (range / one-day / UTC
//     suffix / no-year / empty), proving the UTC-day projection and the
//     END-of-final-day expire instant.
//   • deriveTfrName — the leading-label slice (before the weekday/date prose).
//   • normalizeTfrEntry / normalizeTfrList — the FAA-list → tfr_events transform,
//     exercised with REAL-shaped lowercase fixtures captured from the live feed
//     (+ the legacy uppercase variant, dedup, and drop-on-no-notam_id). NO mocks.
//   • isTfrActiveAt — THE window-active filter (the SQL `effective_ts <= t AND
//     expire_ts >= t` predicate, mirrored purely for offline testing), including
//     its inclusive boundaries and NULL-bound semantics.
//   • tfrRowToWire — the DB-row → wire-shape map (pg Date columns → epoch ms).
//   • createTfrCollector — registration metadata + ~15-min cadence invariant.

import { describe, expect, it, afterEach } from 'vitest';

import {
  parseTfrDates,
  deriveTfrName,
  normalizeTfrEntry,
  normalizeTfrList,
  createTfrCollector,
  enrichWithGeometry,
  TFR_COLLECTOR_NAME,
  TFR_POLL_INTERVAL_MS,
  FAA_TFR_URL,
  __setTfrDetailFetcherForTest,
  __resetTfrGeometryCacheForTest,
} from '../../tfr.mjs';
import { isTfrActiveAt, tfrRowToWire } from '../queries.mjs';
import { getCollectorState } from '../registry.mjs';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Real-shaped FAA exportTfrList fixtures (lowercase keys, prose-only window)
// ---------------------------------------------------------------------------

/** A multi-day SECURITY TFR (the canonical live shape — range window). */
const RAW_SECURITY_RANGE = {
  notam_id: '6/4811',
  type: 'SECURITY',
  facility: 'ZUA',
  state: 'GU',
  description:
    'NORTHWEST FIELD, GU, Tuesday, June 2, 2026 through Thursday, July 2, 2026 Local',
  creation_date: '06/01/2026',
};

/** A one-day VIP TFR (single date, no "through"). */
const RAW_VIP_ONEDAY = {
  notam_id: '6/2055',
  type: 'VIP',
  facility: 'ZNY',
  state: 'NJ',
  description: 'Harrison, NJ, Sunday, June 7, 2026 Local',
  creation_date: '06/01/2026',
};

/** A HAZARDS TFR whose window is a same-day range (start === end day). */
const RAW_HAZARDS_SAMEDAY = {
  notam_id: '6/3001',
  type: 'HAZARDS',
  facility: 'ZOB',
  state: 'OH',
  description:
    'Columbus, OH, Thursday, June 4, 2026 through Thursday, June 4, 2026 UTC',
  creation_date: '06/01/2026',
};

/** Legacy uppercase-keyed variant — the normalizer must accept it too. */
const RAW_UPPERCASE = {
  NOTAM_ID: '6/9999',
  TYPE: 'SPORTING',
  DESCRIPTION: 'Some Stadium, TX, Saturday, June 6, 2026 Local',
};

/** No notam_id → undedupable → MUST be dropped by the normalizer. */
const RAW_NO_ID = {
  type: 'SECURITY',
  description: 'Anonymous Place, Monday, June 8, 2026 Local',
};

// ---------------------------------------------------------------------------
// parseTfrDates
// ---------------------------------------------------------------------------

describe('parseTfrDates', () => {
  it('parses a "through" range to UTC-midnight start + END-of-final-day expire', () => {
    const { effective_ts, expire_ts } = parseTfrDates(RAW_SECURITY_RANGE.description);
    expect(effective_ts).toBe(Date.UTC(2026, 5, 2)); // June 2 2026 00:00:00 UTC
    expect(expire_ts).toBe(Date.UTC(2026, 6, 2) + ONE_DAY_MS - 1); // July 2 2026 23:59:59.999
    expect(expire_ts).toBeGreaterThan(effective_ts);
  });

  it('parses a one-day TFR (single date) — active for the whole calendar day', () => {
    const { effective_ts, expire_ts } = parseTfrDates(RAW_VIP_ONEDAY.description);
    expect(effective_ts).toBe(Date.UTC(2026, 5, 7)); // June 7 2026 00:00:00 UTC
    expect(expire_ts).toBe(Date.UTC(2026, 5, 7) + ONE_DAY_MS - 1); // June 7 end-of-day
    // The window spans exactly one calendar day minus a millisecond.
    expect(expire_ts - effective_ts).toBe(ONE_DAY_MS - 1);
  });

  it('parses a same-day range (start day === end day)', () => {
    const { effective_ts, expire_ts } = parseTfrDates(RAW_HAZARDS_SAMEDAY.description);
    expect(effective_ts).toBe(Date.UTC(2026, 5, 4));
    expect(expire_ts).toBe(Date.UTC(2026, 5, 4) + ONE_DAY_MS - 1);
  });

  it('parses dates regardless of the trailing Local|UTC qualifier', () => {
    const local = parseTfrDates('X, Tuesday, June 3, 2026 Local');
    const utc = parseTfrDates('X, Tuesday, June 3, 2026 UTC');
    expect(local.effective_ts).toBe(Date.UTC(2026, 5, 3));
    expect(utc.effective_ts).toBe(Date.UTC(2026, 5, 3));
  });

  it('returns { null, null } for empty / non-string / date-less prose', () => {
    expect(parseTfrDates('')).toEqual({ effective_ts: null, expire_ts: null });
    expect(parseTfrDates('   ')).toEqual({ effective_ts: null, expire_ts: null });
    expect(parseTfrDates(null)).toEqual({ effective_ts: null, expire_ts: null });
    expect(parseTfrDates(undefined)).toEqual({ effective_ts: null, expire_ts: null });
    expect(parseTfrDates('No dates here at all')).toEqual({
      effective_ts: null,
      expire_ts: null,
    });
  });
});

// ---------------------------------------------------------------------------
// deriveTfrName
// ---------------------------------------------------------------------------

describe('deriveTfrName', () => {
  it('takes the label BEFORE the weekday/date prose', () => {
    expect(deriveTfrName(RAW_SECURITY_RANGE.description)).toBe('NORTHWEST FIELD, GU');
    expect(deriveTfrName(RAW_VIP_ONEDAY.description)).toBe('Harrison, NJ');
  });

  it('falls back to the whole trimmed string when no date prose is present', () => {
    expect(deriveTfrName('R-2508 COMPLEX')).toBe('R-2508 COMPLEX');
  });

  it('returns null for empty / non-string input', () => {
    expect(deriveTfrName('')).toBeNull();
    expect(deriveTfrName(null)).toBeNull();
    expect(deriveTfrName(undefined)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// normalizeTfrEntry — single FAA entry → tfr_events record
// ---------------------------------------------------------------------------

describe('normalizeTfrEntry', () => {
  it('maps a full lowercase FAA entry to the compact record (geometry null)', () => {
    expect(normalizeTfrEntry(RAW_SECURITY_RANGE)).toEqual({
      notam_id: '6/4811',
      name: 'NORTHWEST FIELD, GU',
      type: 'SECURITY',
      geometry: null, // list endpoint carries no coordinates
      effective_ts: Date.UTC(2026, 5, 2),
      expire_ts: Date.UTC(2026, 6, 2) + ONE_DAY_MS - 1,
      raw: RAW_SECURITY_RANGE,
    });
  });

  it('accepts the legacy UPPERCASE key variant', () => {
    const n = normalizeTfrEntry(RAW_UPPERCASE);
    expect(n).not.toBeNull();
    expect(n.notam_id).toBe('6/9999');
    expect(n.type).toBe('SPORTING');
    expect(n.name).toBe('Some Stadium, TX');
    expect(n.effective_ts).toBe(Date.UTC(2026, 5, 6));
  });

  it('falls back to the notam_id when no name can be derived', () => {
    const n = normalizeTfrEntry({ notam_id: '6/0001', description: '' });
    expect(n.name).toBe('6/0001');
    expect(n.effective_ts).toBeNull();
    expect(n.expire_ts).toBeNull();
  });

  it('drops an entry with no notam_id (returns null)', () => {
    expect(normalizeTfrEntry(RAW_NO_ID)).toBeNull();
  });

  it('returns null for non-object input', () => {
    expect(normalizeTfrEntry(null)).toBeNull();
    expect(normalizeTfrEntry(undefined)).toBeNull();
    expect(normalizeTfrEntry('nope')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// normalizeTfrList — full payload → deduped record array
// ---------------------------------------------------------------------------

describe('normalizeTfrList', () => {
  it('normalizes a bare array, dropping entries without a notam_id', () => {
    const out = normalizeTfrList([RAW_SECURITY_RANGE, RAW_NO_ID, RAW_VIP_ONEDAY]);
    expect(out.map((t) => t.notam_id)).toEqual(['6/4811', '6/2055']);
  });

  it('dedupes by notam_id (first occurrence wins)', () => {
    const dup = { ...RAW_SECURITY_RANGE, type: 'STALE-DUPLICATE' };
    const out = normalizeTfrList([RAW_SECURITY_RANGE, dup, RAW_VIP_ONEDAY]);
    expect(out).toHaveLength(2);
    expect(out.find((t) => t.notam_id === '6/4811').type).toBe('SECURITY');
  });

  it('accepts the { tfrList: [...] } envelope shape', () => {
    const out = normalizeTfrList({ tfrList: [RAW_SECURITY_RANGE, RAW_VIP_ONEDAY] });
    expect(out.map((t) => t.notam_id)).toEqual(['6/4811', '6/2055']);
  });

  it('returns [] for null / shapeless payloads', () => {
    expect(normalizeTfrList(null)).toEqual([]);
    expect(normalizeTfrList(undefined)).toEqual([]);
    expect(normalizeTfrList({ detail: 'whoops' })).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// isTfrActiveAt — THE window-active filter (mirrors the SQL window predicate)
// ---------------------------------------------------------------------------

describe('isTfrActiveAt — window-active filter', () => {
  // A row whose window is [June 2 00:00, July 2 23:59:59.999] UTC.
  const ROW = {
    effective_ts: Date.UTC(2026, 5, 2),
    expire_ts: Date.UTC(2026, 6, 2) + ONE_DAY_MS - 1,
  };

  it('is active at an instant strictly inside the window', () => {
    expect(isTfrActiveAt(ROW, Date.UTC(2026, 5, 15))).toBe(true);
  });

  it('is INACTIVE before the effective instant', () => {
    expect(isTfrActiveAt(ROW, Date.UTC(2026, 5, 2) - 1)).toBe(false);
  });

  it('is INACTIVE after the expire instant', () => {
    expect(isTfrActiveAt(ROW, ROW.expire_ts + 1)).toBe(false);
  });

  it('has INCLUSIVE boundaries (active exactly at effective and expire)', () => {
    expect(isTfrActiveAt(ROW, ROW.effective_ts)).toBe(true);
    expect(isTfrActiveAt(ROW, ROW.expire_ts)).toBe(true);
  });

  it('treats a row missing either bound as NOT active', () => {
    const t = Date.UTC(2026, 5, 15);
    expect(isTfrActiveAt({ effective_ts: null, expire_ts: ROW.expire_ts }, t)).toBe(false);
    expect(isTfrActiveAt({ effective_ts: ROW.effective_ts, expire_ts: null }, t)).toBe(false);
    expect(isTfrActiveAt({}, t)).toBe(false);
    expect(isTfrActiveAt(null, t)).toBe(false);
  });

  it('accepts pg Date-typed columns (not just epoch ms)', () => {
    const dateRow = {
      effective_ts: new Date(Date.UTC(2026, 5, 2)),
      expire_ts: new Date(Date.UTC(2026, 6, 2)),
    };
    expect(isTfrActiveAt(dateRow, Date.UTC(2026, 5, 15))).toBe(true);
    expect(isTfrActiveAt(dateRow, Date.UTC(2026, 7, 1))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// tfrRowToWire — DB row → wire shape
// ---------------------------------------------------------------------------

describe('tfrRowToWire', () => {
  it('maps a pg row (Date timestamps) to epoch-ms wire fields', () => {
    const row = {
      notam_id: '6/4811',
      name: 'NORTHWEST FIELD, GU',
      type: 'SECURITY',
      geometry: null,
      effective_ts: new Date(Date.UTC(2026, 5, 2)),
      expire_ts: new Date(Date.UTC(2026, 6, 2)),
      ingested_at: new Date(Date.UTC(2026, 5, 1, 12)),
    };
    expect(tfrRowToWire(row)).toEqual({
      notam_id: '6/4811',
      name: 'NORTHWEST FIELD, GU',
      type: 'SECURITY',
      geometry: null,
      effectiveTs: Date.UTC(2026, 5, 2),
      expireTs: Date.UTC(2026, 6, 2),
      ingestedAt: Date.UTC(2026, 5, 1, 12),
    });
  });

  it('coerces a missing/null name, type, geometry and timestamps to null', () => {
    const wire = tfrRowToWire({ notam_id: '6/0001' });
    expect(wire).toEqual({
      notam_id: '6/0001',
      name: null,
      type: null,
      geometry: null,
      effectiveTs: null,
      expireTs: null,
      ingestedAt: null,
    });
  });

  it('passes a GeoJSON geometry through untouched', () => {
    const geom = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
    expect(tfrRowToWire({ notam_id: '6/0002', geometry: geom }).geometry).toBe(geom);
  });
});

// ---------------------------------------------------------------------------
// createTfrCollector — registration + cadence invariants
// ---------------------------------------------------------------------------

describe('createTfrCollector — registration + cadence', () => {
  let handle = null;
  afterEach(() => {
    if (handle) handle.stop(); // clear the independent TTL-prune timers
    handle = null;
  });

  it('registers under the expected name with the 15-minute interval', () => {
    // The pool is not dereferenced during registration (poll() only runs under
    // startAllCollectors(), which the test never calls); the TTL timers are
    // cleared by handle.stop() in afterEach.
    handle = createTfrCollector({});
    expect(typeof handle.stop).toBe('function');
    const state = getCollectorState(TFR_COLLECTOR_NAME);
    expect(state).not.toBeNull();
    expect(state.name).toBe(TFR_COLLECTOR_NAME);
    expect(state.intervalMs).toBe(TFR_POLL_INTERVAL_MS);
    expect(state.enabled).toBe(true);
    expect(state.running).toBe(false); // not started until startAllCollectors()
  });

  it('uses the ~15-minute cadence and targets the FAA exportTfrList feed', () => {
    expect(TFR_POLL_INTERVAL_MS).toBe(15 * 60 * 1000);
    expect(FAA_TFR_URL).toBe('https://tfr.faa.gov/tfrapi/exportTfrList');
  });
});

// ---------------------------------------------------------------------------
// enrichWithGeometry — per-NOTAM detail-XML enrichment + sticky cache
// ---------------------------------------------------------------------------

/**
 * Minimal but real-shaped detail-XML mergedArea fixture: a 4-vertex ring whose
 * vertices are inside the ranges we assert against (so the parser's outputs are
 * verifiable without being brittle to the live FAA data). Mirrors the structure
 * of the real `<abdMergedArea>` block — see proxy/db/__tests__/tfrGeometry.test.mjs
 * for the full 37-vertex live capture.
 */
const DETAIL_XML_POLYGON = `<XNOTAM><TfrNot><TFRAreaGroup><abdMergedArea>
  <Avx><codeType>GRC</codeType><geoLat>40.0N</geoLat><geoLong>74.0W</geoLong></Avx>
  <Avx><codeType>GRC</codeType><geoLat>40.0N</geoLat><geoLong>73.0W</geoLong></Avx>
  <Avx><codeType>GRC</codeType><geoLat>41.0N</geoLat><geoLong>73.0W</geoLong></Avx>
  <Avx><codeType>GRC</codeType><geoLat>41.0N</geoLat><geoLong>74.0W</geoLong></Avx>
</abdMergedArea></TFRAreaGroup></TfrNot></XNOTAM>`;

/** Fixture with no mergedArea polygon and no CIR — the parser returns null. */
const DETAIL_XML_NO_GEOMETRY = `<XNOTAM><TfrNot><TFRAreaGroup>
  <txtSomething>placeholder</txtSomething>
</TFRAreaGroup></TfrNot></XNOTAM>`;

describe('enrichWithGeometry — per-NOTAM detail-XML enrichment + cache', () => {
  afterEach(() => {
    __setTfrDetailFetcherForTest(null);
    __resetTfrGeometryCacheForTest();
  });

  it('attaches a Polygon parsed from the detail XML for each list-sourced row', async () => {
    const calls = [];
    __setTfrDetailFetcherForTest(async (url) => {
      calls.push(url);
      return { statusCode: 200, text: DETAIL_XML_POLYGON };
    });

    const records = [
      { notam_id: '6/0001', name: 'A', type: 'SECURITY', geometry: null, raw: {} },
      { notam_id: '6/0002', name: 'B', type: 'HAZARDS', geometry: null, raw: {} },
    ];
    const out = await enrichWithGeometry(records);

    expect(out).toHaveLength(2);
    expect(calls).toEqual([
      'https://tfr.faa.gov/download/detail_6_0001.xml',
      'https://tfr.faa.gov/download/detail_6_0002.xml',
    ]);
    for (const rec of out) {
      expect(rec.geometry).not.toBeNull();
      expect(rec.geometry.type).toBe('Polygon');
      expect(rec.geometry.coordinates[0].length).toBeGreaterThanOrEqual(4);
    }
  });

  it('does NOT mutate the input array (returns clones)', async () => {
    __setTfrDetailFetcherForTest(async () => ({ statusCode: 200, text: DETAIL_XML_POLYGON }));
    const input = [{ notam_id: '6/0003', name: 'C', type: null, geometry: null, raw: {} }];
    await enrichWithGeometry(input);
    expect(input[0].geometry).toBeNull(); // original untouched
  });

  it('reuses the in-process cache on subsequent cycles (no second fetch)', async () => {
    let calls = 0;
    __setTfrDetailFetcherForTest(async () => {
      calls += 1;
      return { statusCode: 200, text: DETAIL_XML_POLYGON };
    });

    const records = [{ notam_id: '6/0010', name: 'X', type: null, geometry: null, raw: {} }];
    const first = await enrichWithGeometry(records);
    expect(calls).toBe(1);
    expect(first[0].geometry).not.toBeNull();

    const second = await enrichWithGeometry(records);
    expect(calls).toBe(1); // still 1 — second cycle hit the cache
    expect(second[0].geometry).not.toBeNull();
    // Same geometry payload (reference-equal would also pass — Map stores the
    // exact value), but value-equality is the load-bearing assertion.
    expect(second[0].geometry).toEqual(first[0].geometry);
  });

  it('caches a confirmed NO-GEOMETRY result so it is not re-fetched', async () => {
    let calls = 0;
    __setTfrDetailFetcherForTest(async () => {
      calls += 1;
      return { statusCode: 200, text: DETAIL_XML_NO_GEOMETRY };
    });

    const records = [{ notam_id: '6/0020', name: 'Y', type: null, geometry: null, raw: {} }];
    const first = await enrichWithGeometry(records);
    expect(calls).toBe(1);
    expect(first[0].geometry).toBeNull();

    const second = await enrichWithGeometry(records);
    expect(calls).toBe(1); // confirmed-no-geom result is cached too
    expect(second[0].geometry).toBeNull();
  });

  it('does NOT cache transport failures — retries next cycle', async () => {
    let calls = 0;
    __setTfrDetailFetcherForTest(async () => {
      calls += 1;
      throw new Error('ECONNRESET');
    });

    const records = [{ notam_id: '6/0030', name: 'Z', type: null, geometry: null, raw: {} }];
    const first = await enrichWithGeometry(records);
    expect(calls).toBe(1);
    expect(first[0].geometry).toBeNull(); // failure leaves geometry null

    const second = await enrichWithGeometry(records);
    expect(calls).toBe(2); // retried — failures are NOT cached
    expect(second[0].geometry).toBeNull();
  });

  it('does NOT cache non-2xx responses — retries next cycle', async () => {
    let calls = 0;
    __setTfrDetailFetcherForTest(async () => {
      calls += 1;
      return { statusCode: 503, text: 'down' };
    });

    const records = [{ notam_id: '6/0040', name: null, type: null, geometry: null, raw: {} }];
    await enrichWithGeometry(records);
    expect(calls).toBe(1);

    await enrichWithGeometry(records);
    expect(calls).toBe(2); // 503 is NOT a confirmed outcome — retry
  });

  it('processes a single record and returns it unchanged (zero-fetch path)', async () => {
    __setTfrDetailFetcherForTest(async () => {
      throw new Error('should not be called for empty input');
    });
    expect(await enrichWithGeometry([])).toEqual([]);
  });

  it('mixes cache-hits and cache-misses correctly in one call', async () => {
    let calls = 0;
    __setTfrDetailFetcherForTest(async () => {
      calls += 1;
      return { statusCode: 200, text: DETAIL_XML_POLYGON };
    });

    // Pre-warm the cache for ID 1 only.
    await enrichWithGeometry([
      { notam_id: '6/0050', name: null, type: null, geometry: null, raw: {} },
    ]);
    expect(calls).toBe(1);

    // Now request both — only the new one should fetch.
    const out = await enrichWithGeometry([
      { notam_id: '6/0050', name: null, type: null, geometry: null, raw: {} },
      { notam_id: '6/0051', name: null, type: null, geometry: null, raw: {} },
    ]);
    expect(calls).toBe(2); // 1 prior + 1 new
    expect(out[0].geometry).not.toBeNull();
    expect(out[1].geometry).not.toBeNull();
  });
});
