// @vitest-environment node
//
// Tests for proxy/militaryBases.mjs (OSM Overpass "Military Bases" layer).
//
//   • Pure kind derivation: deriveKind (military=* value, else "military" for
//     landuse=military, else null → dropped).
//   • Pure element normalization: normalizeOverpassElement across node (lat/lon
//     direct) and way/relation (center centroid from `out center`), the name /
//     name:en fallback, and the coordinate/military-tag guards.
//   • Pure response normalization: normalizeOverpassResponse on a representative
//     mixed fixture (node + way + relation), incl. de-duplication by id.
//   • Orchestration: never-throw doFetch + serve-stale, the fallback-mirror hop
//     (primary 5xx → fallback 200), the 429 backoff window, and the empty guard.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  deriveKind,
  normalizeOverpassElement,
  normalizeOverpassResponse,
  normalizeFallbackGeoJson,
  FALLBACK_BASES,
  getMilitaryBasesData,
  refreshMilitaryBasesData,
  isMilitaryBasesCacheStale,
  setMilitaryBasesPool,
  hydrateMilitaryBasesFromDb,
  persistMilitaryBasesIfWarm,
  MILITARY_BASES_CACHE_TTL_MS,
  MILITARY_BASES_COLD_RETRY_MS,
  OVERPASS_ENDPOINTS,
  __setMilitaryBasesFetcherForTest,
  __resetMilitaryBasesCacheForTest,
} from '../militaryBases.mjs';
import { MILITARY_BASES_FALLBACK_GEOJSON } from '../militaryBasesFallback.mjs';
import { readMilitaryBasesCache, writeMilitaryBasesCache } from '../db/queries.mjs';
import { createPool, bootstrapSchema } from '../db/pool.mjs';

// A representative Overpass JSON response: a tagged node (lat/lon direct), a way
// and a relation (centroid via `out center`), a non-military node (dropped), a
// way missing a center (dropped), and a duplicate id (de-duplicated).
const OVERPASS_FIXTURE = {
  version: 0.6,
  generator: 'Overpass API',
  elements: [
    { type: 'node', id: 1001, lat: 36.236, lon: -115.034, tags: { military: 'base', name: 'Nellis AFB' } },
    { type: 'way', id: 2002, center: { lat: 51.06, lon: 1.18 }, tags: { military: 'airfield', name: 'RAF Example' } },
    { type: 'relation', id: 3003, center: { lat: 38.87, lon: -77.05 }, tags: { landuse: 'military', 'name:en': 'Big Reservation' } },
    { type: 'node', id: 4004, lat: 10, lon: 10, tags: { amenity: 'cafe' } }, // not military → dropped
    { type: 'way', id: 5005, tags: { military: 'barracks' } }, // no center → dropped
    { type: 'node', id: 1001, lat: 36.236, lon: -115.034, tags: { military: 'base', name: 'Nellis AFB (dup)' } }, // dup id
  ],
};

/** Build a successful upstream response for the injected fetcher. */
const ok = (obj) => async () => ({ statusCode: 200, headers: {}, text: JSON.stringify(obj) });

beforeEach(() => {
  __resetMilitaryBasesCacheForTest();
});

afterEach(() => {
  __setMilitaryBasesFetcherForTest(null);
  __resetMilitaryBasesCacheForTest();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// deriveKind
// ---------------------------------------------------------------------------

describe('deriveKind', () => {
  it('returns the military=* value verbatim', () => {
    expect(deriveKind({ military: 'base' })).toBe('base');
    expect(deriveKind({ military: 'airfield' })).toBe('airfield');
    expect(deriveKind({ military: 'naval_base' })).toBe('naval_base');
    expect(deriveKind({ military: 'barracks' })).toBe('barracks');
  });

  it('maps landuse=military to "military"', () => {
    expect(deriveKind({ landuse: 'military' })).toBe('military');
  });

  it('returns null for non-military or missing tags', () => {
    expect(deriveKind({ amenity: 'cafe' })).toBeNull();
    expect(deriveKind({})).toBeNull();
    expect(deriveKind(undefined)).toBeNull();
    expect(deriveKind(null)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// normalizeOverpassElement
// ---------------------------------------------------------------------------

describe('normalizeOverpassElement', () => {
  it('normalizes a node using its direct lat/lon', () => {
    expect(
      normalizeOverpassElement({ type: 'node', id: 1001, lat: 36.236, lon: -115.034, tags: { military: 'base', name: 'Nellis AFB' } }),
    ).toEqual({ id: 'node/1001', name: 'Nellis AFB', kind: 'base', lat: 36.236, lon: -115.034 });
  });

  it('normalizes a way using its center centroid', () => {
    expect(
      normalizeOverpassElement({ type: 'way', id: 2002, center: { lat: 51.06, lon: 1.18 }, tags: { military: 'airfield' } }),
    ).toEqual({ id: 'way/2002', name: null, kind: 'airfield', lat: 51.06, lon: 1.18 });
  });

  it('normalizes a relation using its center, with the name:en fallback', () => {
    expect(
      normalizeOverpassElement({ type: 'relation', id: 3003, center: { lat: 38.87, lon: -77.05 }, tags: { landuse: 'military', 'name:en': 'Big Reservation' } }),
    ).toEqual({ id: 'relation/3003', name: 'Big Reservation', kind: 'military', lat: 38.87, lon: -77.05 });
  });

  it('drops a way that has no center centroid', () => {
    expect(normalizeOverpassElement({ type: 'way', id: 5005, tags: { military: 'barracks' } })).toBeNull();
  });

  it('drops an element with no military tag', () => {
    expect(normalizeOverpassElement({ type: 'node', id: 4004, lat: 10, lon: 10, tags: { amenity: 'cafe' } })).toBeNull();
  });

  it('is defensive against malformed input', () => {
    expect(normalizeOverpassElement(null)).toBeNull();
    expect(normalizeOverpassElement(42)).toBeNull();
    expect(normalizeOverpassElement({})).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// normalizeOverpassResponse
// ---------------------------------------------------------------------------

describe('normalizeOverpassResponse', () => {
  it('keeps military node/way/relation elements, dropping the rest and de-duping by id', () => {
    const { bases } = normalizeOverpassResponse(OVERPASS_FIXTURE);
    expect(bases.map((b) => b.id)).toEqual(['node/1001', 'way/2002', 'relation/3003']);
    expect(bases.map((b) => b.kind)).toEqual(['base', 'airfield', 'military']);
    // The dup id keeps the FIRST occurrence's name.
    expect(bases[0].name).toBe('Nellis AFB');
  });

  it('accepts a bare elements array', () => {
    const { bases } = normalizeOverpassResponse(OVERPASS_FIXTURE.elements);
    expect(bases).toHaveLength(3);
  });

  it('returns { bases: [] } for malformed input', () => {
    expect(normalizeOverpassResponse(null)).toEqual({ bases: [] });
    expect(normalizeOverpassResponse({})).toEqual({ bases: [] });
    expect(normalizeOverpassResponse({ elements: 'nope' })).toEqual({ bases: [] });
  });
});

// ---------------------------------------------------------------------------
// Orchestration (injected fetcher seam)
// ---------------------------------------------------------------------------

describe('military-bases cache orchestration', () => {
  it('serves the static fallback (never empty) before the first fetch, then the parsed snapshot after refresh', async () => {
    __setMilitaryBasesFetcherForTest(ok(OVERPASS_FIXTURE));

    // Before any live/durable result: the never-empty static fallback is served,
    // with fetchedAt:null (which keeps the cold-retry cadence active).
    const before = getMilitaryBasesData();
    expect(before.fetchedAt).toBeNull();
    expect(before.bases.length).toBeGreaterThan(0);
    expect(before.bases).toEqual(FALLBACK_BASES);

    const result = await refreshMilitaryBasesData();
    expect(result.bases).toHaveLength(3);
    expect(result.fetchedAt).toBeTypeOf('number');
    // A real result supersedes the fallback.
    expect(getMilitaryBasesData().bases.map((b) => b.id)).toEqual(['node/1001', 'way/2002', 'relation/3003']);
  });

  it('falls back to the mirror when the primary endpoint fails', async () => {
    const hits = [];
    __setMilitaryBasesFetcherForTest(async (endpoint) => {
      hits.push(endpoint);
      if (endpoint === OVERPASS_ENDPOINTS[0]) {
        return { statusCode: 504, headers: {}, text: 'gateway timeout' };
      }
      return { statusCode: 200, headers: {}, text: JSON.stringify(OVERPASS_FIXTURE) };
    });

    const result = await refreshMilitaryBasesData();
    expect(result.bases).toHaveLength(3); // served from the fallback mirror
    expect(hits[0]).toBe(OVERPASS_ENDPOINTS[0]);
    expect(hits[1]).toBe(OVERPASS_ENDPOINTS[1]);
  });

  it('serve-stale: a transport error across mirrors keeps the last good snapshot', async () => {
    __setMilitaryBasesFetcherForTest(ok(OVERPASS_FIXTURE));
    await refreshMilitaryBasesData();
    expect(getMilitaryBasesData().bases).toHaveLength(3);

    __setMilitaryBasesFetcherForTest(async () => { throw new Error('ETIMEDOUT overpass'); });
    const result = await refreshMilitaryBasesData();
    expect(result.bases).toHaveLength(3); // unchanged
  });

  it('honors a 429 across mirrors with a backoff window and stops hitting upstream', async () => {
    let calls = 0;
    __setMilitaryBasesFetcherForTest(async () => {
      calls += 1;
      return { statusCode: 429, headers: { 'retry-after': '30' }, text: '' };
    });

    await refreshMilitaryBasesData(); // tries both mirrors → 429, arms backoff
    expect(calls).toBe(OVERPASS_ENDPOINTS.length);
    await refreshMilitaryBasesData(); // within backoff → no upstream calls
    expect(calls).toBe(OVERPASS_ENDPOINTS.length);
    // No real success → the never-empty fallback is served (fetchedAt still null).
    const served = getMilitaryBasesData();
    expect(served.fetchedAt).toBeNull();
    expect(served.bases).toEqual(FALLBACK_BASES);
  });

  it('does NOT zero a good cache when a 200 parses to 0 bases', async () => {
    __setMilitaryBasesFetcherForTest(ok(OVERPASS_FIXTURE));
    await refreshMilitaryBasesData();
    __setMilitaryBasesFetcherForTest(ok({ elements: [] }));
    const result = await refreshMilitaryBasesData();
    expect(result.bases).toHaveLength(3);
  });

  it('isMilitaryBasesCacheStale flips with the 7-day TTL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(3_000_000);
    __setMilitaryBasesFetcherForTest(ok(OVERPASS_FIXTURE));
    await refreshMilitaryBasesData();
    expect(isMilitaryBasesCacheStale()).toBe(false);

    vi.setSystemTime(3_000_000 + MILITARY_BASES_CACHE_TTL_MS + 1);
    expect(isMilitaryBasesCacheStale()).toBe(true);
  });

  it('cold cache re-attempts on the short cadence (not the hourly warm cadence)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(5_000_000);

    let calls = 0;
    __setMilitaryBasesFetcherForTest(async () => {
      calls += 1;
      throw new Error('ETIMEDOUT overpass');
    });

    // Cold + first attempt: tries every mirror, all fail → cache stays cold.
    await refreshMilitaryBasesData();
    const afterFirstAttempt = calls;
    expect(afterFirstAttempt).toBe(OVERPASS_ENDPOINTS.length);
    expect(getMilitaryBasesData().fetchedAt).toBeNull();

    // Within the cold-retry window a read does NOT kick off a new attempt.
    vi.setSystemTime(5_000_000 + Math.floor(MILITARY_BASES_COLD_RETRY_MS / 2));
    getMilitaryBasesData();
    expect(calls).toBe(afterFirstAttempt);

    // Past the cold-retry window a read DOES kick off a fresh background attempt
    // (the first mirror is invoked synchronously as the fetch loop starts).
    vi.setSystemTime(5_000_000 + MILITARY_BASES_COLD_RETRY_MS + 1000);
    getMilitaryBasesData();
    expect(calls).toBeGreaterThan(afterFirstAttempt);

    // Settle the in-flight fire-and-forget refresh deterministically.
    await refreshMilitaryBasesData();
  });
});

// ---------------------------------------------------------------------------
// Static fallback GeoJSON normalization (pure — no DB, no network). Proves the
// never-empty guarantee: even with zero Overpass success the layer has data.
// ---------------------------------------------------------------------------

describe('normalizeFallbackGeoJson', () => {
  it('normalizes Point features ([lon,lat] → lat/lon) keeping id/name/kind', () => {
    const bases = normalizeFallbackGeoJson({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: 'fallback/example',
          properties: { name: 'Example Base', kind: 'naval_base' },
          geometry: { type: 'Point', coordinates: [12.5, -7.25] },
        },
      ],
    });
    expect(bases).toEqual([{ id: 'fallback/example', name: 'Example Base', kind: 'naval_base', lat: -7.25, lon: 12.5 }]);
  });

  it('drops features missing id / kind / a valid coordinate, and de-dupes by id', () => {
    const bases = normalizeFallbackGeoJson({
      features: [
        { type: 'Feature', id: 'fallback/a', properties: { kind: 'base' }, geometry: { type: 'Point', coordinates: [1, 2] } },
        { type: 'Feature', id: '', properties: { kind: 'base' }, geometry: { type: 'Point', coordinates: [1, 2] } }, // no id
        { type: 'Feature', id: 'fallback/b', properties: {}, geometry: { type: 'Point', coordinates: [1, 2] } }, // no kind
        { type: 'Feature', id: 'fallback/c', properties: { kind: 'base' }, geometry: { type: 'Point', coordinates: [999, 2] } }, // bad lon
        { type: 'Feature', id: 'fallback/a', properties: { kind: 'base' }, geometry: { type: 'Point', coordinates: [3, 4] } }, // dup id
      ],
    });
    expect(bases.map((b) => b.id)).toEqual(['fallback/a']);
  });

  it('returns [] for malformed input', () => {
    expect(normalizeFallbackGeoJson(null)).toEqual([]);
    expect(normalizeFallbackGeoJson({})).toEqual([]);
    expect(normalizeFallbackGeoJson({ features: 'nope' })).toEqual([]);
  });
});

describe('FALLBACK_BASES (the committed dataset)', () => {
  it('is a non-empty, coordinate-valid, military-tagged, de-duplicated set', () => {
    expect(FALLBACK_BASES.length).toBeGreaterThan(50);
    const ids = new Set();
    for (const b of FALLBACK_BASES) {
      expect(b.id).toMatch(/^fallback\//); // namespaced away from OSM ids
      expect(typeof b.kind).toBe('string');
      expect(b.kind.length).toBeGreaterThan(0);
      expect(Number.isFinite(b.lat) && b.lat >= -90 && b.lat <= 90).toBe(true);
      expect(Number.isFinite(b.lon) && b.lon >= -180 && b.lon <= 180).toBe(true);
      expect(ids.has(b.id)).toBe(false);
      ids.add(b.id);
    }
  });

  it('matches the normalized FeatureCollection it is derived from', () => {
    expect(FALLBACK_BASES).toEqual(normalizeFallbackGeoJson(MILITARY_BASES_FALLBACK_GEOJSON));
  });

  it('is what getMilitaryBasesData serves while the cache is cold (never empty)', () => {
    const served = getMilitaryBasesData();
    expect(served.fetchedAt).toBeNull();
    expect(served.bases).toEqual(FALLBACK_BASES);
  });
});

// ---------------------------------------------------------------------------
// Durable-cache wiring guards (pure — pool not set → safe no-ops).
// ---------------------------------------------------------------------------

describe('durable-cache wiring without a pool', () => {
  it('hydrate is a no-op (returns false) and persistIfWarm returns 0 when no pool is wired', async () => {
    expect(await hydrateMilitaryBasesFromDb()).toBe(false);
    expect(await persistMilitaryBasesIfWarm()).toBe(0);
    // Still serves the fallback — wiring absence never empties the layer.
    expect(getMilitaryBasesData().bases).toEqual(FALLBACK_BASES);
  });
});

// ===========================================================================
// LIVE DB ROUND-TRIP — durable military_bases_cache persist + hydrate.
//   Skipped unless POSTGRES_* points at a reachable database. The cache is a
//   singleton (id=1) disposable snapshot, so the test cleans the row before and
//   after (it is re-populated by the proxy on the next successful fetch).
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

describe.skipIf(!dbOk)('military_bases durable cache — live DB round-trip', () => {
  let pool;

  const SNAPSHOT = [
    { id: 'way/1001', name: 'Test Naval Base', kind: 'naval_base', lat: 36.94, lon: -76.32 },
    { id: 'node/1002', name: 'Test Airfield', kind: 'airfield', lat: 51.06, lon: 1.18 },
  ];

  const clearRow = () => pool.query('DELETE FROM military_bases_cache WHERE id = 1');

  beforeEach(async () => {
    __resetMilitaryBasesCacheForTest();
  });

  beforeAll(async () => {
    pool = createPool();
    await bootstrapSchema(pool); // CREATE TABLE IF NOT EXISTS military_bases_cache
    await clearRow();
  });

  afterAll(async () => {
    if (pool) {
      try {
        await clearRow();
      } catch {
        /* best effort */
      }
      await pool.end();
    }
  });

  it('writeMilitaryBasesCache → readMilitaryBasesCache round-trips the snapshot + fetchedAt', async () => {
    await clearRow();
    const fetchedAt = Date.now() - 5_000;
    const written = await writeMilitaryBasesCache(pool, SNAPSHOT, fetchedAt);
    expect(written).toBe(1);

    const read = await readMilitaryBasesCache(pool);
    expect(read.bases).toEqual(SNAPSHOT);
    // Round-trips to ~the same instant (TIMESTAMPTZ → ms; allow sub-second drift).
    expect(Math.abs(read.fetchedAt - fetchedAt)).toBeLessThan(1000);
  });

  it('writeMilitaryBasesCache upserts the singleton row (replaces, never duplicates)', async () => {
    await writeMilitaryBasesCache(pool, SNAPSHOT, Date.now());
    await writeMilitaryBasesCache(pool, [SNAPSHOT[0]], Date.now());
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM military_bases_cache');
    expect(rows[0].n).toBe(1);
    const read = await readMilitaryBasesCache(pool);
    expect(read.bases).toEqual([SNAPSHOT[0]]);
  });

  it('skips persisting an empty snapshot (durable cache only holds real data)', async () => {
    await clearRow();
    expect(await writeMilitaryBasesCache(pool, [], Date.now())).toBe(0);
    expect(await readMilitaryBasesCache(pool)).toBeNull();
  });

  it('hydrateMilitaryBasesFromDb repopulates a cold in-memory cache → getMilitaryBasesData serves DB data (not fallback)', async () => {
    const fetchedAt = Date.now() - 60_000;
    await writeMilitaryBasesCache(pool, SNAPSHOT, fetchedAt);

    setMilitaryBasesPool(pool);
    const adopted = await hydrateMilitaryBasesFromDb(pool);
    expect(adopted).toBe(true);

    const served = getMilitaryBasesData();
    expect(served.bases).toEqual(SNAPSHOT); // durable data supersedes the fallback
    expect(served.fetchedAt).toBeTypeOf('number');
  });

  it('a successful fetch with a wired pool persists durably (survives a simulated restart)', async () => {
    await clearRow();
    setMilitaryBasesPool(pool);
    __setMilitaryBasesFetcherForTest(ok(OVERPASS_FIXTURE));

    await refreshMilitaryBasesData();
    // doFetch's persist is fire-and-forget; persistMilitaryBasesIfWarm awaits the write.
    const wrote = await persistMilitaryBasesIfWarm(pool);
    expect(wrote).toBe(1);

    // Simulate a restart: wipe memory, then hydrate from the durable row.
    __resetMilitaryBasesCacheForTest();
    expect(getMilitaryBasesData().fetchedAt).toBeNull(); // cold → fallback

    setMilitaryBasesPool(pool);
    expect(await hydrateMilitaryBasesFromDb(pool)).toBe(true);
    expect(getMilitaryBasesData().bases.map((b) => b.id)).toEqual(['node/1001', 'way/2002', 'relation/3003']);
  });
});
