// @vitest-environment node
/**
 * Tests for the NGA MSI ASAM maritime-piracy collector — the backend that feeds
 * piracy incidents into the unified `events` store for /api/events/window replay.
 *
 * Two layers, all exercising REAL code paths (no mocks):
 *
 *   1. Pure unit tests (always run, no DB / no network):
 *      - parseAsamDateMs       — date/datetime/MM-DD-YYYY/epoch-ms parsing
 *      - extractAsamRecords    — {asam:[]} / bare array / {data:[]} / GeoJSON & Esri features
 *      - asamRecordToStoreEvent— field mapping + bad/missing-coord & date drops
 *      - parseAsamFeed         — filter + de-dupe on the ASAM reference
 *      - EVENT_SOURCES/parseEventSources now admit 'asam' (window plumbing)
 *
 *   2. Live DB round-trip (skipped unless POSTGRES_* points at a reachable DB):
 *      parseAsamFeed → upsertEvents (source='asam') → getEventsWindow(['asam'])
 *      against the real `events` table, isolated under VITEST- references and
 *      self-cleaning (non-destructive to any real asam rows).
 *
 * Fixtures are REAL-SHAPED: the MSI JSON records mirror the documented NGA MSI
 * ASAM feed (lowercase reference/date/latitude/longitude/hostility/victim/
 * description), and the Esri fixture mirrors the live NGA_ASAM FeatureServer
 * shape actually retrieved on 2026-06-02 (Reference/DateOfOcc epoch-ms/Descript+
 * Desc1..6/geometry {x,y}).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  parseAsamDateMs,
  extractAsamRecords,
  asamRecordToStoreEvent,
  parseAsamFeed,
} from '../asamCollector.mjs';
import {
  EVENT_SOURCES,
  parseEventSources,
  upsertEvents,
  getEventsWindow,
  eventRowToWire,
} from '../queries.mjs';
import { createPool, bootstrapSchema } from '../pool.mjs';

// ---------------------------------------------------------------------------
// Real-shaped fixtures.
// ---------------------------------------------------------------------------

// MSI JSON shape (the documented official feed): lowercase keys, wrapped in `asam`.
const MSI_RECORD_A = {
  reference: 'VITEST-2024-101',
  navArea: 'XI',
  subreg: '71',
  hostility: 'Boarding',
  victim: 'Bulk carrier',
  aggressor: 'Five robbers',
  date: '2024-05-25',
  position: '01-22.00N 104-30.00E',
  latitude: 1.3667,
  longitude: 104.5,
  description:
    'While anchored in the outer port limits, a bulk carrier was boarded by five robbers who escaped with ship stores.',
};

const MSI_RECORD_B = {
  reference: 'VITEST-2024-102',
  navArea: 'II',
  subreg: '57',
  hostility: 'Robbery',
  victim: 'Chemical tanker',
  aggressor: 'Three persons',
  date: '2024-05-26',
  latitude: 6.3,
  longitude: 3.4,
  description: 'Three persons in a small boat approached an anchored chemical tanker.',
};

// Esri ArcGIS shape (live NGA_ASAM FeatureServer): attributes + geometry {x,y},
// epoch-ms DateOfOcc, single-space placeholder Descript, narrative in Desc1..6.
const ESRI_RESPONSE = {
  features: [
    {
      attributes: {
        Reference: 'VITEST-2017-287',
        DateOfOcc: Date.UTC(2017, 9, 29), // epoch ms (2017-10-29)
        SubReg: '71',
        Aggressor: 'Robbers',
        Victim: 'Tanker',
        Descript: ' ',
        Desc1: 'MALAYSIA:On 29 October at 1742Z an underway tanker was boarded by five robbers.',
        Desc2: 'They entered the engine room and tied up the crew.',
        Desc3: ' ',
      },
      geometry: { x: 104.2166, y: 1.2666 },
    },
  ],
};

// GeoJSON shape: properties + geometry.coordinates [lon, lat].
const GEOJSON_RESPONSE = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: {
        reference: 'VITEST-2025-050',
        hostility: 'Suspicious approach',
        victim: 'Container ship',
        date: '2025-01-15',
        description: 'A suspicious craft approached then aborted.',
      },
      geometry: { type: 'Point', coordinates: [103.8, 1.26] },
    },
  ],
};

// ===========================================================================
// 1. PURE UNIT TESTS — parseAsamDateMs
// ===========================================================================

describe('parseAsamDateMs', () => {
  it('parses a date-only string as 00:00:00 UTC', () => {
    expect(parseAsamDateMs('2024-05-25')).toBe(Date.UTC(2024, 4, 25));
  });

  it('treats a timezone-less datetime as UTC', () => {
    expect(parseAsamDateMs('2024-05-25T14:30:00')).toBe(Date.UTC(2024, 4, 25, 14, 30, 0));
    expect(parseAsamDateMs('2024-05-25 14:30')).toBe(Date.UTC(2024, 4, 25, 14, 30, 0));
  });

  it('honours an explicit Z offset', () => {
    const iso = '2024-05-25T14:30:00.000Z';
    expect(parseAsamDateMs(iso)).toBe(Date.parse(iso));
  });

  it('parses MM/DD/YYYY (some MSI exports)', () => {
    expect(parseAsamDateMs('05/25/2024')).toBe(Date.UTC(2024, 4, 25));
    expect(parseAsamDateMs('5/9/2024')).toBe(Date.UTC(2024, 4, 9));
  });

  it('accepts a plausible epoch-ms number (Esri DateOfOcc)', () => {
    const ms = Date.UTC(2017, 9, 29);
    expect(parseAsamDateMs(ms)).toBe(ms);
  });

  it('rejects an implausibly small number (would map to 1970)', () => {
    expect(Number.isNaN(parseAsamDateMs(0))).toBe(true);
    expect(Number.isNaN(parseAsamDateMs(1234))).toBe(true);
  });

  it('returns NaN for empty / non-string / junk', () => {
    expect(Number.isNaN(parseAsamDateMs(''))).toBe(true);
    expect(Number.isNaN(parseAsamDateMs('   '))).toBe(true);
    expect(Number.isNaN(parseAsamDateMs(null))).toBe(true);
    expect(Number.isNaN(parseAsamDateMs(undefined))).toBe(true);
    expect(Number.isNaN(parseAsamDateMs('not-a-date'))).toBe(true);
    expect(Number.isNaN(parseAsamDateMs('13/40/2024'))).toBe(true); // impossible MM/DD
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — extractAsamRecords
// ===========================================================================

describe('extractAsamRecords', () => {
  it('pulls the array out of the documented { asam: [...] } envelope', () => {
    const recs = extractAsamRecords({ asam: [MSI_RECORD_A, MSI_RECORD_B] });
    expect(recs).toHaveLength(2);
    expect(recs[0].reference).toBe('VITEST-2024-101');
  });

  it('accepts a bare top-level array', () => {
    expect(extractAsamRecords([MSI_RECORD_A])).toHaveLength(1);
  });

  it('accepts a { data: [...] } envelope', () => {
    expect(extractAsamRecords({ data: [MSI_RECORD_A] })).toHaveLength(1);
  });

  it('flattens Esri/GeoJSON features (attributes/properties + geometry)', () => {
    const esri = extractAsamRecords(ESRI_RESPONSE);
    expect(esri).toHaveLength(1);
    expect(esri[0].Reference).toBe('VITEST-2017-287');
    expect(esri[0].geometry).toEqual({ x: 104.2166, y: 1.2666 });

    const geo = extractAsamRecords(GEOJSON_RESPONSE);
    expect(geo).toHaveLength(1);
    expect(geo[0].reference).toBe('VITEST-2025-050');
    expect(geo[0].geometry.coordinates).toEqual([103.8, 1.26]);
  });

  it('returns [] for null / non-object / shapeless input', () => {
    expect(extractAsamRecords(null)).toEqual([]);
    expect(extractAsamRecords(42)).toEqual([]);
    expect(extractAsamRecords({})).toEqual([]);
    expect(extractAsamRecords({ nope: [1, 2] })).toEqual([]);
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — asamRecordToStoreEvent (field mapping)
// ===========================================================================

describe('asamRecordToStoreEvent', () => {
  it('maps a full MSI JSON record to the store shape', () => {
    const row = asamRecordToStoreEvent(MSI_RECORD_A);
    expect(row).toMatchObject({
      source: 'asam',
      sourceEventId: 'VITEST-2024-101',
      ts: Date.UTC(2024, 4, 25),
      lat: 1.3667,
      lon: 104.5,
      category: 'Boarding',
      title: 'Boarding — Bulk carrier',
      summary:
        'While anchored in the outer port limits, a bulk carrier was boarded by five robbers who escaped with ship stores.',
      severity: null,
      url: null,
    });
    expect(row.raw).toMatchObject({
      navArea: 'XI',
      subreg: '71',
      hostility: 'Boarding',
      victim: 'Bulk carrier',
      aggressor: 'Five robbers',
    });
  });

  it('maps the Esri shape: geometry {x,y}, epoch-ms date, joined Desc1..6', () => {
    const [rec] = extractAsamRecords(ESRI_RESPONSE);
    const row = asamRecordToStoreEvent(rec);
    expect(row).toMatchObject({
      source: 'asam',
      sourceEventId: 'VITEST-2017-287',
      ts: Date.UTC(2017, 9, 29),
      lat: 1.2666,
      lon: 104.2166,
      // no hostility field in the Esri shape → title falls back to victim only
      title: 'Tanker',
      severity: null,
    });
    // Descript is a single-space placeholder → dropped; Desc1+Desc2 joined.
    expect(row.summary).toBe(
      'MALAYSIA:On 29 October at 1742Z an underway tanker was boarded by five robbers. ' +
        'They entered the engine room and tied up the crew.',
    );
    expect(row.raw).toMatchObject({ victim: 'Tanker', aggressor: 'Robbers', subreg: '71' });
  });

  it('maps the GeoJSON shape: coordinates [lon, lat]', () => {
    const [rec] = extractAsamRecords(GEOJSON_RESPONSE);
    const row = asamRecordToStoreEvent(rec);
    expect(row).toMatchObject({
      source: 'asam',
      sourceEventId: 'VITEST-2025-050',
      ts: Date.UTC(2025, 0, 15),
      lat: 1.26,
      lon: 103.8,
      category: 'Suspicious approach',
      title: 'Suspicious approach — Container ship',
    });
  });

  it('falls back to the reference for the title when hostility+victim are absent', () => {
    const row = asamRecordToStoreEvent({
      reference: 'VITEST-NOLABEL',
      latitude: 5,
      longitude: 5,
      date: '2024-01-01',
    });
    expect(row.title).toBe('ASAM VITEST-NOLABEL');
    expect(row.category).toBeNull();
  });

  it('coerces numeric-string coordinates', () => {
    const row = asamRecordToStoreEvent({
      reference: 'VITEST-STR',
      latitude: '1.5',
      longitude: '103.25',
      date: '2024-01-01',
    });
    expect(row.lat).toBe(1.5);
    expect(row.lon).toBe(103.25);
  });

  // --- drop conditions ------------------------------------------------------

  it('returns null when the reference is missing (no dedup id)', () => {
    expect(
      asamRecordToStoreEvent({ latitude: 1, longitude: 2, date: '2024-01-01' }),
    ).toBeNull();
  });

  it('returns null when coordinates are missing or non-numeric', () => {
    expect(asamRecordToStoreEvent({ reference: 'X', date: '2024-01-01' })).toBeNull();
    expect(
      asamRecordToStoreEvent({ reference: 'X', latitude: 'abc', longitude: 'xyz', date: '2024-01-01' }),
    ).toBeNull();
  });

  it('returns null at the null island (0,0)', () => {
    expect(
      asamRecordToStoreEvent({ reference: 'X', latitude: 0, longitude: 0, date: '2024-01-01' }),
    ).toBeNull();
  });

  it('returns null for out-of-range coordinates', () => {
    expect(
      asamRecordToStoreEvent({ reference: 'X', latitude: 95, longitude: 10, date: '2024-01-01' }),
    ).toBeNull();
    expect(
      asamRecordToStoreEvent({ reference: 'X', latitude: 10, longitude: 200, date: '2024-01-01' }),
    ).toBeNull();
  });

  it('returns null when the date is unparseable / missing', () => {
    expect(
      asamRecordToStoreEvent({ reference: 'X', latitude: 1, longitude: 2, date: 'nope' }),
    ).toBeNull();
    expect(asamRecordToStoreEvent({ reference: 'X', latitude: 1, longitude: 2 })).toBeNull();
  });

  it('returns null for null / non-object input', () => {
    expect(asamRecordToStoreEvent(null)).toBeNull();
    expect(asamRecordToStoreEvent('string')).toBeNull();
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — parseAsamFeed (filter + de-dupe)
// ===========================================================================

describe('parseAsamFeed', () => {
  it('parses a full MSI feed, keeping valid incidents', () => {
    const events = parseAsamFeed({ asam: [MSI_RECORD_A, MSI_RECORD_B] });
    expect(events).toHaveLength(2);
    expect(events.map((e) => e.sourceEventId)).toEqual(['VITEST-2024-101', 'VITEST-2024-102']);
    expect(events.every((e) => e.source === 'asam')).toBe(true);
  });

  it('drops invalid rows (bad coords / no ref / bad date) but keeps the good ones', () => {
    const events = parseAsamFeed({
      asam: [
        MSI_RECORD_A,
        { reference: 'VITEST-BADCOORD', latitude: 0, longitude: 0, date: '2024-05-25' },
        { latitude: 1, longitude: 2, date: '2024-05-25' }, // no reference
        { reference: 'VITEST-BADDATE', latitude: 1, longitude: 2, date: 'nope' },
        MSI_RECORD_B,
      ],
    });
    expect(events.map((e) => e.sourceEventId)).toEqual(['VITEST-2024-101', 'VITEST-2024-102']);
  });

  it('de-dupes a repeated ASAM reference within one batch', () => {
    const events = parseAsamFeed({ asam: [MSI_RECORD_A, { ...MSI_RECORD_A }, MSI_RECORD_B] });
    expect(events).toHaveLength(2);
  });

  it('returns [] for an empty / shapeless feed', () => {
    expect(parseAsamFeed({})).toEqual([]);
    expect(parseAsamFeed(null)).toEqual([]);
    expect(parseAsamFeed({ asam: [] })).toEqual([]);
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — events-window plumbing now admits 'asam'
// ===========================================================================

describe("events window plumbing admits 'asam'", () => {
  it("EVENT_SOURCES includes 'asam'", () => {
    expect(EVENT_SOURCES).toContain('asam');
  });

  it("parseEventSources accepts 'asam' and defaults include it", () => {
    expect(parseEventSources('asam')).toEqual(['asam']);
    expect(parseEventSources(null)).toContain('asam');
    expect(parseEventSources('asam,gdacs')).toEqual(['asam', 'gdacs']);
  });
});

// ===========================================================================
// 2. LIVE DB ROUND-TRIP — parseAsamFeed → upsertEvents → getEventsWindow
//    Skipped unless POSTGRES_* points at a reachable database. Uses the REAL
//    'asam' source but VITEST- references so it is isolated + self-cleaning.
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

const TEST_REF_PREFIX = 'VITEST-PIRACY-';

describe.skipIf(!dbOk)('asam events store — live DB round-trip', () => {
  let pool;
  const now = Date.now();
  // Two valid incidents at RECENT, distinct timestamps (1 and 2 minutes ago) +
  // one invalid (null-island) that parseAsamFeed must drop. The recent epoch-ms
  // dates (rather than date-only days-ago) are deliberate: on a live system the
  // shared `events` table holds tens of thousands of real GDELT rows dated to
  // midnight UTC of recent days, so a days-wide window + LIMIT would be
  // saturated by them and never reach our rows. A tight minutes-wide window
  // around `now` is empty of that bulk history, isolating our rows for an exact
  // assertion while still exercising the real ts-range + source-filter SQL path.
  const minAgo = (n) => now - n * 60_000;
  const feed = {
    asam: [
      {
        reference: `${TEST_REF_PREFIX}001`,
        hostility: 'Boarding',
        victim: 'Bulk carrier',
        aggressor: 'Robbers',
        navArea: 'XI',
        subreg: '71',
        date: minAgo(1),
        latitude: 1.3667,
        longitude: 104.5,
        description: 'Round-trip incident one.',
      },
      {
        reference: `${TEST_REF_PREFIX}002`,
        hostility: 'Robbery',
        victim: 'Tanker',
        date: minAgo(2),
        latitude: 6.3,
        longitude: 3.4,
        description: 'Round-trip incident two.',
      },
      // Invalid (null island) — must be dropped by parseAsamFeed, never inserted.
      {
        reference: `${TEST_REF_PREFIX}BAD`,
        date: minAgo(1),
        latitude: 0,
        longitude: 0,
      },
    ],
  };

  // Tight window around the test rows (last 10 min → 1 min ahead): wide enough
  // to contain both incidents, narrow enough to exclude the live table's bulk
  // GDELT/GDACS history (dated to midnight UTC / specific earlier hours).
  const winStart = now - 10 * 60_000;
  const winEnd = now + 60_000;

  const cleanup = async () =>
    pool.query("DELETE FROM events WHERE source = 'asam' AND source_event_id LIKE $1", [
      `${TEST_REF_PREFIX}%`,
    ]);

  beforeAll(async () => {
    pool = createPool();
    await bootstrapSchema(pool); // CREATE TABLE IF NOT EXISTS events (idempotent)
    await cleanup();
  });

  afterAll(async () => {
    if (pool) {
      try {
        await cleanup();
      } catch {
        /* best effort */
      }
      await pool.end();
    }
  });

  it('parseAsamFeed → upsertEvents inserts only the valid incidents', async () => {
    const events = parseAsamFeed(feed);
    expect(events).toHaveLength(2); // the null-island row is dropped pre-insert
    const inserted = await upsertEvents(pool, events);
    expect(inserted).toBe(2);
  });

  it('upsertEvents is idempotent on re-poll (ON CONFLICT DO NOTHING)', async () => {
    const events = parseAsamFeed(feed);
    const inserted = await upsertEvents(pool, events);
    expect(inserted).toBe(0);
  });

  it("getEventsWindow surfaces the piracy rows for source='asam', newest-first", async () => {
    const rows = await getEventsWindow(pool, {
      startMs: winStart,
      endMs: winEnd,
      sources: ['asam'],
      limit: 1000,
    });
    const mine = rows
      .map(eventRowToWire)
      .filter((w) => w.id.startsWith(TEST_REF_PREFIX));
    expect(mine.map((w) => w.id)).toEqual([`${TEST_REF_PREFIX}001`, `${TEST_REF_PREFIX}002`]); // ts DESC

    const first = mine[0];
    expect(first.source).toBe('asam');
    expect(first.category).toBe('Boarding');
    expect(first.title).toBe('Boarding — Bulk carrier');
    expect(first.lat).toBeCloseTo(1.3667, 4);
    expect(first.lon).toBeCloseTo(104.5, 4);
    expect(first.raw).toMatchObject({ navArea: 'XI', subreg: '71', victim: 'Bulk carrier' });
  });

  it("the default (no-sources) window also includes 'asam' rows", async () => {
    const rows = await getEventsWindow(pool, {
      startMs: winStart,
      endMs: winEnd,
      limit: 5000, // sources omitted → defaults to all EVENT_SOURCES (incl. 'asam')
    });
    const mineCount = rows.filter((r) => String(r.source_event_id).startsWith(TEST_REF_PREFIX)).length;
    expect(mineCount).toBe(2);
  });
});
