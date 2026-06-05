// @vitest-environment node
//
// Tests for the on-demand VesselFinder viewport fetch (proxy/vesselfinderSource.mjs).
//
//   • Pure helpers — parseViewportBbox, the bbox→zoom heuristic
//     (deriveZoomFromBbox / clampViewportZoom / resolveViewportZoom), the
//     per-region cache-key quantization (quantizeViewportKey), the
//     degrees→VesselFinder bbox conversion (bboxToVfParam).
//   • Decode → merge → normalize on the captured binary fixtures
//     (proxy/db/__tests__/fixtures/{mp2,sfl}.bin) with the production decoders
//     and the shared merge — exercising the real data path with NO network.
//   • getVesselFinderViewport orchestration — per-region cache (TTL reuse),
//     in-flight coalescing, min-interval throttle, max-concurrent cap, and the
//     never-throw error fallback (last-good region / empty) — driven through the
//     test seam with fake timers so it never touches the network.

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  parseViewportBbox,
  clampViewportZoom,
  deriveZoomFromBbox,
  resolveViewportZoom,
  quantizeViewportKey,
  bboxToVfParam,
  normalizeViewportShips,
  mergeVesselFinderSets,
  getVesselFinderViewport,
  __setViewportUpstreamFetchForTest,
  __resetVesselFinderViewportCacheForTest,
  VF_COORD_SCALE,
  VF_VIEWPORT_ZOOM_MIN,
  VF_VIEWPORT_ZOOM_MAX,
  VF_VIEWPORT_CACHE_TTL_MS,
  VF_VIEWPORT_MIN_UPSTREAM_INTERVAL_MS,
  VF_VIEWPORT_MAX_CONCURRENT,
} from '../vesselfinderSource.mjs';
import { decodeSfl, decodeMp2 } from '../vesselfinderDecoder.mjs';

const FIXTURE = (name) =>
  readFileSync(new URL(`../db/__tests__/fixtures/${name}`, import.meta.url));

// ---------------------------------------------------------------------------
// parseViewportBbox
// ---------------------------------------------------------------------------

describe('parseViewportBbox', () => {
  it('parses a well-formed "minLon,minLat,maxLon,maxLat" string', () => {
    expect(parseViewportBbox('10,40,12,42')).toEqual({
      minLon: 10, minLat: 40, maxLon: 12, maxLat: 42,
    });
  });

  it('tolerates surrounding whitespace and negatives', () => {
    expect(parseViewportBbox(' -5.5 , -10 , 5.5 , 10 ')).toEqual({
      minLon: -5.5, minLat: -10, maxLon: 5.5, maxLat: 10,
    });
  });

  it('allows minLon > maxLon (antimeridian crossing)', () => {
    expect(parseViewportBbox('170,-10,-170,10')).toEqual({
      minLon: 170, minLat: -10, maxLon: -170, maxLat: 10,
    });
  });

  it('rejects a wrong number of components', () => {
    expect(() => parseViewportBbox('10,40,12')).toThrow(/minLon,minLat,maxLon,maxLat/);
    expect(() => parseViewportBbox('10,40,12,42,7')).toThrow(/minLon,minLat,maxLon,maxLat/);
  });

  it('rejects non-numeric components', () => {
    expect(() => parseViewportBbox('a,40,12,42')).toThrow(/finite numbers/);
  });

  it('rejects an inverted or out-of-range latitude band', () => {
    expect(() => parseViewportBbox('10,42,12,40')).toThrow(/latitude/);
    expect(() => parseViewportBbox('10,-95,12,42')).toThrow(/latitude/);
  });

  it('rejects out-of-range longitude', () => {
    expect(() => parseViewportBbox('-181,40,12,42')).toThrow(/longitude/);
    expect(() => parseViewportBbox('10,40,181,42')).toThrow(/longitude/);
  });
});

// ---------------------------------------------------------------------------
// bbox → zoom heuristic
// ---------------------------------------------------------------------------

describe('clampViewportZoom', () => {
  it('passes a valid zoom through, truncated to an integer', () => {
    expect(clampViewportZoom(7)).toBe(7);
    expect(clampViewportZoom(7.9)).toBe(7);
  });

  it('clamps below the floor and above the cap', () => {
    expect(clampViewportZoom(0)).toBe(VF_VIEWPORT_ZOOM_MIN);
    expect(clampViewportZoom(2)).toBe(VF_VIEWPORT_ZOOM_MIN);
    expect(clampViewportZoom(99)).toBe(VF_VIEWPORT_ZOOM_MAX);
  });

  it('falls back to the floor on non-finite input', () => {
    expect(clampViewportZoom(NaN)).toBe(VF_VIEWPORT_ZOOM_MIN);
    expect(clampViewportZoom(Infinity)).toBe(VF_VIEWPORT_ZOOM_MIN);
    expect(clampViewportZoom(-Infinity)).toBe(VF_VIEWPORT_ZOOM_MIN);
  });
});

describe('deriveZoomFromBbox', () => {
  it('clamps the whole world to the polite floor', () => {
    expect(deriveZoomFromBbox({ minLon: -180, minLat: -90, maxLon: 180, maxLat: 90 }))
      .toBe(VF_VIEWPORT_ZOOM_MIN);
  });

  it('returns higher zooms for tighter bboxes (monotonic shrink)', () => {
    // ~45° span → zoom 3; halve repeatedly → 4, 5, ...
    const z45 = deriveZoomFromBbox({ minLon: 0, minLat: 0, maxLon: 45, maxLat: 22.5 });
    const z22 = deriveZoomFromBbox({ minLon: 0, minLat: 0, maxLon: 22.5, maxLat: 11.25 });
    const z11 = deriveZoomFromBbox({ minLon: 0, minLat: 0, maxLon: 11.25, maxLat: 5.625 });
    expect(z45).toBe(3);
    expect(z22).toBe(4);
    expect(z11).toBe(5);
    expect(z22).toBeGreaterThan(z45);
    expect(z11).toBeGreaterThan(z22);
  });

  it('derives a high zoom for a small (harbour-scale) bbox', () => {
    // 0.703125° span → 360/0.703125 = 512 → log2 = 9 (lon); lat 0.703125 → 256 → 8.
    // min(9, 8) = 8.
    expect(deriveZoomFromBbox({ minLon: 10, minLat: 40, maxLon: 10.703125, maxLat: 40.703125 }))
      .toBe(8);
  });

  it('caps a microscopic bbox at the polite max zoom', () => {
    expect(deriveZoomFromBbox({ minLon: 10, minLat: 40, maxLon: 10.001, maxLat: 40.001 }))
      .toBe(VF_VIEWPORT_ZOOM_MAX);
  });

  it('handles antimeridian-crossing longitude spans', () => {
    // 170 → -170 wraps to a 20° span (not 340°).
    const wrapped = deriveZoomFromBbox({ minLon: 170, minLat: 0, maxLon: -170, maxLat: 10 });
    const equiv = deriveZoomFromBbox({ minLon: 0, minLat: 0, maxLon: 20, maxLat: 10 });
    expect(wrapped).toBe(equiv);
  });
});

describe('resolveViewportZoom', () => {
  const bbox = { minLon: -180, minLat: -90, maxLon: 180, maxLat: 90 };

  it('honours an explicit zoom (clamped) over the bbox heuristic', () => {
    expect(resolveViewportZoom(bbox, 7)).toBe(7);
    expect(resolveViewportZoom(bbox, 2)).toBe(VF_VIEWPORT_ZOOM_MIN); // clamped up
    expect(resolveViewportZoom(bbox, 50)).toBe(VF_VIEWPORT_ZOOM_MAX); // clamped down
  });

  it('derives from the bbox when no explicit zoom is given', () => {
    expect(resolveViewportZoom(bbox, null)).toBe(deriveZoomFromBbox(bbox));
    expect(resolveViewportZoom(bbox, undefined)).toBe(deriveZoomFromBbox(bbox));
  });
});

// ---------------------------------------------------------------------------
// per-region cache key quantization
// ---------------------------------------------------------------------------

describe('quantizeViewportKey', () => {
  const bbox = { minLon: 10, minLat: 40, maxLon: 12, maxLat: 42 };

  it('is deterministic and locks the documented key format', () => {
    // zoom 7 → step = 360/128 = 2.8125°; lon offset +180, lat offset +90.
    expect(quantizeViewportKey(bbox, 7)).toBe('z7:68,46,68,47');
    expect(quantizeViewportKey(bbox, 7)).toBe(quantizeViewportKey(bbox, 7));
  });

  it('snaps a small pan within a tile to the SAME key (cache reuse)', () => {
    const panned = { minLon: 10.5, minLat: 40.3, maxLon: 12.5, maxLat: 42.3 };
    expect(quantizeViewportKey(panned, 7)).toBe(quantizeViewportKey(bbox, 7));
  });

  it('produces a DIFFERENT key for a far pan', () => {
    const far = { minLon: 100, minLat: 10, maxLon: 102, maxLat: 12 };
    expect(quantizeViewportKey(far, 7)).not.toBe(quantizeViewportKey(bbox, 7));
  });

  it('produces a DIFFERENT key for a different zoom', () => {
    expect(quantizeViewportKey(bbox, 8)).not.toBe(quantizeViewportKey(bbox, 7));
    expect(quantizeViewportKey(bbox, 8).startsWith('z8:')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// degrees → VesselFinder integer bbox conversion
// ---------------------------------------------------------------------------

describe('bboxToVfParam', () => {
  it('scales each edge by VF_COORD_SCALE (600 000) in minLon,minLat,maxLon,maxLat order', () => {
    expect(VF_COORD_SCALE).toBe(600_000);
    expect(bboxToVfParam({ minLon: 10, minLat: 40, maxLon: 12, maxLat: 42 }))
      .toBe('6000000,24000000,7200000,25200000');
  });

  it('round-trips the production global bbox values', () => {
    // The always-on global URL uses '-107994000,-50536380,107994000,53262687'.
    expect(bboxToVfParam({
      minLon: -179.99, minLat: -84.2273, maxLon: 179.99, maxLat: 88.771145,
    })).toBe('-107994000,-50536380,107994000,53262687');
  });
});

// ---------------------------------------------------------------------------
// decode → merge → normalize on the captured fixtures (no network)
// ---------------------------------------------------------------------------

describe('mergeVesselFinderSets — real fixtures', () => {
  const mp2 = decodeMp2(FIXTURE('mp2.bin'));
  const sfl = decodeSfl(FIXTURE('sfl.bin'));

  it('decodes the captured blobs (sanity)', () => {
    expect(mp2.length).toBe(1343);
    expect(sfl.length).toBe(2186);
  });

  it('keeps every MP2 vessel as primary and adds SFL gap-fills only', () => {
    const { ships, sflGapFills } = mergeVesselFinderSets(mp2, sfl);
    expect(ships.length).toBe(mp2.length + sflGapFills);
    expect(sflGapFills).toBeGreaterThan(0);
    expect(sflGapFills).toBeLessThanOrEqual(sfl.length);

    // First mp2.length entries are the identified vessels (9-digit MMSI).
    for (let i = 0; i < mp2.length; i++) {
      expect(/^\d{9}$/.test(ships[i].mmsi)).toBe(true);
      expect(ships[i].source).toBe('vesselfinder');
    }
    // The remainder are synthetic, nameless SFL blips.
    for (let i = mp2.length; i < ships.length; i++) {
      expect(/^vf_sfl_\d+$/.test(ships[i].mmsi)).toBe(true);
      expect(ships[i].name).toBe('');
    }
  });

  it('drops SFL blips that coincide with an MP2 vessel (proximity dedup)', () => {
    const { ships } = mergeVesselFinderSets(mp2, sfl);
    // No MP2 cell should be re-introduced by an SFL gap-fill.
    const PROX = 10;
    const mp2Cells = new Set(mp2.map((s) => `${Math.round(s.lat * PROX)},${Math.round(s.lon * PROX)}`));
    const sflBlips = ships.filter((s) => s.mmsi.startsWith('vf_sfl_'));
    for (const b of sflBlips) {
      expect(mp2Cells.has(`${Math.round(b.lat * PROX)},${Math.round(b.lon * PROX)}`)).toBe(false);
    }
  });

  it('contains a known identified vessel from the capture', () => {
    const { ships } = mergeVesselFinderSets(mp2, sfl);
    const xin = ships.find((s) => s.mmsi === '477639800');
    expect(xin).toBeDefined();
    expect(xin.name).toBe('XIN HAN YANG');
  });
});

describe('normalizeViewportShips — global-feed wire shape', () => {
  const mp2 = decodeMp2(FIXTURE('mp2.bin'));
  const sfl = decodeSfl(FIXTURE('sfl.bin'));

  it('maps every merged ship onto the global-feed fields', () => {
    const { ships } = mergeVesselFinderSets(mp2, sfl);
    const fetchedAt = 1_700_000_000_000;
    const normalized = normalizeViewportShips(ships, fetchedAt);
    expect(normalized.length).toBe(ships.length);

    for (const s of normalized) {
      expect(s).toHaveProperty('mmsi');
      expect(s).toHaveProperty('name');
      expect(s).toHaveProperty('lat');
      expect(s).toHaveProperty('lon');
      expect(s).toHaveProperty('sog');
      expect(s).toHaveProperty('cog');
      expect(s.heading).toBe(s.cog);     // VF has no true heading → COG
      expect(s.navStatus).toBe(15);      // VF has no nav-status → 15
      expect(s.source).toBe('vesselfinder');
      expect(s.lastUpdate).toBe(fetchedAt);
      // lat/lon rounded to 5 decimals; sog/cog/heading to 1 decimal.
      expect(s.lat).toBe(Math.round(s.lat * 1e5) / 1e5);
      expect(s.lon).toBe(Math.round(s.lon * 1e5) / 1e5);
      expect(s.sog).toBe(Math.round(s.sog * 10) / 10);
      expect(s.cog).toBe(Math.round(s.cog * 10) / 10);
    }
  });

  it('preserves identity + rounds the known vessel correctly', () => {
    const { ships } = mergeVesselFinderSets(mp2, sfl);
    const raw = ships.find((s) => s.mmsi === '477639800');
    const [norm] = normalizeViewportShips([raw], 5_000);
    expect(norm).toEqual({
      mmsi: '477639800',
      name: 'XIN HAN YANG',
      lat: Math.round(raw.lat * 1e5) / 1e5,
      lon: Math.round(raw.lon * 1e5) / 1e5,
      sog: Math.round(raw.sog * 10) / 10,
      cog: Math.round(raw.cog * 10) / 10,
      heading: Math.round(raw.cog * 10) / 10,
      navStatus: 15,
      shipType: raw.shipType,
      source: 'vesselfinder',
      lastUpdate: 5_000,
    });
  });
});

// ---------------------------------------------------------------------------
// getVesselFinderViewport — cache + throttle + concurrency + fallback
// ---------------------------------------------------------------------------

describe('getVesselFinderViewport — orchestration (seam + fake timers)', () => {
  const T0 = 1_000_000;

  /** A normalized VF ship the upstream seam can return. */
  const ship = (mmsi, fetchedAt) => ({
    mmsi, name: mmsi, lat: 41, lon: 11, sog: 1, cog: 2, heading: 2,
    navStatus: 15, shipType: 'cargo', source: 'vesselfinder', lastUpdate: fetchedAt,
  });

  beforeEach(() => {
    __resetVesselFinderViewportCacheForTest();
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });

  afterEach(() => {
    vi.useRealTimers();
    __resetVesselFinderViewportCacheForTest();
  });

  it('fetches once then serves the per-region cache within TTL', async () => {
    let calls = 0;
    __setViewportUpstreamFetchForTest(async (bbox, zoom, fetchedAt) => {
      calls += 1;
      return [ship('111111111', fetchedAt)];
    });

    const bbox = { minLon: 10, minLat: 40, maxLon: 12, maxLat: 42 };
    const first = await getVesselFinderViewport(bbox, 7);
    expect(calls).toBe(1);
    expect(first.cached).toBeUndefined();
    expect(first.ships).toHaveLength(1);
    expect(first.zoom).toBe(7);
    expect(first.bbox).toEqual(bbox);

    // Within TTL → served from cache, no new upstream call.
    vi.setSystemTime(T0 + VF_VIEWPORT_CACHE_TTL_MS - 1);
    const second = await getVesselFinderViewport(bbox, 7);
    expect(calls).toBe(1);
    expect(second.cached).toBe(true);
    expect(second.ships).toHaveLength(1);
  });

  it('re-fetches once the TTL has expired', async () => {
    let calls = 0;
    __setViewportUpstreamFetchForTest(async () => { calls += 1; return []; });

    const bbox = { minLon: 10, minLat: 40, maxLon: 12, maxLat: 42 };
    await getVesselFinderViewport(bbox, 7);
    expect(calls).toBe(1);

    vi.setSystemTime(T0 + VF_VIEWPORT_CACHE_TTL_MS + 1);
    await getVesselFinderViewport(bbox, 7);
    expect(calls).toBe(2);
  });

  it('throttles a new region within the min-interval and serves empty', async () => {
    let calls = 0;
    __setViewportUpstreamFetchForTest(async () => { calls += 1; return []; });

    await getVesselFinderViewport({ minLon: 10, minLat: 40, maxLon: 12, maxLat: 42 }, 7);
    expect(calls).toBe(1);

    // A different region, still within the min-interval since the last upstream call.
    vi.setSystemTime(T0 + VF_VIEWPORT_MIN_UPSTREAM_INTERVAL_MS - 1);
    const throttled = await getVesselFinderViewport(
      { minLon: 100, minLat: 10, maxLon: 102, maxLat: 12 }, 7,
    );
    expect(calls).toBe(1);            // no upstream call
    expect(throttled.throttled).toBe(true);
    expect(throttled.ships).toEqual([]);
    expect(throttled.count).toBe(0);
  });

  it('coalesces concurrent identical requests into one upstream fetch', async () => {
    let calls = 0;
    let resolveUpstream;
    __setViewportUpstreamFetchForTest(() => new Promise((resolve) => {
      calls += 1;
      resolveUpstream = () => resolve([ship('222222222', T0)]);
    }));

    const bbox = { minLon: 10, minLat: 40, maxLon: 12, maxLat: 42 };
    const p1 = getVesselFinderViewport(bbox, 7);
    const p2 = getVesselFinderViewport(bbox, 7); // same key, in-flight → coalesced
    expect(calls).toBe(1);

    resolveUpstream();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe(r2);               // exact same promise/result
    expect(calls).toBe(1);
    expect(r1.ships).toHaveLength(1);
  });

  it('caps concurrent upstream fetches and serves empty beyond the cap', async () => {
    expect(VF_VIEWPORT_MAX_CONCURRENT).toBe(3);
    const resolvers = [];
    __setViewportUpstreamFetchForTest(() => new Promise((resolve) => {
      resolvers.push(() => resolve([]));
    }));

    // Launch MAX_CONCURRENT fetches for distinct regions, advancing past the
    // min-interval between each so only the concurrency cap can gate them.
    const regions = [
      { minLon: 0, minLat: 0, maxLon: 2, maxLat: 2 },
      { minLon: 50, minLat: 0, maxLon: 52, maxLat: 2 },
      { minLon: -50, minLat: 0, maxLon: -48, maxLat: 2 },
    ];
    const inflight = [];
    for (let i = 0; i < regions.length; i++) {
      vi.setSystemTime(T0 + i * VF_VIEWPORT_MIN_UPSTREAM_INTERVAL_MS);
      inflight.push(getVesselFinderViewport(regions[i], 7));
    }
    expect(resolvers.length).toBe(VF_VIEWPORT_MAX_CONCURRENT);

    // A 4th distinct region — min-interval OK, but the cap is full → empty.
    vi.setSystemTime(T0 + regions.length * VF_VIEWPORT_MIN_UPSTREAM_INTERVAL_MS);
    const capped = await getVesselFinderViewport(
      { minLon: 100, minLat: 0, maxLon: 102, maxLat: 2 }, 7,
    );
    expect(capped.throttled).toBe(true);
    expect(capped.ships).toEqual([]);
    expect(resolvers.length).toBe(VF_VIEWPORT_MAX_CONCURRENT); // still no 4th call

    resolvers.forEach((r) => r());
    await Promise.all(inflight);
  });

  it('serves empty on upstream error when nothing is cached (never throws)', async () => {
    __setViewportUpstreamFetchForTest(async () => { throw new Error('boom-503'); });
    const result = await getVesselFinderViewport(
      { minLon: 10, minLat: 40, maxLon: 12, maxLat: 42 }, 7,
    );
    expect(result.ships).toEqual([]);
    expect(result.count).toBe(0);
    expect(result.error).toMatch(/boom-503/);
  });

  it('serves the last good cached region on a later upstream error', async () => {
    let mode = 'ok';
    __setViewportUpstreamFetchForTest(async (bbox, zoom, fetchedAt) => {
      if (mode === 'fail') throw new Error('boom-429');
      return [ship('333333333', fetchedAt)];
    });

    const bbox = { minLon: 10, minLat: 40, maxLon: 12, maxLat: 42 };
    const good = await getVesselFinderViewport(bbox, 7);
    expect(good.ships).toHaveLength(1);

    // TTL expires (and we're past the min-interval) → a real fetch is attempted,
    // which now fails → the last good region for this key is served.
    mode = 'fail';
    vi.setSystemTime(T0 + VF_VIEWPORT_CACHE_TTL_MS + 1);
    const stale = await getVesselFinderViewport(bbox, 7);
    expect(stale.cached).toBe(true);
    expect(stale.error).toMatch(/boom-429/);
    expect(stale.ships).toHaveLength(1);   // last good region
  });
});
