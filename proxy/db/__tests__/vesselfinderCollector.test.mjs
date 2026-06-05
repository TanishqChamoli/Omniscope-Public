// @vitest-environment node
//
// Tests for the always-on VesselFinder snapshot collector.
//
//   • mergeVesselFinderIntoCache — the AIS-preferred, MMSI-keyed, source-tagged
//     merge policy + rolling-window eviction (synthetic, deterministic inputs).
//   • Real-fixture integration — decode the captured VesselFinder binary blobs
//     (notes/vf/{mp2,sfl}.bin, copied into ./fixtures/) with the production
//     decoders and run them through the real merge, exercising the full
//     decode → merge path on real data (NO mocks, NO network).
//   • Registration metadata + polite-client interval invariants.

import { readFileSync } from 'node:fs';
import { describe, expect, it, beforeEach } from 'vitest';

import {
  mergeVesselFinderIntoCache,
  createVesselfinderCollector,
  correlateVfBlip,
  movementBudgetMeters,
  VF_CORRELATION_DEFAULTS,
  VESSELFINDER_COLLECTOR_NAME,
  VF_POLL_INTERVAL_MS,
} from '../vesselfinderCollector.mjs';
import {
  applyShipUnionUpdate,
  computeShipType,
  UNION_WINDOW_MS,
} from '../shipsCollector.mjs';
import { decodeSfl, decodeMp2 } from '../../vesselfinderDecoder.mjs';
import { getCollectorState } from '../registry.mjs';
import { VF_CACHE_TTL_MS } from '../../vesselfinderSource.mjs';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** A live AIS cache entry (source:'ais'), the shape shipsCollector produces. */
function makeAisEntry(overrides = {}) {
  return {
    mmsi: '477639800',
    source: 'ais',
    lat: 10,
    lon: 20,
    sog: 12.3,
    cog: 90,
    heading: 88,
    navStatus: 0,
    name: '',
    shipTypeCode: null,
    flag: null,
    destination: null,
    lastSeen: 1_000,
    ...overrides,
  };
}

/** A decoded VesselFinder MP2 vessel (real MMSI), as the source module emits. */
function makeVfShip(overrides = {}) {
  return {
    mmsi: '477639800',
    name: 'XIN HAN YANG',
    lat: 15.8,
    lon: -106.9,
    sog: 4.5,
    cog: 292.5,
    shipType: 'cargo',
    source: 'vesselfinder',
    ...overrides,
  };
}

const FIXTURE = (name) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

// ---------------------------------------------------------------------------
// mergeVesselFinderIntoCache — merge / dedup policy
// ---------------------------------------------------------------------------

describe('mergeVesselFinderIntoCache — VF-only vessels', () => {
  /** @type {Map<string, object>} */
  let cache;
  beforeEach(() => { cache = new Map(); });

  it('adds a VF-only vessel keyed by real MMSI, tagged source:vesselfinder', () => {
    const stats = mergeVesselFinderIntoCache(cache, [makeVfShip()], 5_000, 0);
    expect(stats).toMatchObject({ upserted: 1, enriched: 0, skipped: 0 });
    const v = cache.get('477639800');
    expect(v).toMatchObject({
      mmsi: '477639800',
      source: 'vesselfinder',
      lat: 15.8,
      lon: -106.9,
      sog: 4.5,
      cog: 292.5,
      heading: 292.5, // VF has no true heading → COG
      navStatus: 15,
      name: 'XIN HAN YANG',
      shipType: 'cargo',
      lastSeen: 5_000,
    });
  });

  it('derives a flag for a real MMSI via MID (477 → HK)', () => {
    mergeVesselFinderIntoCache(cache, [makeVfShip()], 5_000, 0);
    expect(cache.get('477639800').flag).toBe('HK');
  });

  it('assigns a no-MMSI SFL gap-fill a STABLE synthetic vfsfl id (not a position hash)', () => {
    const sfl = { name: '', lat: 12.3456, lon: -98.7654, sog: 3, cog: 180, shipType: 'tanker', source: 'vesselfinder' };
    const stats = mergeVesselFinderIntoCache(cache, [sfl], 5_000, 0);
    expect(stats).toMatchObject({ upserted: 1, skipped: 0 });
    const [key] = [...cache.keys()];
    expect(key).toMatch(/^vfsfl:\d+$/);                 // stable synthetic id, NOT vfsfl:<lat>:<lon>
    expect(cache.get(key)).toMatchObject({ mmsi: key, source: 'vesselfinder', shipType: 'tanker', name: '' });
    expect(cache.get(key).flag).toBeNull();             // no MMSI → no MID flag
  });

  it('a MOVING SFL blip refreshes the SAME entry across polls (stable identity, no churn)', () => {
    // Poll 1: blip appears, mints a stable id.
    mergeVesselFinderIntoCache(cache, [{ lat: 30.0, lon: 40.0, sog: 10, cog: 90, shipType: 'cargo', source: 'vesselfinder' }], 5_000, 0);
    expect(cache.size).toBe(1);
    const [key1] = [...cache.keys()];
    // Poll 2 (~110 s later): same vessel moved ~0.29 km east → correlates to key1.
    mergeVesselFinderIntoCache(cache, [{ lat: 30.0, lon: 40.003, sog: 10, cog: 90, shipType: 'cargo', source: 'vesselfinder' }], 115_000, 0);
    expect(cache.size).toBe(1);                          // NO new entry — same identity
    const [key2] = [...cache.keys()];
    expect(key2).toBe(key1);                             // SAME stable id
    expect(cache.get(key2)).toMatchObject({ lat: 30.0, lon: 40.003, lastSeen: 115_000 });
  });

  it('a FAR SFL blip (beyond the movement budget) gets a NEW stable id', () => {
    mergeVesselFinderIntoCache(cache, [{ lat: 0, lon: 0.5, sog: 5, cog: 0, shipType: 'other', source: 'vesselfinder' }], 5_000, 0);
    const [key1] = [...cache.keys()];
    // ~110 s later, a blip 5° (~556 km) away — impossible to be the same vessel.
    mergeVesselFinderIntoCache(cache, [{ lat: 5, lon: 0.5, sog: 5, cog: 0, shipType: 'other', source: 'vesselfinder' }], 115_000, 0);
    expect(cache.size).toBe(2);                          // distinct vessels → distinct ids
    const keys = [...cache.keys()];
    expect(keys).toContain(key1);
    expect(keys.every((k) => /^vfsfl:\d+$/.test(k))).toBe(true);
  });

  it('does NOT collapse two distinct SFL blips in the SAME poll, even when near each other', () => {
    // Two blips ~0.44 km apart (inside the 800 m floor) but BOTH present this
    // cycle: the claimed-key guard keeps them as two distinct tracks.
    const a = { lat: 10.0, lon: 20.0, sog: 1, cog: 0, shipType: 'other', source: 'vesselfinder' };
    const b = { lat: 10.0, lon: 20.004, sog: 1, cog: 0, shipType: 'other', source: 'vesselfinder' };
    const stats = mergeVesselFinderIntoCache(cache, [a, b], 5_000, 0);
    expect(stats.upserted).toBe(2);
    expect(cache.size).toBe(2);
  });

  it('never correlates an SFL blip onto an AIS-owned entry (AIS authoritative)', () => {
    // AIS vessel sitting exactly where an SFL blip lands.
    cache.set('477639800', makeAisEntry({ lat: 25.0, lon: 55.0, lastSeen: 5_000 }));
    mergeVesselFinderIntoCache(cache, [{ lat: 25.0, lon: 55.0, sog: 1, cog: 1, shipType: 'tanker', source: 'vesselfinder' }], 6_000, 0);
    expect(cache.size).toBe(2);                          // SFL did NOT fold into the AIS entry
    expect(cache.get('477639800').source).toBe('ais');  // AIS untouched
    const sflKey = [...cache.keys()].find((k) => k.startsWith('vfsfl:'));
    expect(sflKey).toMatch(/^vfsfl:\d+$/);
  });

  it('re-merging the same SFL batch refreshes in place (no unbounded growth)', () => {
    const sfl = { name: '', lat: 1.111, lon: 2.222, sog: 0, cog: 0, shipType: 'other', source: 'vesselfinder' };
    mergeVesselFinderIntoCache(cache, [sfl], 5_000, 0);
    const sizeAfterFirst = cache.size;
    mergeVesselFinderIntoCache(cache, [sfl], 6_000, 0);
    expect(cache.size).toBe(sizeAfterFirst); // same position → same key, updated
    const [key] = [...cache.keys()];
    expect(cache.get(key).lastSeen).toBe(6_000);
  });

  it('skips invalid coordinates and null-island', () => {
    const bad = [
      { mmsi: '111111111', lat: NaN, lon: 5, sog: 1, cog: 1, shipType: 'other', source: 'vesselfinder' },
      { mmsi: '222222222', lat: 95, lon: 5, sog: 1, cog: 1, shipType: 'other', source: 'vesselfinder' },
      { mmsi: '333333333', lat: 0, lon: 0, sog: 1, cog: 1, shipType: 'other', source: 'vesselfinder' },
    ];
    const stats = mergeVesselFinderIntoCache(cache, bad, 5_000, 0);
    expect(stats).toMatchObject({ upserted: 0, skipped: 3 });
    expect(cache.size).toBe(0);
  });
});

describe('mergeVesselFinderIntoCache — AIS-owned vessels (AIS preferred)', () => {
  /** @type {Map<string, object>} */
  let cache;
  beforeEach(() => { cache = new Map(); });

  it('never overrides AIS position / kinematics / lastSeen', () => {
    cache.set('477639800', makeAisEntry({ lat: 10, lon: 20, sog: 12.3, cog: 90, heading: 88, lastSeen: 1_000 }));
    const stats = mergeVesselFinderIntoCache(cache, [makeVfShip({ lat: 15.8, lon: -106.9, sog: 4.5 })], 5_000, 0);
    const v = cache.get('477639800');
    expect(v.source).toBe('ais');         // stays AIS
    expect(v.lat).toBe(10);               // AIS position preserved
    expect(v.lon).toBe(20);
    expect(v.sog).toBe(12.3);             // AIS kinematics preserved
    expect(v.cog).toBe(90);
    expect(v.heading).toBe(88);
    expect(v.lastSeen).toBe(1_000);       // AIS lifecycle untouched (not bumped to 5000)
    expect(stats.enriched).toBe(1);       // counted as an enrichment, not an upsert
    expect(stats.upserted).toBe(0);
  });

  it('fills the name and flag that AIS lacks', () => {
    cache.set('477639800', makeAisEntry({ name: '', flag: null }));
    mergeVesselFinderIntoCache(cache, [makeVfShip({ name: 'XIN HAN YANG' })], 5_000, 0);
    const v = cache.get('477639800');
    expect(v.name).toBe('XIN HAN YANG'); // VF filled the empty AIS name
    expect(v.flag).toBe('HK');           // VF filled the missing flag
  });

  it('does NOT overwrite an AIS name/flag that is already set', () => {
    cache.set('477639800', makeAisEntry({ name: 'AIS REAL NAME', flag: 'US' }));
    mergeVesselFinderIntoCache(cache, [makeVfShip({ name: 'VF NAME' })], 5_000, 0);
    const v = cache.get('477639800');
    expect(v.name).toBe('AIS REAL NAME');
    expect(v.flag).toBe('US');
  });

  it('fills type only when AIS has no usable classification', () => {
    // AIS without a type code (computeShipType → 'other') gets VF's type.
    cache.set('477639800', makeAisEntry({ shipTypeCode: null, navStatus: 0 }));
    mergeVesselFinderIntoCache(cache, [makeVfShip({ shipType: 'tanker' })], 5_000, 0);
    expect(cache.get('477639800').shipType).toBe('tanker');
  });

  it('does NOT override an AIS type derived from a real AIS code', () => {
    cache.set('477639800', makeAisEntry({ shipTypeCode: 70 })); // cargo via AIS code
    mergeVesselFinderIntoCache(cache, [makeVfShip({ shipType: 'tanker' })], 5_000, 0);
    const v = cache.get('477639800');
    expect(v.shipType).toBeUndefined();              // no patch applied
    expect(computeShipType(v)).toBe('cargo');        // AIS code still wins
  });

  it('flips a VF-only entry to AIS when AIS later sights it (applyShipUnionUpdate)', () => {
    // 1. VF-only entry first.
    mergeVesselFinderIntoCache(cache, [makeVfShip({ lat: 15.8, lon: -106.9 })], 5_000, 0);
    expect(cache.get('477639800').source).toBe('vesselfinder');
    // 2. AIS PositionReport arrives (entry carries source:'ais').
    applyShipUnionUpdate(cache, [{
      mmsi: '477639800', source: 'ais', lat: 30, lon: 40, sog: 9, cog: 1, heading: 1,
      navStatus: 0, name: '', shipTypeCode: null, flag: null, destination: null,
    }], 6_000, 0);
    const v = cache.get('477639800');
    expect(v.source).toBe('ais');  // AIS takes ownership
    expect(v.lat).toBe(30);        // AIS position wins
    expect(v.lon).toBe(40);
    expect(v.lastSeen).toBe(6_000);
  });
});

describe('mergeVesselFinderIntoCache — eviction (rolling window)', () => {
  it('evicts entries older than the cutoff, keeps fresh ones', () => {
    const cache = new Map();
    cache.set('OLD', makeAisEntry({ mmsi: 'OLD', lastSeen: 1_000 }));
    // nowMs=10000, cutoff=2000 → OLD (1000) evicted; the freshly merged VF entry kept.
    const stats = mergeVesselFinderIntoCache(cache, [makeVfShip({ mmsi: '636000001' })], 10_000, 2_000);
    expect(cache.has('OLD')).toBe(false);
    expect(cache.has('636000001')).toBe(true);
    expect(stats.evicted).toBe(1);
  });

  it('never evicts an entry it just upserted (lastSeen = nowMs >= cutoff)', () => {
    const cache = new Map();
    const nowMs = 50_000;
    mergeVesselFinderIntoCache(cache, [makeVfShip()], nowMs, nowMs - UNION_WINDOW_MS);
    expect(cache.has('477639800')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// movementBudgetMeters + correlateVfBlip — pure SFL correlation helpers
// ---------------------------------------------------------------------------

describe('movementBudgetMeters', () => {
  it('returns the floor for zero / tiny elapsed time', () => {
    expect(movementBudgetMeters(0)).toBe(VF_CORRELATION_DEFAULTS.floorMeters);
    expect(movementBudgetMeters(1)).toBe(VF_CORRELATION_DEFAULTS.floorMeters);
  });

  it('grows linearly with elapsed time, between floor and cap', () => {
    // 110 s × 35 kn × (1852/3600) ≈ 1980.6 m — between floor (800) and cap (10000).
    const r = movementBudgetMeters(110_000);
    expect(r).toBeGreaterThan(VF_CORRELATION_DEFAULTS.floorMeters);
    expect(r).toBeLessThan(VF_CORRELATION_DEFAULTS.capMeters);
    expect(r).toBeCloseTo(1980.6, 0);
  });

  it('clamps to the cap for very large elapsed time', () => {
    expect(movementBudgetMeters(60 * 60 * 1000)).toBe(VF_CORRELATION_DEFAULTS.capMeters);
  });

  it('honours custom params (floor + cap)', () => {
    const params = { floorMeters: 50, maxKnots: 10, capMeters: 100 };
    expect(movementBudgetMeters(0, params)).toBe(50);
    expect(movementBudgetMeters(10 * 60 * 60 * 1000, params)).toBe(100);
  });
});

describe('correlateVfBlip', () => {
  /** A VF-owned SFL cache entry at a position, last seen at t. */
  const vfsfl = (lat, lon, lastSeen) => ({ source: 'vesselfinder', lat, lon, lastSeen });

  it('returns null for an empty cache (nothing to correlate to)', () => {
    expect(correlateVfBlip({ lat: 10, lon: 20 }, new Map(), 1_000).matchedKey).toBeNull();
  });

  it('matches the nearest VF SFL track within the movement budget', () => {
    const cache = new Map([['vfsfl:1', vfsfl(10, 20, 0)]]);
    // ~329 m away, 110 s elapsed → budget ≈ 1981 m → match.
    const { matchedKey, distanceMeters } = correlateVfBlip({ lat: 10, lon: 20.003 }, cache, 110_000);
    expect(matchedKey).toBe('vfsfl:1');
    expect(distanceMeters).toBeGreaterThan(0);
    expect(distanceMeters).toBeLessThan(1_981);
  });

  it('returns null when the only candidate is beyond the movement budget', () => {
    const cache = new Map([['vfsfl:1', vfsfl(10, 20, 0)]]);
    // ~5° (~548 km) away — far beyond any plausible budget.
    expect(correlateVfBlip({ lat: 10, lon: 25 }, cache, 110_000).matchedKey).toBeNull();
  });

  it('picks the CLOSEST of several in-budget candidates', () => {
    const cache = new Map([
      ['vfsfl:far', vfsfl(10, 20.01, 0)],   // ~1.1 km
      ['vfsfl:near', vfsfl(10, 20.002, 0)], // ~0.22 km
    ]);
    expect(correlateVfBlip({ lat: 10, lon: 20 }, cache, 200_000).matchedKey).toBe('vfsfl:near');
  });

  it('never correlates onto an AIS-owned entry, even at the exact position', () => {
    const cache = new Map([['477639800', { source: 'ais', lat: 10, lon: 20, lastSeen: 0 }]]);
    expect(correlateVfBlip({ lat: 10, lon: 20 }, cache, 1_000).matchedKey).toBeNull();
  });

  it('skips keys already claimed this cycle', () => {
    const cache = new Map([['vfsfl:1', vfsfl(10, 20, 0)]]);
    const claimed = new Set(['vfsfl:1']);
    expect(correlateVfBlip({ lat: 10, lon: 20 }, cache, 1_000, claimed).matchedKey).toBeNull();
  });

  it('returns null for a blip with invalid coordinates', () => {
    const cache = new Map([['vfsfl:1', vfsfl(10, 20, 0)]]);
    expect(correlateVfBlip({ lat: NaN, lon: 20 }, cache, 1_000).matchedKey).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Real-fixture integration — decode → merge on captured VesselFinder data
// ---------------------------------------------------------------------------

describe('real VesselFinder fixtures — decode → merge', () => {
  const mp2 = decodeMp2(FIXTURE('mp2.bin'));
  const sfl = decodeSfl(FIXTURE('sfl.bin'));

  it('decodes the captured blobs (sanity)', () => {
    expect(mp2.length).toBe(1343);
    expect(sfl.length).toBe(2186);
    expect(mp2.every((s) => /^\d{9}$/.test(s.mmsi))).toBe(true);
  });

  it('merges every identified MP2 vessel, tagged + typed', () => {
    const cache = new Map();
    const stats = mergeVesselFinderIntoCache(cache, mp2, 5_000, 0);
    // All 1343 MP2 MMSIs in this capture are unique, but exactly one vessel
    // (MMSI 249310000 "TAKE IT EASIER") reports null-island (0,0), which the
    // merge policy skips → 1342 upserted, 1 skipped, one cache entry each.
    expect(stats.upserted).toBe(1342);
    expect(stats.skipped).toBe(1);
    expect(cache.size).toBe(1342);
    expect(cache.has('249310000')).toBe(false); // null-island vessel rejected
    for (const v of cache.values()) {
      expect(v.source).toBe('vesselfinder');
      expect(v.lastSeen).toBe(5_000);
      expect(typeof v.shipType).toBe('string');
    }
    // Spot-check a known vessel from the capture.
    const xin = cache.get('477639800');
    expect(xin.name).toBe('XIN HAN YANG');
    expect(xin.flag).toBe('HK');
  });

  it('AIS overlap on real MMSI keeps AIS position and only fills static gaps', () => {
    const cache = new Map();
    // Pre-seed AIS for a real MP2 MMSI at a deliberately different position, no name/type.
    cache.set('477639800', makeAisEntry({
      mmsi: '477639800', lat: 1.5, lon: 2.5, sog: 20, cog: 45, heading: 45,
      name: '', shipTypeCode: null, flag: null, lastSeen: 4_000,
    }));
    mergeVesselFinderIntoCache(cache, mp2, 5_000, 0);
    const v = cache.get('477639800');
    expect(v.source).toBe('ais');     // AIS still owns it
    expect(v.lat).toBe(1.5);          // AIS position preserved (NOT the VF position)
    expect(v.lon).toBe(2.5);
    expect(v.sog).toBe(20);
    expect(v.lastSeen).toBe(4_000);   // AIS lifecycle untouched
    expect(v.name).toBe('XIN HAN YANG'); // VF filled the missing static name
  });

  it('correlates SFL gap-fills to stable synthetic ids and stays stable across a re-merge', () => {
    const cache = new Map();
    mergeVesselFinderIntoCache(cache, sfl, 5_000, 0);
    const sizeFirst = cache.size;
    expect(sizeFirst).toBeGreaterThan(0);
    expect([...cache.keys()].every((k) => /^vfsfl:\d+$/.test(k))).toBe(true);
    // Re-merge identical SFL → each blip correlates to its own track (dist ≈ 0),
    // refreshed in place, no growth (stable cross-poll identity).
    mergeVesselFinderIntoCache(cache, sfl, 6_000, 0);
    expect(cache.size).toBe(sizeFirst);
    for (const v of cache.values()) {
      expect(v.source).toBe('vesselfinder');
      expect(v.lastSeen).toBe(6_000);
    }
  });

  it('produces the full AIS ∪ VF union for the global endpoint', () => {
    const cache = new Map();
    // Seed some live AIS vessels (one overlaps an MP2 MMSI).
    const aisMmsis = ['477639800', '111000001', '111000002'];
    for (const mmsi of aisMmsis) {
      cache.set(mmsi, makeAisEntry({ mmsi, lat: 0.1, lon: 0.2, name: `AIS ${mmsi}`, shipTypeCode: 70, lastSeen: 4_900 }));
    }
    const before = cache.size;
    mergeVesselFinderIntoCache(cache, [...mp2, ...sfl], 5_000, 0);
    // Union grew by VF-only vessels (MP2 minus the 1 overlap, plus SFL position cells).
    expect(cache.size).toBeGreaterThan(before);
    // The overlapping AIS vessel kept its AIS identity + position.
    const overlap = cache.get('477639800');
    expect(overlap.source).toBe('ais');
    expect(overlap.lat).toBe(0.1);
    // Both provenance tags are present in the union.
    const sources = new Set([...cache.values()].map((v) => v.source ?? 'ais'));
    expect(sources.has('ais')).toBe(true);
    expect(sources.has('vesselfinder')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Registration metadata + polite-client invariants
// ---------------------------------------------------------------------------

describe('createVesselfinderCollector — registration + politeness', () => {
  it('registers under the expected name with the default interval', () => {
    const handle = createVesselfinderCollector();
    expect(typeof handle.stop).toBe('function');
    const state = getCollectorState(VESSELFINDER_COLLECTOR_NAME);
    expect(state).not.toBeNull();
    expect(state.name).toBe(VESSELFINDER_COLLECTOR_NAME);
    expect(state.intervalMs).toBe(VF_POLL_INTERVAL_MS);
    expect(state.enabled).toBe(true);
    expect(state.running).toBe(false); // not started until startAllCollectors()
  });

  it('uses a polite poll interval (90–120 s, below the source cache TTL)', () => {
    expect(VF_POLL_INTERVAL_MS).toBeGreaterThanOrEqual(90_000);
    expect(VF_POLL_INTERVAL_MS).toBeLessThanOrEqual(120_000);
    expect(VF_POLL_INTERVAL_MS).toBeLessThan(VF_CACHE_TTL_MS); // keeps route cache warm
  });
});
