// @vitest-environment node
/**
 * Tests for the Liveuamap conflict-news collector — the backend that scrapes the
 * embedded marker blob from liveuamap.com and feeds it into the unified `events`
 * store for /api/events/window replay (source = 'liveuamap').
 *
 * Two layers, all exercising REAL code paths (no mocks):
 *
 *   1. Pure unit tests (always run, no DB / no network):
 *      - parseLiveuamapTimestampMs  — Unix-seconds→ms, ms passthrough, junk/old→NaN
 *      - decodeLiveuamapPayload     — locate + base64-decode + JSON.parse the blob
 *      - extractLiveuamapVenues     — { venues:[] } envelope / bare array / shapeless
 *      - liveuamapVenueToStoreEvent — field mapping + bad/missing-coord, null-island,
 *                                     bad-timestamp & missing-id drops
 *      - parseLiveuamapVenues       — filter + de-dupe on the marker id
 *      - parseLiveuamapHtml         — full page→events pipeline (blob absent ⇒ [])
 *      - EVENT_SOURCES/parseEventSources now admit 'liveuamap' (window plumbing)
 *
 *   2. Live DB round-trip (skipped unless POSTGRES_* points at a reachable DB):
 *      parseLiveuamapVenues → upsertEvents (source='liveuamap') → getEventsWindow,
 *      plus the SOURCE-SCOPED rolling prune (pruneEventsBySource) that gives the
 *      live-only Liveuamap feed its self-accreted 7-day window. Isolated under
 *      VITEST- ids and self-cleaning (non-destructive to any real liveuamap rows).
 *
 * Fixtures are REAL-SHAPED: the venue records mirror the marker objects actually
 * embedded in liveuamap.com's HTML on 2026-06 — numeric `id`, string `lat`/`lng`,
 * Unix-SECONDS `timestamp`, `name`/`location`/`link`/`source`/`cat_id`/`color_id`.
 * The HTML fixture re-creates the page exactly as Liveuamap ships it: the JSON
 * payload base64-encoded into a quoted, rotating-named JS variable.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  parseLiveuamapTimestampMs,
  decodeLiveuamapPayload,
  extractLiveuamapVenues,
  liveuamapVenueToStoreEvent,
  parseLiveuamapVenues,
  parseLiveuamapHtml,
} from '../liveuamapCollector.mjs';
import {
  EVENT_SOURCES,
  parseEventSources,
  upsertEvents,
  getEventsWindow,
  eventRowToWire,
  pruneEventsBySource,
} from '../queries.mjs';
import { createPool, bootstrapSchema } from '../pool.mjs';

// ---------------------------------------------------------------------------
// Real-shaped fixtures — verbatim marker shape from the embedded blob.
// ---------------------------------------------------------------------------

const VENUE_A = {
  id: 22845845,
  name: 'Death toll of Russian missile strike in Dnipro city increase',
  lat: '48.4253600',
  lng: '35.0002100',
  timestamp: 1780385700, // Unix SECONDS
  time: '23 hour ago',
  link: 'https://liveuamap.com/en/2026/2-june-07-death-toll-of-russian-missile-strike-in-dnipro',
  source: 'https://t.me/dnipropetrovskaODA/29914',
  location: 'Dnipropetrovsk Oblast, Ukraine',
  cat_id: 7,
  color_id: 2,
};

const VENUE_B = {
  id: 22845999,
  name: 'Explosions reported in Kharkiv amid drone attack',
  lat: '49.9935000',
  lng: '36.2304000',
  timestamp: 1780389300,
  time: '22 hour ago',
  link: 'https://liveuamap.com/en/2026/2-june-explosions-reported-in-kharkiv',
  source: 'https://t.me/kharkivlife/88123',
  location: 'Kharkiv Oblast, Ukraine',
  cat_id: 3,
  color_id: 1,
};

/**
 * Re-create a Liveuamap HTML page the way the site actually ships it: the marker
 * JSON, base64-encoded, assigned to a (rotating-named) quoted JS variable. base64
 * of a JSON object starting with `{"` always begins with `eyJ`, which is what the
 * decoder keys on (independent of the variable name).
 */
function makeLiveuamapHtml(payload, varName = 'ovens') {
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
  return `<!doctype html><html><head><title>Live Map</title></head><body>
    <div id="map"></div>
    <script>window.__INIT__=1; var ${varName} = '${b64}'; initMap(${varName});</script>
  </body></html>`;
}

const FULL_PAYLOAD = {
  last: 22845999,
  amount: 2,
  globaltime: 1780389400,
  venues: [VENUE_A, VENUE_B],
};

// ===========================================================================
// 1. PURE UNIT TESTS — parseLiveuamapTimestampMs
// ===========================================================================

describe('parseLiveuamapTimestampMs', () => {
  it('multiplies Unix SECONDS up to ms', () => {
    expect(parseLiveuamapTimestampMs(1780385700)).toBe(1780385700 * 1000);
  });

  it('accepts a numeric string in seconds', () => {
    expect(parseLiveuamapTimestampMs('1780385700')).toBe(1780385700 * 1000);
  });

  it('passes an already-ms value through unchanged', () => {
    const ms = 1780385700000;
    expect(parseLiveuamapTimestampMs(ms)).toBe(ms);
  });

  it('rejects an implausibly small number (would map to 1970)', () => {
    expect(Number.isNaN(parseLiveuamapTimestampMs(0))).toBe(true);
    expect(Number.isNaN(parseLiveuamapTimestampMs(1234))).toBe(true);
  });

  it('rejects negative / non-numeric / absent values', () => {
    expect(Number.isNaN(parseLiveuamapTimestampMs(-5))).toBe(true);
    expect(Number.isNaN(parseLiveuamapTimestampMs('abc'))).toBe(true);
    expect(Number.isNaN(parseLiveuamapTimestampMs(''))).toBe(true);
    expect(Number.isNaN(parseLiveuamapTimestampMs(null))).toBe(true);
    expect(Number.isNaN(parseLiveuamapTimestampMs(undefined))).toBe(true);
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — decodeLiveuamapPayload (base64 blob extraction)
// ===========================================================================

describe('decodeLiveuamapPayload', () => {
  it('locates, base64-decodes and JSON-parses the embedded blob', () => {
    const payload = decodeLiveuamapPayload(makeLiveuamapHtml(FULL_PAYLOAD));
    expect(payload).not.toBeNull();
    expect(payload.amount).toBe(2);
    expect(payload.venues).toHaveLength(2);
    expect(payload.venues[0].id).toBe(22845845);
  });

  it('finds the blob regardless of the (rotating) variable name', () => {
    const payload = decodeLiveuamapPayload(makeLiveuamapHtml(FULL_PAYLOAD, 'zX9qabc'));
    expect(payload).not.toBeNull();
    expect(payload.venues).toHaveLength(2);
  });

  it('returns null when no blob is present (challenge page / markup change)', () => {
    expect(decodeLiveuamapPayload('<html><body>Just a wall.</body></html>')).toBeNull();
  });

  it('ignores a too-short eyJ run (below the 200-char threshold)', () => {
    // base64 of {"aaa":1} — starts with eyJ but is far under 200 chars.
    const shortB64 = Buffer.from('{"aaa":1}', 'utf8').toString('base64');
    expect(shortB64.startsWith('eyJ')).toBe(true);
    expect(decodeLiveuamapPayload(`<script>var q = '${shortB64}';</script>`)).toBeNull();
  });

  it('returns null for non-string / empty input', () => {
    expect(decodeLiveuamapPayload(null)).toBeNull();
    expect(decodeLiveuamapPayload(undefined)).toBeNull();
    expect(decodeLiveuamapPayload(42)).toBeNull();
    expect(decodeLiveuamapPayload('')).toBeNull();
  });

  it('returns null when the matched blob does not decode to JSON', () => {
    // 200+ base64 chars starting with eyJ but decoding to non-JSON garbage.
    const junk = 'eyJ' + 'A'.repeat(240);
    expect(decodeLiveuamapPayload(`<script>var q = '${junk}';</script>`)).toBeNull();
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — extractLiveuamapVenues
// ===========================================================================

describe('extractLiveuamapVenues', () => {
  it('pulls the array out of the { venues: [...] } envelope', () => {
    const venues = extractLiveuamapVenues(FULL_PAYLOAD);
    expect(venues).toHaveLength(2);
    expect(venues[0].id).toBe(22845845);
  });

  it('accepts a bare top-level array', () => {
    expect(extractLiveuamapVenues([VENUE_A])).toHaveLength(1);
  });

  it('returns [] for null / non-object / shapeless input', () => {
    expect(extractLiveuamapVenues(null)).toEqual([]);
    expect(extractLiveuamapVenues(42)).toEqual([]);
    expect(extractLiveuamapVenues({})).toEqual([]);
    expect(extractLiveuamapVenues({ nope: [1, 2] })).toEqual([]);
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — liveuamapVenueToStoreEvent (field mapping)
// ===========================================================================

describe('liveuamapVenueToStoreEvent', () => {
  it('maps a full marker to the store shape', () => {
    const row = liveuamapVenueToStoreEvent(VENUE_A);
    expect(row).toMatchObject({
      source: 'liveuamap',
      sourceEventId: '22845845',
      ts: 1780385700 * 1000,
      lat: 48.42536,
      lon: 35.00021,
      category: '7',
      title: 'Death toll of Russian missile strike in Dnipro city increase',
      summary: 'Dnipropetrovsk Oblast, Ukraine',
      severity: null,
      url: 'https://liveuamap.com/en/2026/2-june-07-death-toll-of-russian-missile-strike-in-dnipro',
    });
    expect(row.raw).toMatchObject({
      origin: 'https://t.me/dnipropetrovskaODA/29914',
      location: 'Dnipropetrovsk Oblast, Ukraine',
      catId: '7',
      colorId: 2,
      timeAgo: '23 hour ago',
    });
  });

  it('coerces string coordinates and reads longitude from `lng`', () => {
    const row = liveuamapVenueToStoreEvent(VENUE_B);
    expect(row.lat).toBeCloseTo(49.9935, 4);
    expect(row.lon).toBeCloseTo(36.2304, 4);
  });

  it('falls back to a synthetic title when `name` is absent', () => {
    const row = liveuamapVenueToStoreEvent({
      id: 555,
      lat: '45',
      lng: '35',
      timestamp: 1780385700,
    });
    expect(row.title).toBe('Liveuamap 555');
    expect(row.category).toBeNull();
    expect(row.summary).toBeNull();
  });

  // --- drop conditions ------------------------------------------------------

  it('returns null when the id is missing (no dedup key)', () => {
    expect(
      liveuamapVenueToStoreEvent({ lat: '45', lng: '35', timestamp: 1780385700 }),
    ).toBeNull();
  });

  it('returns null when coordinates are missing or non-numeric', () => {
    expect(liveuamapVenueToStoreEvent({ id: 1, timestamp: 1780385700 })).toBeNull();
    expect(
      liveuamapVenueToStoreEvent({ id: 1, lat: 'abc', lng: 'xyz', timestamp: 1780385700 }),
    ).toBeNull();
  });

  it('returns null at the null island (0,0)', () => {
    expect(
      liveuamapVenueToStoreEvent({ id: 1, lat: '0', lng: '0', timestamp: 1780385700 }),
    ).toBeNull();
  });

  it('returns null for out-of-range coordinates', () => {
    expect(
      liveuamapVenueToStoreEvent({ id: 1, lat: '95', lng: '35', timestamp: 1780385700 }),
    ).toBeNull();
    expect(
      liveuamapVenueToStoreEvent({ id: 1, lat: '45', lng: '200', timestamp: 1780385700 }),
    ).toBeNull();
  });

  it('returns null when the timestamp is missing / junk / implausibly old', () => {
    expect(liveuamapVenueToStoreEvent({ id: 1, lat: '45', lng: '35' })).toBeNull();
    expect(
      liveuamapVenueToStoreEvent({ id: 1, lat: '45', lng: '35', timestamp: 'xyz' }),
    ).toBeNull();
    expect(
      liveuamapVenueToStoreEvent({ id: 1, lat: '45', lng: '35', timestamp: 0 }),
    ).toBeNull();
  });

  it('returns null for null / non-object input', () => {
    expect(liveuamapVenueToStoreEvent(null)).toBeNull();
    expect(liveuamapVenueToStoreEvent('string')).toBeNull();
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — parseLiveuamapVenues (filter + de-dupe)
// ===========================================================================

describe('parseLiveuamapVenues', () => {
  it('parses a full payload, keeping valid markers in order', () => {
    const events = parseLiveuamapVenues(FULL_PAYLOAD);
    expect(events).toHaveLength(2);
    expect(events.map((e) => e.sourceEventId)).toEqual(['22845845', '22845999']);
    expect(events.every((e) => e.source === 'liveuamap')).toBe(true);
  });

  it('drops invalid markers (bad coords / no id / bad ts) but keeps the good ones', () => {
    const events = parseLiveuamapVenues({
      venues: [
        VENUE_A,
        { id: 1, lat: '0', lng: '0', timestamp: 1780385700 }, // null island
        { lat: '1', lng: '2', timestamp: 1780385700 }, // no id
        { id: 2, lat: '1', lng: '2', timestamp: 'nope' }, // bad ts
        VENUE_B,
      ],
    });
    expect(events.map((e) => e.sourceEventId)).toEqual(['22845845', '22845999']);
  });

  it('de-dupes a repeated marker id within one batch', () => {
    const events = parseLiveuamapVenues({ venues: [VENUE_A, { ...VENUE_A }, VENUE_B] });
    expect(events).toHaveLength(2);
  });

  it('returns [] for an empty / shapeless payload', () => {
    expect(parseLiveuamapVenues({})).toEqual([]);
    expect(parseLiveuamapVenues(null)).toEqual([]);
    expect(parseLiveuamapVenues({ venues: [] })).toEqual([]);
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — parseLiveuamapHtml (full page → events pipeline)
// ===========================================================================

describe('parseLiveuamapHtml', () => {
  it('decodes the embedded blob and returns the deduped markers', () => {
    const events = parseLiveuamapHtml(makeLiveuamapHtml(FULL_PAYLOAD));
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ source: 'liveuamap', sourceEventId: '22845845' });
  });

  it('returns [] when the blob is absent (never throws)', () => {
    expect(parseLiveuamapHtml('<html><body>nothing here</body></html>')).toEqual([]);
    expect(parseLiveuamapHtml('')).toEqual([]);
  });
});

// ===========================================================================
// 1. PURE UNIT TESTS — events-window plumbing now admits 'liveuamap'
// ===========================================================================

describe("events window plumbing admits 'liveuamap'", () => {
  it("EVENT_SOURCES includes 'liveuamap'", () => {
    expect(EVENT_SOURCES).toContain('liveuamap');
  });

  it("parseEventSources accepts 'liveuamap' and defaults include it", () => {
    expect(parseEventSources('liveuamap')).toEqual(['liveuamap']);
    expect(parseEventSources(null)).toContain('liveuamap');
    expect(parseEventSources('liveuamap,gdacs')).toEqual(['liveuamap', 'gdacs']);
  });
});

// ===========================================================================
// 2. LIVE DB ROUND-TRIP — parseLiveuamapVenues → upsertEvents → getEventsWindow
//    + source-scoped prune. Skipped unless POSTGRES_* points at a reachable DB.
//    Uses the REAL 'liveuamap' source but VITEST- ids so it is isolated +
//    self-cleaning (it never touches genuine liveuamap rows).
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

// VITEST- numeric-ish ids so they round-trip as sourceEventId and are trivially
// isolated/cleaned without colliding with real Liveuamap marker ids.
const TEST_ID_PREFIX = 'VITEST-LUAM-';

describe.skipIf(!dbOk)('liveuamap events store — live DB round-trip', () => {
  let pool;
  const now = Date.now();
  // Two valid markers at RECENT, distinct timestamps (1 and 2 minutes ago) + one
  // invalid (null island) that parseLiveuamapVenues must drop. Recent epoch
  // timestamps isolate our rows from the live table's bulk GDELT history (dated
  // to midnight UTC) under a tight minutes-wide window. Liveuamap timestamps are
  // Unix SECONDS, so we feed seconds and let the normalizer scale to ms.
  const secAgo = (n) => Math.floor((now - n * 60_000) / 1000);
  const payload = {
    venues: [
      {
        id: `${TEST_ID_PREFIX}001`,
        name: 'Round-trip marker one',
        lat: '48.42536',
        lng: '35.00021',
        timestamp: secAgo(1),
        link: 'https://liveuamap.com/en/test-one',
        source: 'https://t.me/test/1',
        location: 'Dnipropetrovsk Oblast, Ukraine',
        cat_id: 7,
        color_id: 2,
      },
      {
        id: `${TEST_ID_PREFIX}002`,
        name: 'Round-trip marker two',
        lat: '49.9935',
        lng: '36.2304',
        timestamp: secAgo(2),
        link: 'https://liveuamap.com/en/test-two',
        source: 'https://t.me/test/2',
        location: 'Kharkiv Oblast, Ukraine',
        cat_id: 3,
        color_id: 1,
      },
      // Invalid (null island) — must be dropped before insert, never persisted.
      { id: `${TEST_ID_PREFIX}BAD`, lat: '0', lng: '0', timestamp: secAgo(1) },
    ],
  };

  // Tight window around the test rows (last 10 min → 1 min ahead).
  const winStart = now - 10 * 60_000;
  const winEnd = now + 60_000;

  const cleanup = async () =>
    pool.query("DELETE FROM events WHERE source = 'liveuamap' AND source_event_id LIKE $1", [
      `${TEST_ID_PREFIX}%`,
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

  it('parseLiveuamapVenues → upsertEvents inserts only the valid markers', async () => {
    const events = parseLiveuamapVenues(payload);
    expect(events).toHaveLength(2); // null-island row dropped pre-insert
    const inserted = await upsertEvents(pool, events);
    expect(inserted).toBe(2);
  });

  it('upsertEvents is idempotent on re-poll (ON CONFLICT DO NOTHING)', async () => {
    const events = parseLiveuamapVenues(payload);
    const inserted = await upsertEvents(pool, events);
    expect(inserted).toBe(0);
  });

  it("getEventsWindow surfaces the liveuamap rows for source='liveuamap', newest-first", async () => {
    const rows = await getEventsWindow(pool, {
      startMs: winStart,
      endMs: winEnd,
      sources: ['liveuamap'],
      limit: 1000,
    });
    const mine = rows.map(eventRowToWire).filter((w) => w.id.startsWith(TEST_ID_PREFIX));
    expect(mine.map((w) => w.id)).toEqual([`${TEST_ID_PREFIX}001`, `${TEST_ID_PREFIX}002`]); // ts DESC

    const first = mine[0];
    expect(first.source).toBe('liveuamap');
    expect(first.category).toBe('7');
    expect(first.title).toBe('Round-trip marker one');
    expect(first.lat).toBeCloseTo(48.42536, 4);
    expect(first.lon).toBeCloseTo(35.00021, 4);
    expect(first.raw).toMatchObject({ origin: 'https://t.me/test/1', colorId: 2 });
  });

  it("the default (no-sources) window also includes 'liveuamap' rows", async () => {
    const rows = await getEventsWindow(pool, {
      startMs: winStart,
      endMs: winEnd,
      limit: 5000, // sources omitted → defaults to all EVENT_SOURCES (incl. 'liveuamap')
    });
    const mineCount = rows.filter((r) => String(r.source_event_id).startsWith(TEST_ID_PREFIX)).length;
    expect(mineCount).toBe(2);
  });

  it('pruneEventsBySource drops only OUR aged rows, leaving recent + other sources intact', async () => {
    // Age marker 001 to 8 days old (beyond the 7-day Liveuamap horizon); 002 stays recent.
    await pool.query(
      "UPDATE events SET ingested_at = now() - interval '8 days' WHERE source = 'liveuamap' AND source_event_id = $1",
      [`${TEST_ID_PREFIX}001`],
    );

    // A foreign-source sentinel, also aged 8 days, must SURVIVE a liveuamap-scoped prune.
    await pool.query(
      `INSERT INTO events (source, source_event_id, ts, lat, lon, title, ingested_at)
       VALUES ('asam', $1, now(), 1.0, 1.0, 'sentinel', now() - interval '8 days')
       ON CONFLICT (source, source_event_id) DO UPDATE SET ingested_at = EXCLUDED.ingested_at`,
      [`${TEST_ID_PREFIX}SENTINEL`],
    );

    const pruned = await pruneEventsBySource(pool, 'liveuamap', 7);
    expect(pruned).toBeGreaterThanOrEqual(1); // at least our aged 001

    // 001 gone, 002 retained.
    const remaining = await pool.query(
      "SELECT source_event_id FROM events WHERE source = 'liveuamap' AND source_event_id LIKE $1 ORDER BY source_event_id",
      [`${TEST_ID_PREFIX}%`],
    );
    expect(remaining.rows.map((r) => r.source_event_id)).toEqual([`${TEST_ID_PREFIX}002`]);

    // Foreign-source sentinel untouched by the source-scoped prune.
    const sentinel = await pool.query(
      "SELECT 1 FROM events WHERE source = 'asam' AND source_event_id = $1",
      [`${TEST_ID_PREFIX}SENTINEL`],
    );
    expect(sentinel.rowCount).toBe(1);

    // Clean up the sentinel (cleanup() only targets source='liveuamap').
    await pool.query("DELETE FROM events WHERE source = 'asam' AND source_event_id = $1", [
      `${TEST_ID_PREFIX}SENTINEL`,
    ]);
  });
});
