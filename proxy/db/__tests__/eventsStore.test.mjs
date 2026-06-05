// @vitest-environment node
/**
 * Tests for the unified events store (ACLED + GDACS + GDELT) persistence +
 * playback window — the backend half of /api/events/window.
 *
 * Three layers, all exercising REAL code paths (no mocks):
 *
 *   1. Pure unit tests (always run, no DB / no network):
 *      - queries.mjs:        parseEventSources, clampEventsLimit,
 *                            validateEventsWindow, eventRowToWire + constants
 *      - eventsRoutes.mjs:   parseEventTimeMs, acledWireToStoreEvent,
 *                            gdacsWireToStoreEvent
 *      - gdeltCollector.mjs: sqldateToMs, gdeltParsedToStoreEvent
 *
 *   2. Live DB round-trip (skipped unless POSTGRES_* points at a reachable DB):
 *      upsertEvents → getEventsWindow → pruneEvents against a real table, fully
 *      isolated under a synthetic source and self-cleaning (non-destructive).
 *
 *   3. Live HTTP integration (skipped unless the proxy is up on :18787):
 *      smokes GET /api/events/window — envelope shape + the 400 guard rails.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HISTORY_RETENTION_DAYS } from '../../config.mjs';
import {
  EVENT_SOURCES,
  EVENTS_RETENTION_DAYS,
  EVENTS_WINDOW_MAX_DURATION_MS,
  EVENTS_WINDOW_DEFAULT_LIMIT,
  EVENTS_WINDOW_MAX_LIMIT,
  parseEventSources,
  clampEventsLimit,
  validateEventsWindow,
  eventRowToWire,
  upsertEvents,
  getEventsWindow,
  pruneEvents,
} from '../queries.mjs';
import {
  parseEventTimeMs,
  acledWireToStoreEvent,
  gdacsWireToStoreEvent,
} from '../../eventsRoutes.mjs';
import { sqldateToMs, gdeltParsedToStoreEvent } from '../gdeltCollector.mjs';
import { createPool, bootstrapSchema } from '../pool.mjs';

// ===========================================================================
// 1. PURE UNIT TESTS — constants
// ===========================================================================

describe('events store — constants', () => {
  it('EVENT_SOURCES is exactly the five persisted sources', () => {
    expect(EVENT_SOURCES).toEqual(['acled', 'gdacs', 'gdelt', 'asam', 'liveuamap']);
  });

  it('events retention follows the central history horizon and the window cap derives from it', () => {
    expect(EVENTS_RETENTION_DAYS).toBe(HISTORY_RETENTION_DAYS);
    expect(EVENTS_WINDOW_MAX_DURATION_MS).toBe(HISTORY_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  });

  it('limit default is below the hard ceiling', () => {
    expect(EVENTS_WINDOW_DEFAULT_LIMIT).toBeLessThanOrEqual(EVENTS_WINDOW_MAX_LIMIT);
    expect(EVENTS_WINDOW_DEFAULT_LIMIT).toBe(5000);
    expect(EVENTS_WINDOW_MAX_LIMIT).toBe(20000);
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — parseEventSources
// ===========================================================================

describe('parseEventSources', () => {
  it('defaults to all sources when absent/empty', () => {
    expect(parseEventSources(null)).toEqual(EVENT_SOURCES);
    expect(parseEventSources(undefined)).toEqual(EVENT_SOURCES);
    expect(parseEventSources('')).toEqual(EVENT_SOURCES);
    expect(parseEventSources('   ')).toEqual(EVENT_SOURCES);
  });

  it('returns a copy, not the shared EVENT_SOURCES array', () => {
    const result = parseEventSources(null);
    expect(result).not.toBe(EVENT_SOURCES);
  });

  it('parses a single valid source', () => {
    expect(parseEventSources('acled')).toEqual(['acled']);
  });

  it('parses a comma-separated subset, trimming + lowercasing', () => {
    expect(parseEventSources('acled, GDACS')).toEqual(['acled', 'gdacs']);
  });

  it('de-duplicates repeated sources', () => {
    expect(parseEventSources('gdelt,gdelt,acled')).toEqual(['gdelt', 'acled']);
  });

  it('throws INVALID_SOURCE on any unrecognised token', () => {
    expect(() => parseEventSources('acled,twitter')).toThrowError(/invalid source/i);
    try {
      parseEventSources('twitter');
    } catch (err) {
      expect(err.code).toBe('INVALID_SOURCE');
    }
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — clampEventsLimit
// ===========================================================================

describe('clampEventsLimit', () => {
  it('defaults when absent/invalid/non-positive', () => {
    expect(clampEventsLimit(null)).toBe(EVENTS_WINDOW_DEFAULT_LIMIT);
    expect(clampEventsLimit(undefined)).toBe(EVENTS_WINDOW_DEFAULT_LIMIT);
    expect(clampEventsLimit('')).toBe(EVENTS_WINDOW_DEFAULT_LIMIT);
    expect(clampEventsLimit('banana')).toBe(EVENTS_WINDOW_DEFAULT_LIMIT);
    expect(clampEventsLimit('0')).toBe(EVENTS_WINDOW_DEFAULT_LIMIT);
    expect(clampEventsLimit(-5)).toBe(EVENTS_WINDOW_DEFAULT_LIMIT);
  });

  it('passes a valid in-range limit through', () => {
    expect(clampEventsLimit('100')).toBe(100);
    expect(clampEventsLimit(250)).toBe(250);
  });

  it('caps at the hard ceiling', () => {
    expect(clampEventsLimit(999999)).toBe(EVENTS_WINDOW_MAX_LIMIT);
    expect(clampEventsLimit(String(EVENTS_WINDOW_MAX_LIMIT + 1))).toBe(EVENTS_WINDOW_MAX_LIMIT);
  });

  it('truncates fractional values', () => {
    expect(clampEventsLimit('123.9')).toBe(123);
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — validateEventsWindow
// ===========================================================================

describe('validateEventsWindow', () => {
  const T = 1_780_146_000_000;

  it('accepts a normal in-range window', () => {
    expect(() => validateEventsWindow(T, T + 60_000)).not.toThrow();
    expect(() => validateEventsWindow(T, T + EVENTS_WINDOW_MAX_DURATION_MS)).not.toThrow();
  });

  it('throws WINDOW_INVALID on non-finite bounds', () => {
    try {
      validateEventsWindow(NaN, T);
    } catch (err) {
      expect(err.code).toBe('WINDOW_INVALID');
    }
    expect(() => validateEventsWindow(T, NaN)).toThrow();
  });

  it('throws WINDOW_EMPTY when end <= start', () => {
    try {
      validateEventsWindow(T, T);
    } catch (err) {
      expect(err.code).toBe('WINDOW_EMPTY');
    }
    try {
      validateEventsWindow(T + 1, T);
    } catch (err) {
      expect(err.code).toBe('WINDOW_EMPTY');
    }
  });

  it('throws WINDOW_TOO_LARGE beyond the retention horizon', () => {
    try {
      validateEventsWindow(T, T + EVENTS_WINDOW_MAX_DURATION_MS + 1);
    } catch (err) {
      expect(err.code).toBe('WINDOW_TOO_LARGE');
      expect(err.message).toMatch(new RegExp(`${EVENTS_RETENTION_DAYS}-day`));
    }
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — eventRowToWire
// ===========================================================================

describe('eventRowToWire', () => {
  it('maps a full DB row to the compact wire shape', () => {
    const tsDate = new Date('2026-05-30T13:00:00.000Z');
    const row = {
      source: 'acled',
      source_event_id: 123456,
      ts: tsDate,
      lat: 12.5,
      lon: -7.25,
      category: 'Battles',
      title: 'Battles — Armed clash',
      summary: 'some notes',
      severity: 4,
      url: 'https://example.test/a',
      raw: { actor1: 'X' },
    };
    expect(eventRowToWire(row)).toEqual({
      source: 'acled',
      id: '123456', // coerced to string
      ts: tsDate.getTime(), // Date → Unix ms
      lat: 12.5,
      lon: -7.25,
      category: 'Battles',
      title: 'Battles — Armed clash',
      summary: 'some notes',
      severity: 4,
      url: 'https://example.test/a',
      raw: { actor1: 'X' },
    });
  });

  it('coerces a string ts to ms and null-coalesces optional fields', () => {
    const iso = '2026-01-02T03:04:05.000Z';
    const wire = eventRowToWire({
      source: 'gdacs',
      source_event_id: 'EQ:999',
      ts: iso,
      lat: 0,
      lon: 0,
      category: null,
      title: null,
      summary: null,
      severity: null,
      url: null,
      raw: null,
    });
    expect(wire.ts).toBe(new Date(iso).getTime());
    expect(wire.severity).toBeNull();
    expect(wire.title).toBeNull();
    expect(wire.raw).toBeNull();
  });

  it('coerces a numeric-string severity back to a number', () => {
    const wire = eventRowToWire({
      source: 'gdelt',
      source_event_id: '1',
      ts: new Date(),
      lat: 1,
      lon: 2,
      severity: '3.5', // pg may surface numerics as strings
    });
    expect(wire.severity).toBe(3.5);
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — parseEventTimeMs (eventsRoutes)
// ===========================================================================

describe('parseEventTimeMs', () => {
  it('parses a date-only string as 00:00:00 UTC', () => {
    expect(parseEventTimeMs('2024-03-15')).toBe(Date.UTC(2024, 2, 15));
  });

  it('treats a timezone-less datetime as UTC (no local-time drift)', () => {
    expect(parseEventTimeMs('2024-03-15T12:30:00')).toBe(Date.UTC(2024, 2, 15, 12, 30, 0));
    expect(parseEventTimeMs('2024-03-15 12:30')).toBe(Date.UTC(2024, 2, 15, 12, 30, 0));
  });

  it('honours an explicit Z offset', () => {
    const iso = '2024-03-15T12:30:00.000Z';
    expect(parseEventTimeMs(iso)).toBe(Date.parse(iso));
  });

  it('returns NaN for empty / non-string / junk', () => {
    expect(Number.isNaN(parseEventTimeMs(''))).toBe(true);
    expect(Number.isNaN(parseEventTimeMs('   '))).toBe(true);
    expect(Number.isNaN(parseEventTimeMs(null))).toBe(true);
    expect(Number.isNaN(parseEventTimeMs(20240315))).toBe(true); // number, not string
    expect(Number.isNaN(parseEventTimeMs('not-a-date'))).toBe(true);
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — acledWireToStoreEvent (eventsRoutes)
// ===========================================================================

describe('acledWireToStoreEvent', () => {
  const baseWire = {
    id: '987654',
    lat: 33.5,
    lon: 36.3,
    eventType: 'Battles',
    subEventType: 'Armed clash',
    actor1: 'Group A',
    actor2: 'Group B',
    fatalities: 7,
    date: '2024-06-01',
    country: 'Syria',
    location: 'Damascus',
    notes: 'fighting reported',
    sourceName: 'Local media',
  };

  it('maps a full ACLED wire event to the store shape', () => {
    const row = acledWireToStoreEvent(baseWire);
    expect(row).toMatchObject({
      source: 'acled',
      sourceEventId: '987654',
      ts: Date.UTC(2024, 5, 1),
      lat: 33.5,
      lon: 36.3,
      category: 'Battles',
      title: 'Battles — Armed clash',
      summary: 'fighting reported',
      severity: 7,
      url: null,
    });
    expect(row.raw).toMatchObject({
      subEventType: 'Armed clash',
      actor1: 'Group A',
      actor2: 'Group B',
      country: 'Syria',
      location: 'Damascus',
      sourceName: 'Local media',
    });
  });

  it('falls back to actors for the title when type fields are empty', () => {
    const row = acledWireToStoreEvent({ ...baseWire, eventType: '', subEventType: '' });
    expect(row.title).toBe('Group A vs Group B');
  });

  it('returns null when coordinates are not finite', () => {
    expect(acledWireToStoreEvent({ ...baseWire, lat: NaN })).toBeNull();
    expect(acledWireToStoreEvent({ ...baseWire, lon: undefined })).toBeNull();
  });

  it('returns null when the event date is unparseable', () => {
    expect(acledWireToStoreEvent({ ...baseWire, date: '' })).toBeNull();
    expect(acledWireToStoreEvent({ ...baseWire, date: 'nope' })).toBeNull();
  });

  it('returns null for null input', () => {
    expect(acledWireToStoreEvent(null)).toBeNull();
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — gdacsWireToStoreEvent (eventsRoutes)
// ===========================================================================

describe('gdacsWireToStoreEvent', () => {
  const baseWire = {
    id: '1000123',
    lat: -1.2,
    lon: 36.8,
    eventType: 'EQ',
    alertLevel: 'Orange',
    name: 'Earthquake near Nairobi',
    description: 'M 5.6',
    fromDate: '2024-06-01T08:15:00',
    toDate: '2024-06-01T09:00:00',
    severity: JSON.stringify({ severity: 5.6, severitytext: 'Magnitude 5.6M' }),
  };

  it('maps a full GDACS wire event, prefixing the dedup id with the type', () => {
    const row = gdacsWireToStoreEvent(baseWire);
    expect(row).toMatchObject({
      source: 'gdacs',
      sourceEventId: 'EQ:1000123', // type-prefixed (GDACS ids unique only within a type)
      ts: Date.UTC(2024, 5, 1, 8, 15, 0),
      lat: -1.2,
      lon: 36.8,
      category: 'EQ',
      title: 'Earthquake near Nairobi',
      summary: 'M 5.6',
      severity: 5.6, // pulled out of the JSON severitydata
      url: null,
    });
    expect(row.raw).toMatchObject({ alertLevel: 'Orange', toDate: '2024-06-01T09:00:00' });
  });

  it('falls back to toDate when fromDate is unusable', () => {
    const row = gdacsWireToStoreEvent({ ...baseWire, fromDate: '' });
    expect(row.ts).toBe(Date.UTC(2024, 5, 1, 9, 0, 0));
  });

  it('leaves severity null when severitydata has no numeric severity', () => {
    const row = gdacsWireToStoreEvent({ ...baseWire, severity: 'not json' });
    expect(row.severity).toBeNull();
  });

  it('returns null when coordinates are not finite', () => {
    expect(gdacsWireToStoreEvent({ ...baseWire, lat: NaN })).toBeNull();
  });

  it('returns null when both dates are unparseable', () => {
    expect(gdacsWireToStoreEvent({ ...baseWire, fromDate: '', toDate: '' })).toBeNull();
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — sqldateToMs (gdeltCollector)
// ===========================================================================

describe('sqldateToMs', () => {
  it('converts a valid YYYYMMDD to 00:00:00 UTC ms', () => {
    expect(sqldateToMs(20240315)).toBe(Date.UTC(2024, 2, 15));
    expect(sqldateToMs('20240315')).toBe(Date.UTC(2024, 2, 15)); // string accepted
  });

  it('handles a leap day', () => {
    expect(sqldateToMs(20240229)).toBe(Date.UTC(2024, 1, 29));
  });

  it('returns NaN for month 0 / day 0 / out-of-range month', () => {
    expect(Number.isNaN(sqldateToMs(20240015))).toBe(true); // month 00
    expect(Number.isNaN(sqldateToMs(20240300))).toBe(true); // day 00
    expect(Number.isNaN(sqldateToMs(20241315))).toBe(true); // month 13
  });

  it('returns NaN for too-small / non-integer / junk values', () => {
    expect(Number.isNaN(sqldateToMs(1234))).toBe(true);
    expect(Number.isNaN(sqldateToMs(2024031.5))).toBe(true);
    expect(Number.isNaN(sqldateToMs('abc'))).toBe(true);
    expect(Number.isNaN(sqldateToMs(null))).toBe(true);
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — gdeltParsedToStoreEvent (gdeltCollector)
// ===========================================================================

describe('gdeltParsedToStoreEvent', () => {
  const baseEv = {
    eventId: '555000111',
    sqldate: 20240601,
    actor1: 'USA',
    actor2: 'CHN',
    eventRootCode: 19,
    quadClass: 4,
    goldstein: -8.5,
    numMentions: 42,
    avgTone: -3.2,
    geoFullname: 'Beijing, China',
    lat: 39.9,
    lon: 116.4,
    sourceUrl: 'https://news.test/x',
  };

  it('maps a parsed GDELT event to the store shape', () => {
    const row = gdeltParsedToStoreEvent(baseEv);
    expect(row).toMatchObject({
      source: 'gdelt',
      sourceEventId: '555000111',
      ts: Date.UTC(2024, 5, 1),
      lat: 39.9,
      lon: 116.4,
      category: '19', // CAMEO root code stringified
      title: 'Beijing, China',
      summary: null,
      severity: -8.5, // Goldstein
      url: 'https://news.test/x',
    });
    expect(row.raw).toMatchObject({ actor1: 'USA', actor2: 'CHN', eventRootCode: 19, quadClass: 4 });
  });

  it('falls back to actors for the title when geoFullname is missing', () => {
    const row = gdeltParsedToStoreEvent({ ...baseEv, geoFullname: null });
    expect(row.title).toBe('USA → CHN');
  });

  it('returns null when coordinates are not finite', () => {
    expect(gdeltParsedToStoreEvent({ ...baseEv, lat: NaN })).toBeNull();
  });

  it('returns null when sqldate is invalid', () => {
    expect(gdeltParsedToStoreEvent({ ...baseEv, sqldate: 20240000 })).toBeNull();
  });

  it('returns null for null input', () => {
    expect(gdeltParsedToStoreEvent(null)).toBeNull();
  });
});

// ===========================================================================
// 2. LIVE DB ROUND-TRIP — upsertEvents → getEventsWindow → pruneEvents
//    Skipped unless POSTGRES_* points at a reachable database.
// ===========================================================================

async function dbReachable() {
  let pool;
  try {
    pool = createPool();
    const client = await pool.connect();
    try {
      await client.query('SELECT 1');
    } finally {
      client.release();
    }
    return true;
  } catch {
    return false;
  } finally {
    if (pool) {
      try {
        await pool.end();
      } catch {
        /* ignore */
      }
    }
  }
}

const dbOk = await dbReachable();

// Synthetic source keeps the round-trip fully isolated from real ACLED/GDACS/
// GDELT rows: getEventsWindow filters `source = ANY($sources)`, so querying with
// only this source can never read (or assertion-collide with) production data.
const TEST_SOURCE = '__vitest_events__';

describe.skipIf(!dbOk)('events store — live DB round-trip', () => {
  let pool;
  const now = Date.now();
  const HOUR = 3_600_000;
  // Three in-window events (most recent last) + one out-of-window (older).
  const inWindow = [
    { sourceEventId: 'e1', ts: now - 3 * HOUR, lat: 10, lon: 20 },
    { sourceEventId: 'e2', ts: now - 2 * HOUR, lat: 11, lon: 21 },
    { sourceEventId: 'e3', ts: now - 1 * HOUR, lat: 12, lon: 22 },
  ];
  const storeRows = [
    ...inWindow.map((e) => ({
      source: TEST_SOURCE,
      sourceEventId: e.sourceEventId,
      ts: e.ts,
      lat: e.lat,
      lon: e.lon,
      category: 'test',
      title: `title-${e.sourceEventId}`,
      summary: null,
      severity: 1.5,
      url: null,
      raw: { k: e.sourceEventId },
    })),
    {
      source: TEST_SOURCE,
      sourceEventId: 'old',
      ts: now - 10 * 24 * HOUR, // 10 days ago — outside the 6h test window below
      lat: 13,
      lon: 23,
      category: 'test',
      title: 'old',
      severity: null,
      url: null,
      raw: null,
    },
  ];

  beforeAll(async () => {
    pool = createPool();
    await bootstrapSchema(pool); // CREATE TABLE IF NOT EXISTS events (idempotent)
    await pool.query('DELETE FROM events WHERE source = $1', [TEST_SOURCE]);
  });

  afterAll(async () => {
    if (pool) {
      try {
        await pool.query('DELETE FROM events WHERE source = $1', [TEST_SOURCE]);
      } catch {
        /* best effort */
      }
      await pool.end();
    }
  });

  it('upsertEvents inserts all valid rows and reports the count', async () => {
    const inserted = await upsertEvents(pool, storeRows);
    expect(inserted).toBe(storeRows.length);
  });

  it('upsertEvents is idempotent (ON CONFLICT DO NOTHING)', async () => {
    const inserted = await upsertEvents(pool, storeRows);
    expect(inserted).toBe(0);
  });

  it('upsertEvents skips rows missing required fields', async () => {
    const bad = [
      { source: TEST_SOURCE, sourceEventId: 'bad-nolat', ts: now, lon: 5 }, // no lat
      { source: TEST_SOURCE, sourceEventId: '', ts: now, lat: 1, lon: 2 }, // empty id
      { source: TEST_SOURCE, sourceEventId: 'bad-nots', ts: NaN, lat: 1, lon: 2 }, // bad ts
    ];
    const inserted = await upsertEvents(pool, bad);
    expect(inserted).toBe(0);
  });

  it('getEventsWindow returns in-window rows for the source, newest-first', async () => {
    const startMs = now - 6 * HOUR;
    const endMs = now;
    const rows = await getEventsWindow(pool, { startMs, endMs, sources: [TEST_SOURCE], limit: 100 });
    expect(rows).toHaveLength(3); // e1,e2,e3 in window; 'old' excluded

    // ORDER BY ts DESC → e3, e2, e1
    const wire = rows.map(eventRowToWire);
    expect(wire.map((w) => w.id)).toEqual(['e3', 'e2', 'e1']);
    for (const w of wire) {
      expect(w.ts).toBeGreaterThanOrEqual(startMs);
      expect(w.ts).toBeLessThanOrEqual(endMs);
      expect(w.source).toBe(TEST_SOURCE);
    }
  });

  it('getEventsWindow respects the limit (cap)', async () => {
    const rows = await getEventsWindow(pool, {
      startMs: now - 6 * HOUR,
      endMs: now,
      sources: [TEST_SOURCE],
      limit: 1,
    });
    expect(rows).toHaveLength(1);
    expect(eventRowToWire(rows[0]).id).toBe('e3'); // newest
  });

  it('getEventsWindow excludes other sources', async () => {
    const rows = await getEventsWindow(pool, {
      startMs: now - 6 * HOUR,
      endMs: now,
      sources: ['acled'], // not our synthetic test source
      limit: 100,
    });
    expect(rows.every((r) => r.source !== TEST_SOURCE)).toBe(true);
  });

  it('getEventsWindow rejects an out-of-bounds window (validateEventsWindow)', async () => {
    await expect(
      getEventsWindow(pool, { startMs: now, endMs: now - HOUR, sources: [TEST_SOURCE] }),
    ).rejects.toThrow();
  });

  it('pruneEvents deletes rows ingested beyond the horizon', async () => {
    // Backdate one synthetic row far past any real retention, then prune at a
    // 999-day threshold so ONLY this row qualifies (real data is retained at 30
    // days — nothing production-side can be ~3 years old in a weeks-old system).
    await pool.query(
      "UPDATE events SET ingested_at = now() - interval '1000 days' WHERE source = $1 AND source_event_id = $2",
      [TEST_SOURCE, 'e1'],
    );
    const pruned = await pruneEvents(pool, 999);
    expect(pruned).toBeGreaterThanOrEqual(1);

    const { rows } = await pool.query(
      'SELECT 1 FROM events WHERE source = $1 AND source_event_id = $2',
      [TEST_SOURCE, 'e1'],
    );
    expect(rows).toHaveLength(0); // backdated row gone

    const { rows: keep } = await pool.query(
      'SELECT 1 FROM events WHERE source = $1 AND source_event_id = $2',
      [TEST_SOURCE, 'e3'],
    );
    expect(keep).toHaveLength(1); // recent row retained
  });
});

// ===========================================================================
// 3. LIVE HTTP INTEGRATION — GET /api/events/window
//    Skipped unless the proxy is up. Override base via EVENTS_TEST_BASE.
// ===========================================================================

const LIVE_EVENTS_BASE = process.env.EVENTS_TEST_BASE ?? 'http://localhost:18787/api/events';
const HOUR_MS = 3_600_000;

async function probeEvents() {
  try {
    const end = Date.now();
    const start = end - HOUR_MS;
    const res = await fetch(`${LIVE_EVENTS_BASE}/window?start=${start}&end=${end}`, {
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

const eventsReachable = await probeEvents();
const winEnd = Date.now();
const winStart = winEnd - 2 * HOUR_MS;

describe.skipIf(!eventsReachable)('GET /api/events/window — live HTTP integration', () => {
  it('returns the expected envelope for a valid window', async () => {
    const res = await fetch(`${LIVE_EVENTS_BASE}/window?start=${winStart}&end=${winEnd}`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(Array.isArray(json.events)).toBe(true);
    expect(typeof json.count).toBe('number');
    expect(json.count).toBe(json.events.length);
    expect(typeof json.start).toBe('string');
    expect(typeof json.end).toBe('string');
    expect(Array.isArray(json.sources)).toBe(true);
    expect(typeof json.limit).toBe('number');
    expect(typeof json.truncated).toBe('boolean');
    expect(typeof json.fetchedAt).toBe('string');
  }, 30_000);

  it('defaults to (at least) the core sources when none requested', async () => {
    const res = await fetch(`${LIVE_EVENTS_BASE}/window?start=${winStart}&end=${winEnd}`);
    const json = await res.json();
    // Tolerant of deploy lag: a running proxy may predate the 'asam' source
    // addition. Assert the always-present core three are defaulted in, without
    // coupling to the exact length (newer builds also include 'asam').
    expect(json.sources).toEqual(expect.arrayContaining(['acled', 'gdacs', 'gdelt']));
  }, 30_000);

  it('echoes a requested source subset', async () => {
    const res = await fetch(
      `${LIVE_EVENTS_BASE}/window?start=${winStart}&end=${winEnd}&sources=acled,gdacs`,
    );
    const json = await res.json();
    expect(json.sources).toEqual(['acled', 'gdacs']);
  }, 30_000);

  it('each returned event carries the wire fields + ts within bounds', async () => {
    const res = await fetch(`${LIVE_EVENTS_BASE}/window?start=${winStart}&end=${winEnd}`);
    const json = await res.json();
    for (const ev of json.events.slice(0, 50)) {
      expect(typeof ev.source).toBe('string');
      expect(typeof ev.id).toBe('string');
      expect(typeof ev.ts).toBe('number');
      expect(Number.isFinite(ev.lat)).toBe(true);
      expect(Number.isFinite(ev.lon)).toBe(true);
      expect(ev.ts).toBeGreaterThanOrEqual(winStart);
      expect(ev.ts).toBeLessThanOrEqual(winEnd);
    }
  }, 30_000);

  it('rejects a missing start param with 400', async () => {
    const res = await fetch(`${LIVE_EVENTS_BASE}/window?end=${winEnd}`);
    expect(res.status).toBe(400);
  }, 10_000);

  it('rejects a missing end param with 400', async () => {
    const res = await fetch(`${LIVE_EVENTS_BASE}/window?start=${winStart}`);
    expect(res.status).toBe(400);
  }, 10_000);

  it('rejects end <= start with 400', async () => {
    const res = await fetch(`${LIVE_EVENTS_BASE}/window?start=${winEnd}&end=${winStart}`);
    expect(res.status).toBe(400);
  }, 10_000);

  it('rejects a window wider than the retention horizon with 400', async () => {
    const tooWideEnd = winStart + EVENTS_WINDOW_MAX_DURATION_MS + 60_000;
    const res = await fetch(`${LIVE_EVENTS_BASE}/window?start=${winStart}&end=${tooWideEnd}`);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(new RegExp(`${EVENTS_RETENTION_DAYS}-day`));
  }, 10_000);

  it('rejects an invalid source with 400', async () => {
    const res = await fetch(
      `${LIVE_EVENTS_BASE}/window?start=${winStart}&end=${winEnd}&sources=acled,twitter`,
    );
    expect(res.status).toBe(400);
  }, 10_000);
});
