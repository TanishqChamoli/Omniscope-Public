// @vitest-environment node
//
// Tests for the Tropical Cyclones source module (proxy/cyclones.mjs):
//
//   • Pure scalar helpers — basinFromId / cardinalFromDegrees /
//     saffirSimpsonCategory / classificationLabel / parseValidAtToIso.
//   • KMZ → KML → GeoJSON parsing — extractKmlFromKmz / parseKmlCoordinates /
//     parseKmlConeToGeoJson / parseKmlTrackPoints, exercised against REAL NHC
//     GIS fixtures captured live from nhc.noaa.gov (the Helene AL092024 advisory
//     #16A forecast CONE + TRACK KMZ files, saved verbatim as binary). NO mocks.
//   • normalizeStorm / normalizeCurrentStorms — the pure CurrentStorms.json →
//     compact-shape transform, against a REAL active-season CurrentStorms.json
//     (Helene / Isaac / John, 2024-09-27) AND the real EMPTY off-season payload.
//   • reduceCurrentStormsIndex — the pure fail-safe decision layer: non-2xx /
//     bad-shape / transport failure all preserve the last good cache, while an
//     empty `activeStorms: []` is accepted as authoritative.
//   • refreshCyclonesData + getCyclonesData — the full cache state machine driven
//     through INJECTED fetchers (real doFetch + reducer + normalizer + KMZ cone /
//     track enrichment, only the HTTPS transport is faked), proving end-to-end:
//       – cone + forecast-track enrichment from the real KMZ fixtures,
//       – PER-STORM best-effort fallback (a 404 GIS file → cone:null / track:[]),
//       – stale-cache-on-error fallback, and the empty-list normal case.
//   • createCyclonesCollector — registration metadata + polite-cadence invariants.

import { readFileSync } from 'node:fs';
import { describe, expect, it, beforeEach, afterEach } from 'vitest';

import {
  basinFromId,
  cardinalFromDegrees,
  saffirSimpsonCategory,
  classificationLabel,
  parseValidAtToIso,
  extractKmlFromKmz,
  parseKmlCoordinates,
  parseKmlConeToGeoJson,
  parseKmlTrackPoints,
  normalizeStorm,
  normalizeCurrentStorms,
  reduceCurrentStormsIndex,
  refreshCyclonesData,
  getCyclonesData,
  isCyclonesCacheStale,
  createCyclonesCollector,
  CYCLONES_COLLECTOR_NAME,
  CYCLONES_CACHE_TTL_MS,
  CURRENT_STORMS_URL,
  __setCyclonesFetchersForTest,
  __resetCyclonesCacheForTest,
} from '../../cyclones.mjs';
import { getCollectorState } from '../registry.mjs';

// ---------------------------------------------------------------------------
// REAL fixtures captured live from www.nhc.noaa.gov (2024-09-27 advisories)
// ---------------------------------------------------------------------------

const FIXTURE_BIN = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const FIXTURE_JSON = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

const CONE_KMZ = FIXTURE_BIN('al092024_016Aadv_CONE.kmz'); // real forecast-cone KMZ (Helene #16A)
const TRACK_KMZ = FIXTURE_BIN('al092024_016Aadv_TRACK.kmz'); // real forecast-track KMZ (Helene #16A)
const ACTIVE = FIXTURE_JSON('currentStorms_active.json'); // 3 real storms: Helene, Isaac, John
const EMPTY = FIXTURE_JSON('currentStorms_empty.json'); // { activeStorms: [] } (off-season)

// Helene's cone/track KMZ URLs as they appear in the active fixture (uppercased id).
const HELENE_CONE_URL = ACTIVE.activeStorms[0].trackCone.kmzFile;
const HELENE_TRACK_URL = ACTIVE.activeStorms[0].forecastTrack.kmzFile;

// ---------------------------------------------------------------------------
// Pure scalar helpers
// ---------------------------------------------------------------------------

describe('basinFromId', () => {
  it('maps NHC id prefixes to human basin names', () => {
    expect(basinFromId('al092024')).toBe('Atlantic');
    expect(basinFromId('ep102024')).toBe('Eastern Pacific');
    expect(basinFromId('cp012024')).toBe('Central Pacific');
  });
  it('returns null for unknown / malformed ids', () => {
    expect(basinFromId('zz012024')).toBeNull();
    expect(basinFromId('')).toBeNull();
    expect(basinFromId(null)).toBeNull();
  });
});

describe('cardinalFromDegrees', () => {
  it('maps bearings to 8-point compass labels (0/360 = N)', () => {
    expect(cardinalFromDegrees(0)).toBe('N');
    expect(cardinalFromDegrees(360)).toBe('N');
    expect(cardinalFromDegrees(90)).toBe('E');
    expect(cardinalFromDegrees(180)).toBe('S');
    expect(cardinalFromDegrees(320)).toBe('NW');
    expect(cardinalFromDegrees(45)).toBe('NE');
  });
  it('returns null for non-finite input', () => {
    expect(cardinalFromDegrees(null)).toBeNull();
    expect(cardinalFromDegrees('x')).toBeNull();
  });
});

describe('saffirSimpsonCategory', () => {
  it('classifies wind (knots) per NHC thresholds', () => {
    expect(saffirSimpsonCategory(25)).toBe('Tropical Depression');
    expect(saffirSimpsonCategory(34)).toBe('Tropical Storm');
    expect(saffirSimpsonCategory(63)).toBe('Tropical Storm');
    expect(saffirSimpsonCategory(64)).toBe('Category 1 Hurricane');
    expect(saffirSimpsonCategory(83)).toBe('Category 2 Hurricane');
    expect(saffirSimpsonCategory(96)).toBe('Category 3 Hurricane');
    expect(saffirSimpsonCategory(113)).toBe('Category 4 Hurricane');
    expect(saffirSimpsonCategory(137)).toBe('Category 5 Hurricane');
  });
  it('returns null when wind is unknown', () => {
    expect(saffirSimpsonCategory(null)).toBeNull();
  });
});

describe('classificationLabel', () => {
  it('expands raw NHC codes, refining HU into a Saffir-Simpson category', () => {
    expect(classificationLabel('TD', 25)).toBe('Tropical Depression');
    expect(classificationLabel('TS', 50)).toBe('Tropical Storm');
    expect(classificationLabel('HU', 65)).toBe('Category 1 Hurricane');
    expect(classificationLabel('HU', 115)).toBe('Category 4 Hurricane');
    expect(classificationLabel('STS', 45)).toBe('Subtropical Storm');
    expect(classificationLabel('PTC', 30)).toBe('Potential Tropical Cyclone');
  });
  it('falls back to the wind-derived category when code is missing', () => {
    expect(classificationLabel(null, 70)).toBe('Category 1 Hurricane');
  });
});

describe('parseValidAtToIso', () => {
  it('parses an NHC "Valid at" local-time string into ISO 8601 UTC', () => {
    expect(parseValidAtToIso('8:00 AM EDT September 27, 2024')).toBe('2024-09-27T12:00:00.000Z');
    expect(parseValidAtToIso('2:00 PM EDT September 27, 2024')).toBe('2024-09-27T18:00:00.000Z');
    expect(parseValidAtToIso('11:00 PM CDT October 8, 2024')).toBe('2024-10-09T04:00:00.000Z');
  });
  it('handles 12 AM / 12 PM correctly', () => {
    expect(parseValidAtToIso('12:00 AM EST January 1, 2025')).toBe('2025-01-01T05:00:00.000Z');
    expect(parseValidAtToIso('12:00 PM EST January 1, 2025')).toBe('2025-01-01T17:00:00.000Z');
  });
  it('returns null for unparseable strings or unknown timezones', () => {
    expect(parseValidAtToIso('sometime soon')).toBeNull();
    expect(parseValidAtToIso('8:00 AM ZZT September 27, 2024')).toBeNull();
    expect(parseValidAtToIso(null)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// KMZ → KML → GeoJSON parsing (REAL NHC GIS fixtures, no mocks)
// ---------------------------------------------------------------------------

describe('extractKmlFromKmz', () => {
  it('extracts the KML document from a REAL forecast-cone KMZ', () => {
    const kml = extractKmlFromKmz(CONE_KMZ);
    expect(typeof kml).toBe('string');
    expect(kml).toContain('<Polygon>');
    expect(kml).toContain('Forecast Track Uncertainty');
  });
  it('extracts the KML document from a REAL forecast-track KMZ', () => {
    const kml = extractKmlFromKmz(TRACK_KMZ);
    expect(typeof kml).toBe('string');
    expect(kml).toContain('Forecast Track');
    expect(kml).toContain('<Point>');
  });
  it('returns null for empty / non-zip input', () => {
    expect(extractKmlFromKmz(Buffer.alloc(0))).toBeNull();
    expect(extractKmlFromKmz(Buffer.from('not a zip archive'))).toBeNull();
    expect(extractKmlFromKmz(null)).toBeNull();
  });
});

describe('parseKmlCoordinates', () => {
  it('parses "lon,lat,alt" tuples into [lon,lat] pairs (GeoJSON order)', () => {
    expect(parseKmlCoordinates('-83.05,33.93,0 -84.5,36.4,0')).toEqual([
      [-83.05, 33.93],
      [-84.5, 36.4],
    ]);
  });
  it('drops out-of-range / malformed tuples', () => {
    expect(parseKmlCoordinates('200,10,0 -83,33,0 nan,5')).toEqual([[-83, 33]]);
    expect(parseKmlCoordinates('')).toEqual([]);
  });
});

describe('parseKmlConeToGeoJson — REAL Helene cone KMZ', () => {
  it('parses the cone Polygon into a closed GeoJSON ring', () => {
    const cone = parseKmlConeToGeoJson(extractKmlFromKmz(CONE_KMZ));
    expect(cone).not.toBeNull();
    expect(cone.type).toBe('Polygon');
    const ring = cone.coordinates[0];
    expect(ring.length).toBe(940); // the real cone outline
    expect(ring[0]).toEqual([-83.05695, 33.93509]); // first vertex of the real cone
    expect(ring[0]).toEqual(ring[ring.length - 1]); // ring is closed
    // every vertex is a valid [lon,lat] in range
    for (const [lon, lat] of ring) {
      expect(lon).toBeGreaterThanOrEqual(-180);
      expect(lon).toBeLessThanOrEqual(180);
      expect(lat).toBeGreaterThanOrEqual(-90);
      expect(lat).toBeLessThanOrEqual(90);
    }
  });
  it('returns null when there is no polygon', () => {
    expect(parseKmlConeToGeoJson('<kml><Document></Document></kml>')).toBeNull();
    expect(parseKmlConeToGeoJson('')).toBeNull();
    expect(parseKmlConeToGeoJson(null)).toBeNull();
  });
});

describe('parseKmlTrackPoints — REAL Helene track KMZ', () => {
  it('parses forecast Point placemarks (skips the track LineString)', () => {
    const pts = parseKmlTrackPoints(extractKmlFromKmz(TRACK_KMZ));
    expect(pts.length).toBe(6); // initial + 12/24/36/48/60-hr forecasts
    // ordered by forecast hour, current position first
    expect(pts[0]).toEqual({
      lat: 34.2,
      lon: -83,
      ts: '2024-09-27T12:00:00.000Z',
      category: 'Tropical Storm',
      windKt: 60,
      forecastHour: 0,
    });
    // post-tropical transition is captured from the point style (xs_point → x*)
    expect(pts[1].category).toBe('Post-Tropical Cyclone');
    expect(pts[1].ts).toBe('2024-09-27T18:00:00.000Z');
    expect(pts[1].forecastHour).toBe(12);
    // every point has a finite coordinate and monotonic forecast hour
    let prevHour = -1;
    for (const p of pts) {
      expect(Number.isFinite(p.lat)).toBe(true);
      expect(Number.isFinite(p.lon)).toBe(true);
      expect(p.forecastHour).toBeGreaterThan(prevHour);
      prevHour = p.forecastHour;
    }
  });
  it('returns [] when there are no point placemarks', () => {
    expect(parseKmlTrackPoints('<kml></kml>')).toEqual([]);
    expect(parseKmlTrackPoints('')).toEqual([]);
    expect(parseKmlTrackPoints(null)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// normalizeStorm / normalizeCurrentStorms — REAL CurrentStorms.json
// ---------------------------------------------------------------------------

describe('normalizeStorm', () => {
  it('maps a real storm (Helene) to the compact base shape', () => {
    expect(normalizeStorm(ACTIVE.activeStorms[0])).toEqual({
      id: 'al092024',
      binNumber: 'AT4',
      name: 'Helene',
      basin: 'Atlantic',
      classification: 'TS',
      category: 'Tropical Storm',
      lat: 34.2,
      lon: -83,
      intensityKt: 50,
      pressureMb: 972,
      movement: { dir: 360, cardinal: 'N', speedMph: 30 },
      advisoryTime: '2024-09-27T12:00:00.000Z',
      advisoryUrl: 'https://www.nhc.noaa.gov/text/MIATCPAT4.shtml',
      coneSource: HELENE_CONE_URL,
      trackSource: HELENE_TRACK_URL,
      cone: null, // not enriched at the base stage
      forecastTrack: [],
    });
  });
  it('refines a hurricane (Isaac, 65 kt) to a Saffir-Simpson category', () => {
    const isaac = normalizeStorm(ACTIVE.activeStorms[1]);
    expect(isaac.classification).toBe('HU');
    expect(isaac.category).toBe('Category 1 Hurricane');
    expect(isaac.basin).toBe('Atlantic');
  });
  it('drops entries with no id or no coordinate', () => {
    expect(normalizeStorm({ name: 'Nameless' })).toBeNull();
    expect(normalizeStorm({ id: 'al012024', latitudeNumeric: null, longitudeNumeric: null })).toBeNull();
    expect(normalizeStorm(null)).toBeNull();
  });
});

describe('normalizeCurrentStorms', () => {
  it('normalizes the 3-storm active payload preserving order', () => {
    const storms = normalizeCurrentStorms(ACTIVE);
    expect(storms.map((s) => s.id)).toEqual(['al092024', 'al102024', 'ep102024']);
    expect(storms.map((s) => s.basin)).toEqual(['Atlantic', 'Atlantic', 'Eastern Pacific']);
  });
  it('returns [] for the EMPTY off-season payload (normal, not an error)', () => {
    expect(normalizeCurrentStorms(EMPTY)).toEqual([]);
  });
  it('tolerates a bare array and missing/odd input', () => {
    expect(normalizeCurrentStorms([])).toEqual([]);
    expect(normalizeCurrentStorms(null)).toEqual([]);
    expect(normalizeCurrentStorms({})).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// reduceCurrentStormsIndex — pure fail-safe decision layer
// ---------------------------------------------------------------------------

describe('reduceCurrentStormsIndex', () => {
  const GOOD = { storms: [{ id: 'al012024' }], fetchedAt: 1000 };
  const ok = (json) => ({ statusCode: 200, headers: {}, json });

  it('produces a fresh base result from a healthy active payload', () => {
    const { result, reason } = reduceCurrentStormsIndex(GOOD, ok(ACTIVE), 9_999);
    expect(reason).toBe('ok');
    expect(result.fetchedAt).toBe(9_999);
    expect(result.storms.map((s) => s.id)).toEqual(['al092024', 'al102024', 'ep102024']);
  });

  it('accepts an empty activeStorms list as authoritative (normal)', () => {
    const { result, reason } = reduceCurrentStormsIndex(GOOD, ok(EMPTY), 42);
    expect(reason).toBe('ok');
    expect(result.storms).toEqual([]);
    expect(result.fetchedAt).toBe(42);
  });

  it('serves stale on a non-2xx (no zeroing of the good cache)', () => {
    const { result, reason } = reduceCurrentStormsIndex(GOOD, { statusCode: 503, headers: {}, json: null });
    expect(result).toBe(GOOD);
    expect(reason).toBe('http-503');
  });

  it('serves stale on a transport failure (resp === null)', () => {
    const { result, reason } = reduceCurrentStormsIndex(GOOD, null);
    expect(result).toBe(GOOD);
    expect(reason).toBe('http-none');
  });

  it('serves stale on a 200 with an unexpected shape (no activeStorms array)', () => {
    const { result, reason } = reduceCurrentStormsIndex(GOOD, ok({ detail: 'maintenance' }));
    expect(result).toBe(GOOD);
    expect(reason).toBe('bad-shape');
  });
});

// ---------------------------------------------------------------------------
// refreshCyclonesData + getCyclonesData — full cache state machine (injected)
// ---------------------------------------------------------------------------

describe('refreshCyclonesData / getCyclonesData — enrichment + stale fallback', () => {
  beforeEach(() => __resetCyclonesCacheForTest());
  afterEach(() => {
    __setCyclonesFetchersForTest(null);
    __resetCyclonesCacheForTest();
  });

  /**
   * Build injected fetchers. The JSON fetcher returns `indexResp`; the buffer
   * fetcher serves the REAL Helene cone/track KMZ for AL092024 URLs and a 404
   * for the other storms — exercising the per-storm best-effort fallback.
   */
  function makeFetchers(indexResp) {
    const calls = { json: 0, buffer: 0, bufferUrls: [] };
    const json = async () => {
      calls.json++;
      return indexResp;
    };
    const buffer = async (url) => {
      calls.buffer++;
      calls.bufferUrls.push(url);
      if (url.includes('AL092024') && url.includes('CONE')) return { statusCode: 200, headers: {}, buffer: CONE_KMZ };
      if (url.includes('AL092024') && url.includes('TRACK')) return { statusCode: 200, headers: {}, buffer: TRACK_KMZ };
      return { statusCode: 404, headers: {}, buffer: null }; // Isaac / John GIS not available here
    };
    return { fns: { json, buffer }, calls };
  }

  it('starts empty: getCyclonesData() is { storms: [], fetchedAt: null }', () => {
    expect(getCyclonesData()).toEqual({ storms: [], fetchedAt: null });
    expect(isCyclonesCacheStale()).toBe(true);
  });

  it('enriches storms with cone + forecast track (per-storm best-effort)', async () => {
    const { fns, calls } = makeFetchers({ statusCode: 200, headers: {}, json: ACTIVE });
    __setCyclonesFetchersForTest(fns);

    const result = await refreshCyclonesData();
    expect(result.storms.map((s) => s.id)).toEqual(['al092024', 'al102024', 'ep102024']);
    expect(typeof result.fetchedAt).toBe('number');

    // Helene (AL092024): cone polygon + forecast track fully enriched.
    const helene = result.storms[0];
    expect(helene.cone).not.toBeNull();
    expect(helene.cone.type).toBe('Polygon');
    expect(helene.cone.coordinates[0].length).toBe(940);
    expect(helene.forecastTrack.length).toBe(6);
    expect(helene.forecastTrack[0].category).toBe('Tropical Storm');

    // Isaac + John: GIS files 404'd → cone:null / forecastTrack:[] WITHOUT failing.
    expect(result.storms[1].cone).toBeNull();
    expect(result.storms[1].forecastTrack).toEqual([]);
    expect(result.storms[2].cone).toBeNull();
    expect(result.storms[2].forecastTrack).toEqual([]);

    // enrichment actually hit the buffer transport (2 KMZ per storm × 3 storms).
    expect(calls.buffer).toBe(6);
    // the route reads the very same shared snapshot.
    expect(getCyclonesData()).toBe(result);
    expect(isCyclonesCacheStale()).toBe(false);
  });

  it('serves the LAST GOOD cache when a later refresh throws (network error)', async () => {
    // 1. Prime good.
    __setCyclonesFetchersForTest(makeFetchers({ statusCode: 200, headers: {}, json: ACTIVE }).fns);
    const primed = await refreshCyclonesData();
    expect(primed.storms).toHaveLength(3);
    const goodFetchedAt = primed.fetchedAt;

    // 2. A transport error must NOT clobber the good cache.
    __setCyclonesFetchersForTest({ json: async () => { throw new Error('ECONNRESET'); } });
    const afterError = await refreshCyclonesData();
    expect(afterError.storms).toHaveLength(3);
    expect(afterError.fetchedAt).toBe(goodFetchedAt); // unchanged → stale served
    expect(getCyclonesData().storms[0].cone).not.toBeNull(); // cone still present
  });

  it('serves stale on a non-2xx index response', async () => {
    __setCyclonesFetchersForTest(makeFetchers({ statusCode: 200, headers: {}, json: ACTIVE }).fns);
    const primed = await refreshCyclonesData();
    const goodFetchedAt = primed.fetchedAt;

    __setCyclonesFetchersForTest({ json: async () => ({ statusCode: 503, headers: {}, json: null }) });
    const afterErr = await refreshCyclonesData();
    expect(afterErr.fetchedAt).toBe(goodFetchedAt);
    expect(afterErr.storms).toHaveLength(3);
  });

  it('handles the EMPTY active list as a normal fresh result (no storms)', async () => {
    const { fns, calls } = makeFetchers({ statusCode: 200, headers: {}, json: EMPTY });
    __setCyclonesFetchersForTest(fns);

    const result = await refreshCyclonesData();
    expect(result.storms).toEqual([]);
    expect(typeof result.fetchedAt).toBe('number'); // a successful (empty) fetch
    expect(calls.buffer).toBe(0); // no storms → no GIS enrichment fetches
    expect(isCyclonesCacheStale()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// createCyclonesCollector — registration + polite-cadence invariants
// ---------------------------------------------------------------------------

describe('createCyclonesCollector — registration + politeness', () => {
  it('registers under the expected name with the 15-minute interval', () => {
    const handle = createCyclonesCollector();
    expect(typeof handle.stop).toBe('function');
    const state = getCollectorState(CYCLONES_COLLECTOR_NAME);
    expect(state).not.toBeNull();
    expect(state.name).toBe(CYCLONES_COLLECTOR_NAME);
    expect(state.intervalMs).toBe(CYCLONES_CACHE_TTL_MS);
    expect(state.enabled).toBe(true);
    expect(state.running).toBe(false); // not started until startAllCollectors()
  });

  it('uses a polite ~15-minute cadence against NHC', () => {
    expect(CYCLONES_CACHE_TTL_MS).toBe(15 * 60 * 1000);
  });

  it('targets the NHC CurrentStorms.json index', () => {
    expect(CURRENT_STORMS_URL).toContain('nhc.noaa.gov');
    expect(CURRENT_STORMS_URL).toContain('CurrentStorms.json');
  });
});
