// @vitest-environment node
import { describe, expect, it, beforeEach } from 'vitest';
import { applyUnionUpdate } from '../collector.mjs';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeEntry(overrides = {}) {
  return {
    hex: 'abc123',
    lat: 51.5,
    lon: -0.1,
    alt: 35000,
    gs: 450,
    track: 270,
    baroRate: 0,
    squawk: '1234',
    nic: 8,
    nacP: 9,
    callsign: 'BA001',
    registration: 'G-ABCD',
    type: 'A320',
    dbFlags: 0,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('applyUnionUpdate — rolling-union cache', () => {
  /** @type {Map<string, object>} */
  let cache;

  beforeEach(() => {
    cache = new Map();
  });

  it('adds new aircraft to an empty cache', () => {
    applyUnionUpdate(cache, [makeEntry({ hex: 'aaa111' })], 1000, 0);
    expect(cache.size).toBe(1);
    expect(cache.get('aaa111')).toMatchObject({ hex: 'aaa111', lat: 51.5, lastSeen: 1000 });
  });

  it('upserts existing aircraft with latest position and bumped lastSeen', () => {
    applyUnionUpdate(cache, [makeEntry({ hex: 'aaa111', lat: 10 })], 1000, 0);
    applyUnionUpdate(cache, [makeEntry({ hex: 'aaa111', lat: 20 })], 2000, 0);
    expect(cache.size).toBe(1);
    const entry = cache.get('aaa111');
    expect(entry.lat).toBe(20);
    expect(entry.lastSeen).toBe(2000);
  });

  it('keeps aircraft within the union window even if absent from fresh batch', () => {
    // 'aaa111' seen at t=1000; new fetch at t=1500 with cutoff=500 → 1000 > 500, keep.
    applyUnionUpdate(cache, [makeEntry({ hex: 'aaa111' })], 1000, 0);
    applyUnionUpdate(cache, [makeEntry({ hex: 'bbb222' })], 1500, 500);
    expect(cache.has('aaa111')).toBe(true);
    expect(cache.has('bbb222')).toBe(true);
  });

  it('evicts aircraft whose lastSeen is older than the cutoff', () => {
    applyUnionUpdate(cache, [makeEntry({ hex: 'old111' })], 1000, 0);
    // cutoff=1001 > old111.lastSeen=1000 → evicted
    applyUnionUpdate(cache, [makeEntry({ hex: 'new222' })], 2000, 1001);
    expect(cache.has('old111')).toBe(false);
    expect(cache.has('new222')).toBe(true);
  });

  it('evicts nothing when all entries are within the window', () => {
    applyUnionUpdate(cache, [makeEntry({ hex: 'a1' }), makeEntry({ hex: 'a2' })], 1000, 0);
    // cutoff=900 < lastSeen=1000 → both kept
    applyUnionUpdate(cache, [], 1500, 900);
    expect(cache.size).toBe(2);
  });

  it('handles empty fresh batch (eviction only)', () => {
    applyUnionUpdate(cache, [makeEntry({ hex: 'stale' })], 100, 0);
    // cutoff=200 > stale.lastSeen=100 → evicted
    applyUnionUpdate(cache, [], 2000, 200);
    expect(cache.size).toBe(0);
  });

  it('reappearing aircraft updates to new position (flicker recovery)', () => {
    // First seen at t=1000 at lat=10
    applyUnionUpdate(cache, [makeEntry({ hex: 'flickr', lat: 10 })], 1000, 0);
    // Absent at t=1005 (feeder flicker) — cutoff=0 so not evicted
    applyUnionUpdate(cache, [], 1005, 0);
    expect(cache.get('flickr').lat).toBe(10); // still visible with last known position
    // Reappears at t=1010 with new position lat=15
    applyUnionUpdate(cache, [makeEntry({ hex: 'flickr', lat: 15 })], 1010, 0);
    expect(cache.get('flickr').lat).toBe(15);
    expect(cache.get('flickr').lastSeen).toBe(1010);
  });

  it('union count equals or exceeds a single raw fetch when aircraft flicker', () => {
    // Simulate two fetches: A sees [ac1, ac2, ac3], B sees only [ac2, ac3] (ac1 flickered).
    const fetchA = [
      makeEntry({ hex: 'ac1', lat: 1 }),
      makeEntry({ hex: 'ac2', lat: 2 }),
      makeEntry({ hex: 'ac3', lat: 3 }),
    ];
    const fetchB = [
      makeEntry({ hex: 'ac2', lat: 2 }),
      makeEntry({ hex: 'ac3', lat: 3 }),
    ];

    applyUnionUpdate(cache, fetchA, 1000, 0);      // all 3 seen at t=1000
    applyUnionUpdate(cache, fetchB, 6000, 0);       // ac1 absent, but cutoff=0 → kept

    // Union holds all 3 even though the latest fetch only had 2
    expect(cache.size).toBe(3);
    expect(cache.has('ac1')).toBe(true); // flicker-recovered
    expect(cache.get('ac1').lastSeen).toBe(1000); // last known timestamp preserved
  });

  it('map size stabilizes — does not grow unbounded as aircraft leave', () => {
    // Add 100 aircraft at t=1000
    const batch = Array.from({ length: 100 }, (_, i) => makeEntry({ hex: `hex${i}` }));
    applyUnionUpdate(cache, batch, 1000, 0);
    expect(cache.size).toBe(100);

    // All evicted when cutoff passes their lastSeen
    applyUnionUpdate(cache, [], 100_000, 2000); // cutoff=2000 > lastSeen=1000 for all
    expect(cache.size).toBe(0);
  });

  it('upsert preserves all normalized fields', () => {
    const entry = makeEntry({
      hex: 'dead01',
      lat: 48.85,
      lon: 2.35,
      alt: 10000,
      gs: 300,
      track: 90,
      baroRate: -500,
      squawk: '7700',
      nic: 7,
      nacP: 8,
      callsign: 'AFR001',
      registration: 'F-GKXY',
      type: 'B738',
      dbFlags: 1,
    });
    applyUnionUpdate(cache, [entry], 5000, 0);
    const stored = cache.get('dead01');
    expect(stored).toMatchObject({ ...entry, lastSeen: 5000 });
  });
});
