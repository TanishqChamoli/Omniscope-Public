// @vitest-environment node
//
// Tests for the Space Launches source module (proxy/launches.mjs):
//
//   • normalizeLaunch / normalizeLaunches — the pure LL2 → compact-shape
//     transform, exercised with REAL-shaped Launch Library 2 (2.2.0 detailed)
//     fixtures captured from the live API (string pad coords, nested status /
//     mission / orbit, string + object `image` forms). NO mocks, NO network.
//   • reduceLaunchesFetch / parseRetryAfter — the pure fail-safe decision layer:
//     429 backoff, non-2xx / bad-shape / transport failures all preserve the
//     last good cache ("serve stale").
//   • refreshLaunchesData + getLaunchesData — the full cache state machine driven
//     through an INJECTED fetcher (real doFetch + reducer + normalizer, only the
//     HTTPS transport is faked) proving the stale-cache-on-error fallback and the
//     429 backoff window end-to-end.
//   • createLaunchesCollector — registration metadata + polite-cadence invariants.

import { describe, expect, it, beforeEach, afterEach } from 'vitest';

import {
  normalizeLaunch,
  normalizeLaunches,
  reduceLaunchesFetch,
  parseRetryAfter,
  refreshLaunchesData,
  getLaunchesData,
  isLaunchesCacheStale,
  createLaunchesCollector,
  LAUNCHES_COLLECTOR_NAME,
  LAUNCHES_CACHE_TTL_MS,
  LL2_UPCOMING_URL,
  LL2_PREVIOUS_URL,
  __setLaunchesFetcherForTest,
  __resetLaunchesCacheForTest,
} from '../../launches.mjs';
import { getCollectorState } from '../registry.mjs';

// ---------------------------------------------------------------------------
// Real-shaped LL2 (2.2.0 detailed) fixtures
// ---------------------------------------------------------------------------

/** A complete SpaceX launch (mirrors the live API: string pad coords, string image). */
const RAW_FALCON9 = {
  id: 'cfff5e89-af2e-46b1-9446-7b0f18de4ef7',
  name: 'Falcon 9 Block 5 | Starlink Group 10-43',
  status: { id: 1, name: 'Go for Launch', abbrev: 'Go', description: 'Current T-0 confirmed.' },
  net: '2026-06-03T08:02:00Z',
  launch_service_provider: { id: 121, name: 'SpaceX', type: 'Commercial' },
  mission: {
    id: 7621,
    name: 'Starlink Group 10-43',
    type: 'Communications',
    orbit: { id: 8, name: 'Low Earth Orbit', abbrev: 'LEO' },
  },
  pad: {
    id: 80,
    name: 'Space Launch Complex 40',
    latitude: '28.56194122', // LL2 serves these as STRINGS
    longitude: '-80.57735736',
    location: { name: 'Cape Canaveral SFS, FL, USA' },
  },
  image: 'https://thespacedevs-prod.example/media/images/falcon9.png',
};

/** A launch with no pad coordinate — must be DROPPED (cannot place on globe). */
const RAW_NO_PAD = {
  id: 'no-pad-0001',
  name: 'TBD Rocket | Classified',
  status: { name: 'To Be Confirmed', abbrev: 'TBC' },
  net: null,
  launch_service_provider: { name: 'Unknown' },
  mission: null,
  pad: { name: 'Unknown Pad', latitude: null, longitude: null },
  image: null,
};

/** Electron launch: null mission, numeric coords, and the 2.3.0 object `image` form. */
const RAW_IMAGE_OBJECT = {
  id: 'img-obj-0002',
  name: 'Electron | Some Mission',
  status: { name: 'To Be Determined', abbrev: 'TBD' },
  net: '2026-07-01T00:00:00Z',
  launch_service_provider: { name: 'Rocket Lab' },
  mission: null, // no mission attached
  pad: { name: 'LC-1A', latitude: -39.26, longitude: 177.86, location: { name: 'Mahia, NZ' } },
  image: { image_url: 'https://thespacedevs-prod.example/media/images/electron.jpg' },
};

/** A recently-completed launch from the /previous/ feed. */
const RAW_PREVIOUS = {
  id: 'prev-launch-0003',
  name: 'Long March 2D | Yaogan',
  status: { name: 'Launch Successful', abbrev: 'Success' },
  net: '2026-05-30T03:00:00Z',
  launch_service_provider: { name: 'CASC' },
  mission: { name: 'Yaogan', type: 'Government', orbit: { name: 'Sun-Synchronous Orbit', abbrev: 'SSO' } },
  pad: { name: 'Launch Area 4', latitude: '38.849086', longitude: '100.291314' },
  image: 'https://thespacedevs-prod.example/media/images/lm2d.jpg',
};

const UPCOMING_RESPONSE = { count: 3, results: [RAW_FALCON9, RAW_NO_PAD, RAW_IMAGE_OBJECT] };
// previous feed includes a duplicate of RAW_FALCON9 (same id) to exercise dedup.
const PREVIOUS_RESPONSE = { count: 2, results: [RAW_PREVIOUS, RAW_FALCON9] };

// ---------------------------------------------------------------------------
// normalizeLaunch — single-launch transform
// ---------------------------------------------------------------------------

describe('normalizeLaunch', () => {
  it('maps a full LL2 launch to the compact shape (string coords → numbers)', () => {
    expect(normalizeLaunch(RAW_FALCON9)).toEqual({
      id: 'cfff5e89-af2e-46b1-9446-7b0f18de4ef7',
      name: 'Falcon 9 Block 5 | Starlink Group 10-43',
      netIso: '2026-06-03T08:02:00.000Z',
      status: { name: 'Go for Launch', abbrev: 'Go' },
      padLat: 28.56194122,
      padLon: -80.57735736,
      padName: 'Space Launch Complex 40',
      provider: 'SpaceX',
      missionName: 'Starlink Group 10-43',
      missionType: 'Communications',
      orbit: 'Low Earth Orbit',
      image: 'https://thespacedevs-prod.example/media/images/falcon9.png',
    });
  });

  it('drops a launch with no pad latitude/longitude (returns null)', () => {
    expect(normalizeLaunch(RAW_NO_PAD)).toBeNull();
  });

  it('drops a launch with out-of-range pad coordinates', () => {
    expect(normalizeLaunch({ ...RAW_FALCON9, pad: { ...RAW_FALCON9.pad, latitude: '200', longitude: '0' } })).toBeNull();
  });

  it('drops a launch with no id', () => {
    const { id, ...noId } = RAW_FALCON9;
    expect(normalizeLaunch(noId)).toBeNull();
  });

  it('returns null for non-object input', () => {
    expect(normalizeLaunch(null)).toBeNull();
    expect(normalizeLaunch(undefined)).toBeNull();
    expect(normalizeLaunch('nope')).toBeNull();
  });

  it('tolerates a null mission/orbit and accepts the object `image` form', () => {
    const n = normalizeLaunch(RAW_IMAGE_OBJECT);
    expect(n).not.toBeNull();
    expect(n.missionName).toBeNull();
    expect(n.missionType).toBeNull();
    expect(n.orbit).toBeNull();
    expect(n.image).toBe('https://thespacedevs-prod.example/media/images/electron.jpg');
    expect(n.padLat).toBe(-39.26);
    expect(n.padLon).toBe(177.86);
    expect(n.netIso).toBe('2026-07-01T00:00:00.000Z');
  });

  it('keeps a launch with a null net (TBD) — netIso null, still placeable', () => {
    const n = normalizeLaunch({ ...RAW_FALCON9, net: null });
    expect(n).not.toBeNull();
    expect(n.netIso).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// normalizeLaunches — merge + dedup across feeds
// ---------------------------------------------------------------------------

describe('normalizeLaunches', () => {
  it('merges upcoming + previous response objects and dedupes by id', () => {
    const launches = normalizeLaunches(UPCOMING_RESPONSE, PREVIOUS_RESPONSE);
    // Falcon9 + ImageObject (NoPad dropped) from upcoming, + Previous from previous.
    // The duplicated Falcon9 in the previous feed is deduped away.
    expect(launches.map((l) => l.id)).toEqual([
      'cfff5e89-af2e-46b1-9446-7b0f18de4ef7',
      'img-obj-0002',
      'prev-launch-0003',
    ]);
    expect(new Set(launches.map((l) => l.id)).size).toBe(launches.length); // unique
  });

  it('accepts bare arrays and ignores null/absent payloads', () => {
    const launches = normalizeLaunches([RAW_FALCON9], null, undefined);
    expect(launches).toHaveLength(1);
    expect(launches[0].id).toBe(RAW_FALCON9.id);
  });

  it('returns [] for a payload with no results array', () => {
    expect(normalizeLaunches({ detail: 'whoops' })).toEqual([]);
    expect(normalizeLaunches()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// parseRetryAfter
// ---------------------------------------------------------------------------

describe('parseRetryAfter', () => {
  it('parses delta-seconds into milliseconds (capped at 1h)', () => {
    expect(parseRetryAfter('60')).toBe(60_000);
    expect(parseRetryAfter('0')).toBe(0);
    expect(parseRetryAfter('99999')).toBe(3_600_000); // capped
  });

  it('parses a future HTTP-date into a positive backoff', () => {
    const future = new Date(Date.now() + 120_000).toUTCString();
    const ms = parseRetryAfter(future);
    expect(ms).toBeGreaterThan(60_000);
    expect(ms).toBeLessThanOrEqual(3_600_000);
  });

  it('returns null for missing/garbage values', () => {
    expect(parseRetryAfter(undefined)).toBeNull();
    expect(parseRetryAfter('')).toBeNull();
    expect(parseRetryAfter('not-a-date')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// reduceLaunchesFetch — pure fail-safe decision layer
// ---------------------------------------------------------------------------

describe('reduceLaunchesFetch', () => {
  /** A non-empty "last good" cache, the thing we must preserve on failure. */
  const GOOD = { launches: [normalizeLaunch(RAW_FALCON9)], fetchedAt: 1_000 };
  const ok = (json) => ({ statusCode: 200, headers: {}, json });

  it('produces a fresh result from a healthy upcoming + previous pair', () => {
    const { result, backoffMs, reason } = reduceLaunchesFetch(GOOD, ok(UPCOMING_RESPONSE), ok(PREVIOUS_RESPONSE), 9_999);
    expect(reason).toBe('ok');
    expect(backoffMs).toBe(0);
    expect(result.fetchedAt).toBe(9_999);
    expect(result.launches.map((l) => l.id)).toEqual([
      'cfff5e89-af2e-46b1-9446-7b0f18de4ef7',
      'img-obj-0002',
      'prev-launch-0003',
    ]);
  });

  it('uses upcoming only when previous is non-2xx (best-effort feed)', () => {
    const { result, reason } = reduceLaunchesFetch(GOOD, ok(UPCOMING_RESPONSE), { statusCode: 503, headers: {}, json: null }, 5);
    expect(reason).toBe('ok');
    expect(result.launches.map((l) => l.id)).toEqual(['cfff5e89-af2e-46b1-9446-7b0f18de4ef7', 'img-obj-0002']);
  });

  it('serves stale + arms backoff on a 429 (Retry-After honored)', () => {
    const { result, backoffMs, reason } = reduceLaunchesFetch(
      GOOD,
      { statusCode: 429, headers: { 'retry-after': '30' }, json: null },
      ok(PREVIOUS_RESPONSE),
    );
    expect(reason).toBe('rate-limited');
    expect(result).toBe(GOOD); // unchanged → stale served
    expect(backoffMs).toBe(30_000);
  });

  it('serves stale + default backoff on a 429 without Retry-After', () => {
    const { result, backoffMs } = reduceLaunchesFetch(GOOD, { statusCode: 429, headers: {}, json: null }, null);
    expect(result).toBe(GOOD);
    expect(backoffMs).toBe(60 * 60 * 1000); // 1h default
  });

  it('serves stale on a non-2xx upcoming (no backoff)', () => {
    const { result, backoffMs, reason } = reduceLaunchesFetch(GOOD, { statusCode: 500, headers: {}, json: null }, null);
    expect(result).toBe(GOOD);
    expect(backoffMs).toBe(0);
    expect(reason).toBe('upcoming-http-500');
  });

  it('serves stale on a transport failure (upcoming === null)', () => {
    const { result, reason } = reduceLaunchesFetch(GOOD, null, null);
    expect(result).toBe(GOOD);
    expect(reason).toBe('upcoming-http-none');
  });

  it('serves stale on a 200 with an unexpected shape (no results array)', () => {
    const { result, reason } = reduceLaunchesFetch(GOOD, ok({ detail: 'throttled' }), ok(PREVIOUS_RESPONSE));
    expect(result).toBe(GOOD); // does NOT zero out the good cache
    expect(reason).toBe('upcoming-bad-shape');
  });

  it('accepts a genuinely empty feed (results: []) as authoritative', () => {
    const { result, reason } = reduceLaunchesFetch(GOOD, ok({ results: [] }), ok({ results: [] }), 42);
    expect(reason).toBe('ok');
    expect(result.launches).toEqual([]);
    expect(result.fetchedAt).toBe(42);
  });
});

// ---------------------------------------------------------------------------
// refreshLaunchesData + getLaunchesData — full cache state machine (injected fetcher)
// ---------------------------------------------------------------------------

describe('refreshLaunchesData / getLaunchesData — stale-cache-on-error fallback', () => {
  beforeEach(() => __resetLaunchesCacheForTest());
  afterEach(() => {
    __setLaunchesFetcherForTest(null);
    __resetLaunchesCacheForTest();
  });

  /** Build a fetcher that resolves upcoming/previous from the given responses and counts calls. */
  function makeFetcher(upcomingResp, previousResp) {
    const calls = { count: 0, urls: [] };
    const fn = async (url) => {
      calls.count++;
      calls.urls.push(url);
      return url.includes('/previous/') ? previousResp : upcomingResp;
    };
    return { fn, calls };
  }

  it('starts empty: getLaunchesData() is { launches: [], fetchedAt: null }', () => {
    expect(getLaunchesData()).toEqual({ launches: [], fetchedAt: null });
    expect(isLaunchesCacheStale()).toBe(true);
  });

  it('populates the shared cache on a successful refresh', async () => {
    const ok = { statusCode: 200, headers: {}, json: UPCOMING_RESPONSE };
    const okPrev = { statusCode: 200, headers: {}, json: PREVIOUS_RESPONSE };
    __setLaunchesFetcherForTest(makeFetcher(ok, okPrev).fn);

    const result = await refreshLaunchesData();
    expect(result.launches.map((l) => l.id)).toEqual([
      'cfff5e89-af2e-46b1-9446-7b0f18de4ef7',
      'img-obj-0002',
      'prev-launch-0003',
    ]);
    expect(typeof result.fetchedAt).toBe('number');
    // The route reads the very same snapshot.
    expect(getLaunchesData()).toBe(result);
    expect(isLaunchesCacheStale()).toBe(false);
  });

  it('serves the LAST GOOD cache when a later refresh fails (network error)', async () => {
    // 1. Prime the cache with a good fetch.
    const good = makeFetcher(
      { statusCode: 200, headers: {}, json: UPCOMING_RESPONSE },
      { statusCode: 200, headers: {}, json: PREVIOUS_RESPONSE },
    );
    __setLaunchesFetcherForTest(good.fn);
    const primed = await refreshLaunchesData();
    const goodCount = primed.launches.length;
    const goodFetchedAt = primed.fetchedAt;
    expect(goodCount).toBe(3);

    // 2. A transport error must NOT clobber the good cache.
    __setLaunchesFetcherForTest(async () => { throw new Error('ECONNRESET'); });
    const afterError = await refreshLaunchesData();
    expect(afterError.launches).toHaveLength(goodCount);
    expect(afterError.fetchedAt).toBe(goodFetchedAt); // unchanged → stale served
    expect(getLaunchesData().launches).toHaveLength(goodCount);
  });

  it('serves stale on a non-2xx and on a 429, and HONORS the 429 backoff window', async () => {
    // 1. Prime good.
    __setLaunchesFetcherForTest(makeFetcher(
      { statusCode: 200, headers: {}, json: UPCOMING_RESPONSE },
      { statusCode: 200, headers: {}, json: PREVIOUS_RESPONSE },
    ).fn);
    const primed = await refreshLaunchesData();
    const goodFetchedAt = primed.fetchedAt;

    // 2. Upstream 500 → serve stale.
    __setLaunchesFetcherForTest(makeFetcher({ statusCode: 500, headers: {}, json: null }, null).fn);
    expect((await refreshLaunchesData()).fetchedAt).toBe(goodFetchedAt);

    // 3. 429 with Retry-After arms a backoff and serves stale.
    __setLaunchesFetcherForTest(makeFetcher({ statusCode: 429, headers: { 'retry-after': '300' }, json: null }, null).fn);
    expect((await refreshLaunchesData()).fetchedAt).toBe(goodFetchedAt);

    // 4. While in backoff, the upstream must NOT be touched even if it is healthy again.
    const healthy = makeFetcher(
      { statusCode: 200, headers: {}, json: UPCOMING_RESPONSE },
      { statusCode: 200, headers: {}, json: PREVIOUS_RESPONSE },
    );
    __setLaunchesFetcherForTest(healthy.fn);
    const duringBackoff = await refreshLaunchesData();
    expect(duringBackoff.fetchedAt).toBe(goodFetchedAt); // still stale
    expect(healthy.calls.count).toBe(0); // fetcher never called — backoff respected
  });
});

// ---------------------------------------------------------------------------
// Collector registration + polite-cadence invariants
// ---------------------------------------------------------------------------

describe('createLaunchesCollector — registration + politeness', () => {
  it('registers under the expected name with the 15-minute interval', () => {
    const handle = createLaunchesCollector();
    expect(typeof handle.stop).toBe('function');
    const state = getCollectorState(LAUNCHES_COLLECTOR_NAME);
    expect(state).not.toBeNull();
    expect(state.name).toBe(LAUNCHES_COLLECTOR_NAME);
    expect(state.intervalMs).toBe(LAUNCHES_CACHE_TTL_MS);
    expect(state.enabled).toBe(true);
    expect(state.running).toBe(false); // not started until startAllCollectors()
  });

  it('uses a rate-safe cadence (15 min, ≤ LL2 hourly window)', () => {
    expect(LAUNCHES_CACHE_TTL_MS).toBe(15 * 60 * 1000);
    // 2 upstream calls per cycle × (60/15) cycles = 8 req/hr, under LL2's ~15/hr.
    const requestsPerHour = 2 * (60 * 60 * 1000 / LAUNCHES_CACHE_TTL_MS);
    expect(requestsPerHour).toBeLessThanOrEqual(15);
  });

  it('targets the LL2 upcoming + previous detailed endpoints', () => {
    expect(LL2_UPCOMING_URL).toContain('/launch/upcoming/');
    expect(LL2_UPCOMING_URL).toContain('mode=detailed');
    expect(LL2_PREVIOUS_URL).toContain('/launch/previous/');
  });
});
