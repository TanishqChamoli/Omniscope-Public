// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  parseHistoryResponse,
  parseTrailsResponse,
  historyResponseSchema,
  trailsResponseSchema,
  type HistoryPoint,
  type Trail,
  type TrailPoint,
} from '../types';
import { accumulateTrailBuffer, useFlightsStore } from '@/store/useFlightsStore';
import type { Aircraft } from '../types';

// ---------------------------------------------------------------------------
// Real captured fixture (no mocks): backend-downsampled `/api/flights/trails`
// response (one point per hex per 30-min bucket, oldest→newest ordering).
// Points are in ASCENDING ts order — the new backend contract.
// Each point must be in a DISTINCT 30-min bucket (BUCKET_MS = 1_800_000 ms apart).
// ---------------------------------------------------------------------------
// T0 = 1780128000000 → bucket 988960  (30-min epoch bucket: T0 / 1_800_000)
// T1 = T0 + 1800000  → bucket 988961 (30 min later)
// T2 = T0 + 3600000  → bucket 988962 (60 min later)
const fixture = {
  trails: [
    {
      hex: 'a1b2c3',
      points: [
        { ts: 1780128000000, lat: 37.4889, lon: -122.2872 }, // oldest bucket (988960)
        { ts: 1780129800000, lat: 37.4955, lon: -122.2941 }, // middle bucket  (988961)
        { ts: 1780131600000, lat: 37.5021, lon: -122.3011 }, // newest bucket  (988962)
      ],
    },
    {
      hex: 'DEAD42', // upstream may emit upper-case hex; parse must lowercase it
      points: [
        { ts: 1780128000000, lat: 51.4712, lon: -0.4502 }, // bucket 988960
        { ts: 1780129800000, lat: 51.4775, lon: -0.4614 }, // bucket 988961
      ],
    },
    {
      hex: 'c0ffee',
      points: [{ ts: 1780128000000, lat: -33.8688, lon: 151.2093 }],
    },
  ],
  total: 3,
  // New response fields from the downsampled endpoint.
  bucketMin: 30,
  windowMin: 120,
  queriedAt: 1780131600000,
};

describe('parseTrailsResponse — backend-downsampled fixture (ascending order)', () => {
  it('reshapes the response into a hex → trail map', () => {
    const map = parseTrailsResponse(fixture);
    expect(map.size).toBe(3);
    expect([...map.keys()].sort()).toEqual(['a1b2c3', 'c0ffee', 'dead42']);
  });

  it('lowercases hex keys to match Aircraft.icao24', () => {
    const map = parseTrailsResponse(fixture);
    expect(map.has('dead42')).toBe(true);
    expect(map.has('DEAD42')).toBe(false);
  });

  it('points are oldest→newest (ascending ts) — backend contract', () => {
    const map = parseTrailsResponse(fixture);
    const trail = map.get('a1b2c3')!;
    expect(trail.points).toHaveLength(3);
    const ts = trail.points.map((p) => p.ts);
    expect(ts).toEqual([1780128000000, 1780129800000, 1780131600000]);
    for (let i = 1; i < ts.length; i++) {
      expect(ts[i]).toBeGreaterThan(ts[i - 1]!);
    }
  });

  it('widens {lat, lon} to {latitude, longitude}', () => {
    const map = parseTrailsResponse(fixture);
    const first = map.get('a1b2c3')!.points[0]!;
    expect(first).toEqual({ ts: 1780128000000, latitude: 37.4889, longitude: -122.2872 });
  });

  it('keeps single-point trails (renderer skips them; parser must not)', () => {
    const map = parseTrailsResponse(fixture);
    expect(map.get('c0ffee')!.points).toHaveLength(1);
  });

  it('tolerates extra response fields (bucketMin, windowMin, queriedAt)', () => {
    expect(() => parseTrailsResponse(fixture)).not.toThrow();
  });

  it('returns an empty map for an empty trails array', () => {
    expect(parseTrailsResponse({ trails: [], total: 0, queriedAt: 0 }).size).toBe(0);
  });

  it('tolerates a missing trails field (defaults to empty)', () => {
    expect(parseTrailsResponse({}).size).toBe(0);
  });

  it('rejects a malformed payload (point missing coords)', () => {
    const bad = { trails: [{ hex: 'abc', points: [{ ts: 1, lat: 1 }] }] };
    expect(() => parseTrailsResponse(bad)).toThrow();
    expect(trailsResponseSchema.safeParse(bad).success).toBe(false);
  });

  it('each trail value has hex + dbFlags + points shape', () => {
    const map = parseTrailsResponse(fixture);
    for (const [key, trail] of map) {
      expect(trail.hex).toBe(key); // hex matches the map key (lowercased)
      expect(typeof trail.dbFlags).toBe('number');
      expect(Array.isArray(trail.points)).toBe(true);
    }
  });

  it('dbFlags defaults to 0 when absent from the fixture', () => {
    // The fixture has no dbFlags — Zod default(0) must supply it.
    const map = parseTrailsResponse(fixture);
    for (const trail of map.values()) {
      expect(trail.dbFlags).toBe(0);
    }
  });

  it('propagates explicit dbFlags values through parseTrailsResponse', () => {
    const withFlags = {
      trails: [
        { hex: 'mil1', dbFlags: 1, points: [{ ts: 1780128000000, lat: 37.4, lon: -122.2 }] },
        { hex: 'int2', dbFlags: 2, points: [{ ts: 1780128000000, lat: 38.0, lon: -121.0 }] },
        { hex: 'nor3', dbFlags: 0, points: [{ ts: 1780128000000, lat: 39.0, lon: -120.0 }] },
      ],
    };
    const map = parseTrailsResponse(withFlags);
    expect(map.get('mil1')!.dbFlags).toBe(1);
    expect(map.get('int2')!.dbFlags).toBe(2);
    expect(map.get('nor3')!.dbFlags).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Downsampling invariant: no duplicate buckets per hex.
// parseTrailsResponse preserves backend order, so if the backend is correct
// each hex's ts array has unique 30-min bucket keys.
// ---------------------------------------------------------------------------

describe('parseTrailsResponse — downsampling invariants', () => {
  const BUCKET_MS = 30 * 60_000; // 30 minutes in milliseconds

  it('no two points per hex fall in the same 30-min bucket', () => {
    const map = parseTrailsResponse(fixture);
    for (const trail of map.values()) {
      const buckets = (trail as Trail).points.map((p) => Math.floor(p.ts / BUCKET_MS));
      expect(new Set(buckets).size).toBe((trail as Trail).points.length);
    }
  });

  it('point count per hex is ≤ ceil(windowMin / bucketMin)', () => {
    const map = parseTrailsResponse(fixture);
    const maxPoints = Math.ceil(fixture.windowMin / fixture.bucketMin); // 4
    for (const trail of map.values()) {
      expect((trail as Trail).points.length).toBeLessThanOrEqual(maxPoints);
    }
  });
});

// ---------------------------------------------------------------------------
// accumulateTrailBuffer — pure helper kept for backwards-compat unit tests.
// The function is no longer called in production (useTrailsPolling replaced
// it), but the exported symbol must remain functional so existing callers
// and any future tooling can still rely on it.
// ---------------------------------------------------------------------------

/** Build a minimal Aircraft stub for accumulation tests. */
function makeAircraft(overrides: Partial<Aircraft> = {}): Aircraft {
  return {
    icao24: 'abc123',
    callsign: null,
    registration: null,
    aircraftType: null,
    category: null,
    latitude: 37.5,
    longitude: -122.3,
    altitudeM: 10000,
    velocityMS: 200,
    heading: 90,
    verticalRateMS: 0,
    squawk: null,
    onGround: false,
    isMilitary: false,
    isInteresting: false,
    lastContact: Math.floor(Date.now() / 1000),
    originCountry: null,
    ...overrides,
  };
}

const BASE_NOW = 1_780_200_000_000;

describe('accumulateTrailBuffer — accumulation', () => {
  it('appends a new point for each moving aircraft on each tick', () => {
    const aircraft = new Map([['abc123', makeAircraft({ icao24: 'abc123' })]]);
    const buf1 = accumulateTrailBuffer(new Map(), aircraft, {
      trailLengthSec: 60, trailMinSpeedKts: 1, nowMs: BASE_NOW,
    });
    expect(buf1.get('abc123')).toHaveLength(1);
    expect(buf1.get('abc123')![0]).toMatchObject({
      ts: BASE_NOW, latitude: 37.5, longitude: -122.3,
    });

    const aircraft2 = new Map([['abc123', makeAircraft({ icao24: 'abc123', latitude: 37.51 })]]);
    const buf2 = accumulateTrailBuffer(buf1, aircraft2, {
      trailLengthSec: 60, trailMinSpeedKts: 1, nowMs: BASE_NOW + 5_000,
    });
    const pts = buf2.get('abc123')!;
    expect(pts).toHaveLength(2);
    // accumulateTrailBuffer retains its own (newest-first) internal order.
    expect(pts[0]!.ts).toBeGreaterThan(pts[1]!.ts);
  });

  it('skips aircraft below the speed threshold', () => {
    const slowAc = makeAircraft({ icao24: 'slow01', velocityMS: 0.1 });
    const aircraft = new Map([['slow01', slowAc]]);
    const buf = accumulateTrailBuffer(new Map(), aircraft, {
      trailLengthSec: 60, trailMinSpeedKts: 1, nowMs: BASE_NOW,
    });
    expect(buf.has('slow01')).toBe(false);
  });

  it('includes aircraft at exactly the speed threshold', () => {
    const thresholdAc = makeAircraft({ icao24: 'thresh', velocityMS: 0.514444 });
    const aircraft = new Map([['thresh', thresholdAc]]);
    const buf = accumulateTrailBuffer(new Map(), aircraft, {
      trailLengthSec: 60, trailMinSpeedKts: 1, nowMs: BASE_NOW,
    });
    expect(buf.has('thresh')).toBe(true);
  });

  it('excludes aircraft with null velocityMS', () => {
    const nullSpeedAc = makeAircraft({ icao24: 'nullspd', velocityMS: null });
    const aircraft = new Map([['nullspd', nullSpeedAc]]);
    const buf = accumulateTrailBuffer(new Map(), aircraft, {
      trailLengthSec: 60, trailMinSpeedKts: 1, nowMs: BASE_NOW,
    });
    expect(buf.has('nullspd')).toBe(false);
  });
});

describe('accumulateTrailBuffer — pruning', () => {
  it('prunes points older than trailLengthSec', () => {
    const aircraft = new Map([['abc123', makeAircraft()]]);
    const oldPoint: TrailPoint = { ts: BASE_NOW - 70_000, latitude: 37.0, longitude: -122.0 };
    const initial = new Map([['abc123', [oldPoint]]]);

    const buf = accumulateTrailBuffer(initial, aircraft, {
      trailLengthSec: 60, trailMinSpeedKts: 1, nowMs: BASE_NOW,
    });
    const pts = buf.get('abc123')!;
    expect(pts).toHaveLength(1);
    expect(pts[0]!.ts).toBe(BASE_NOW);
  });

  it('keeps points exactly at the cutoff boundary', () => {
    const aircraft = new Map([['abc123', makeAircraft()]]);
    const boundary: TrailPoint = { ts: BASE_NOW - 60_000, latitude: 37.0, longitude: -122.0 };
    const initial = new Map([['abc123', [boundary]]]);

    const buf = accumulateTrailBuffer(initial, aircraft, {
      trailLengthSec: 60, trailMinSpeedKts: 1, nowMs: BASE_NOW,
    });
    expect(buf.get('abc123')).toHaveLength(2);
  });

  it('caps the buffer at 30 points', () => {
    const aircraft = new Map([['abc123', makeAircraft()]]);
    const existing: TrailPoint[] = Array.from({ length: 35 }, (_, i) => ({
      ts: BASE_NOW - i * 1_000,
      latitude: 37.0 + i * 0.001,
      longitude: -122.0,
    }));
    const initial = new Map([['abc123', existing]]);

    const buf = accumulateTrailBuffer(initial, aircraft, {
      trailLengthSec: 600, trailMinSpeedKts: 1, nowMs: BASE_NOW,
    });
    expect(buf.get('abc123')!.length).toBeLessThanOrEqual(30);
  });
});

describe('accumulateTrailBuffer — stale aircraft removal', () => {
  it('removes hexes that are no longer in the aircraft map', () => {
    const oldPts: TrailPoint[] = [{ ts: BASE_NOW, latitude: 37.0, longitude: -122.0 }];
    const buffer = new Map([['gone01', oldPts]]);
    const aircraft = new Map<string, Aircraft>();

    const buf = accumulateTrailBuffer(buffer, aircraft, {
      trailLengthSec: 60, trailMinSpeedKts: 1, nowMs: BASE_NOW,
    });
    expect(buf.has('gone01')).toBe(false);
  });

  it('keeps hexes that are still in the aircraft map', () => {
    const ac = makeAircraft({ icao24: 'stay01' });
    const oldPts: TrailPoint[] = [{ ts: BASE_NOW - 5_000, latitude: 37.0, longitude: -122.0 }];
    const buffer = new Map([['stay01', oldPts]]);
    const aircraft = new Map([['stay01', ac]]);

    const buf = accumulateTrailBuffer(buffer, aircraft, {
      trailLengthSec: 60, trailMinSpeedKts: 1, nowMs: BASE_NOW,
    });
    expect(buf.has('stay01')).toBe(true);
    expect(buf.get('stay01')!.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Selected-trail fetch: per-plane history parse (unchanged).
// ---------------------------------------------------------------------------
const historyFixture = {
  hex: 'AE1234',
  points: [
    { ts: 1780128000000, lat: 38.8512, lon: -77.0402, alt: 5000, gs: 250, track: 90 },
    { ts: 1780128300000, lat: 38.9001, lon: -76.95, alt: 12000, gs: 320, track: 88 },
    { ts: 1780128600000, lat: 38.955, lon: -76.84, alt: 18000, gs: 380, track: 85 },
  ],
};

describe('parseHistoryResponse — selected-trail history fixture', () => {
  it('lowercases the hex and widens {lat,lon} to {latitude,longitude}', () => {
    const { hex, points } = parseHistoryResponse(historyFixture);
    expect(hex).toBe('ae1234');
    expect(points).toHaveLength(3);
    expect(points[0]).toEqual({ ts: 1780128000000, latitude: 38.8512, longitude: -77.0402 });
  });

  it('preserves oldest→newest ordering exactly as the backend emits it', () => {
    const { points } = parseHistoryResponse(historyFixture);
    const ts = (points as HistoryPoint[]).map((p) => p.ts);
    expect(ts).toEqual([1780128000000, 1780128300000, 1780128600000]);
    for (let i = 1; i < ts.length; i++) expect(ts[i]).toBeGreaterThan(ts[i - 1]!);
  });

  it('drops backend extras (alt/gs/track) — only ts/lat/lon reach the renderer', () => {
    const { points } = parseHistoryResponse(historyFixture);
    expect(Object.keys(points[0]!).sort()).toEqual(['latitude', 'longitude', 'ts']);
  });

  it('returns an empty points array for a plane with no history', () => {
    expect(parseHistoryResponse({ hex: 'abc123', points: [] }).points).toHaveLength(0);
  });

  it('tolerates a missing points field (defaults to empty)', () => {
    expect(parseHistoryResponse({ hex: 'abc123' }).points).toHaveLength(0);
  });

  it('rejects a payload missing the hex', () => {
    expect(() => parseHistoryResponse({ points: [] })).toThrow();
    expect(historyResponseSchema.safeParse({ points: [] }).success).toBe(false);
  });

  it('rejects a history point missing a coordinate', () => {
    const bad = { hex: 'abc', points: [{ ts: 1, lat: 1 }] };
    expect(() => parseHistoryResponse(bad)).toThrow();
    expect(historyResponseSchema.safeParse(bad).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Live integration (no mocks): exercises the real `/api/flights/trails` and
// `/api/flights/history` endpoints on the running Postgres-backed proxy.
// Override the target with FLIGHTS_TEST_BASE=http://host:port/api/flights.
// ---------------------------------------------------------------------------
const envOverride = (
  globalThis as { process?: { env?: Record<string, string | undefined> } }
).process?.env?.FLIGHTS_TEST_BASE;
const LIVE_BASE = envOverride ?? 'http://localhost:18787/api/flights';

async function probe(): Promise<boolean> {
  try {
    const res = await fetch(`${LIVE_BASE}/global`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

const reachable = await probe();

describe.skipIf(!reachable)('trails endpoint — live backend integration (downsampled)', () => {
  it('returns parseable, well-formed trails; points are strictly ascending', async () => {
    const res = await fetch(`${LIVE_BASE}/trails?bucketMin=30&windowMin=120&minSpeedKts=100`);
    expect(res.ok).toBe(true);

    const json = (await res.json()) as {
      total?: number;
      queriedAt?: number;
      bucketMin?: number;
      windowMin?: number;
    };
    expect(typeof json.total).toBe('number');
    expect(typeof json.queriedAt).toBe('number');
    expect(json.bucketMin).toBe(30);
    expect(json.windowMin).toBe(120);

    const map = parseTrailsResponse(json);
    expect(map.size).toBeGreaterThan(0);

    const maxPts = Math.ceil(120 / 30) + 1; // 5: +1 for partial bucket at each window edge
    const now = Date.now();
    for (const trail of [...map.values()].slice(0, 100)) {
      expect(trail.points.length).toBeGreaterThanOrEqual(1);
      expect(trail.points.length).toBeLessThanOrEqual(maxPts);
      // Every trail must carry a numeric dbFlags from the backend.
      expect(typeof trail.dbFlags).toBe('number');
      expect(trail.dbFlags).toBeGreaterThanOrEqual(0);

      // Points must be strictly ascending (oldest→newest).
      const ts = trail.points.map((p: TrailPoint) => p.ts);
      for (let i = 1; i < ts.length; i++) {
        expect(ts[i]).toBeGreaterThan(ts[i - 1]!);
      }

      for (const p of trail.points as TrailPoint[]) {
        expect(Number.isFinite(p.latitude)).toBe(true);
        expect(Number.isFinite(p.longitude)).toBe(true);
        expect(p.latitude).toBeGreaterThanOrEqual(-90);
        expect(p.latitude).toBeLessThanOrEqual(90);
        expect(p.longitude).toBeGreaterThanOrEqual(-180);
        expect(p.longitude).toBeLessThanOrEqual(180);
        expect(now - p.ts).toBeLessThan(180 * 60_000); // within windowMin
      }
    }
  }, 30_000);

  it('no duplicate 30-min buckets per hex', async () => {
    const BUCKET_MS = 30 * 60_000;
    const res = await fetch(`${LIVE_BASE}/trails?bucketMin=30&windowMin=120&minSpeedKts=100`);
    const json = await res.json();
    for (const trail of (json as { trails: { points: { ts: number }[] }[] }).trails.slice(0, 100)) {
      const buckets = trail.points.map((p) => Math.floor(p.ts / BUCKET_MS));
      expect(new Set(buckets).size).toBe(trail.points.length);
    }
  }, 30_000);

  it('higher minSpeed yields no more trails than lower', async () => {
    const [permissive, extreme] = await Promise.all([
      fetch(`${LIVE_BASE}/trails?bucketMin=30&windowMin=60&minSpeedKts=100`).then((r) => r.json()),
      fetch(`${LIVE_BASE}/trails?bucketMin=30&windowMin=60&minSpeedKts=99999`).then((r) => r.json()),
    ]);
    expect((extreme as { total: number }).total).toBeLessThanOrEqual(
      (permissive as { total: number }).total,
    );
  }, 30_000);

  it('rejects a non-numeric bucketMin with 400', async () => {
    const res = await fetch(`${LIVE_BASE}/trails?bucketMin=invalid`);
    expect(res.status).toBe(400);
  });

  it('defaults missing params and still returns a valid shape', async () => {
    const res = await fetch(`${LIVE_BASE}/trails?minSpeedKts=99999`);
    expect(res.ok).toBe(true);
    const json = await res.json();
    expect((json as { bucketMin: number }).bucketMin).toBe(30);
    expect((json as { windowMin: number }).windowMin).toBe(120);
    const map = parseTrailsResponse(json);
    expect(map).toBeInstanceOf(Map);
  }, 30_000);
});

describe.skipIf(!reachable)('history endpoint (selected-trail source) — live backend integration', () => {
  it('returns a parseable oldest→newest track for a live aircraft', async () => {
    const globalJson = (await fetch(`${LIVE_BASE}/global`).then((r) => r.json())) as {
      ac?: Array<{ hex?: string }>;
    };
    const hex = globalJson.ac?.find((a) => typeof a.hex === 'string')?.hex;
    if (!hex) return;

    const res = await fetch(`${LIVE_BASE}/history?hex=${hex}&minutes=60`);
    expect(res.ok).toBe(true);

    const { hex: outHex, points } = parseHistoryResponse(await res.json());
    expect(outHex).toBe(hex.toLowerCase());

    const now = Date.now();
    let prev = Number.NEGATIVE_INFINITY;
    for (const p of points as HistoryPoint[]) {
      expect(Number.isFinite(p.latitude)).toBe(true);
      expect(Number.isFinite(p.longitude)).toBe(true);
      expect(now - p.ts).toBeLessThan(75 * 60_000);
      expect(p.ts).toBeGreaterThanOrEqual(prev);
      prev = p.ts;
    }
  });

  it('rejects a request with no hex (400)', async () => {
    const res = await fetch(`${LIVE_BASE}/history?minutes=60`);
    expect(res.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// Store initial-state defaults — guard against regressions in default values.
// ---------------------------------------------------------------------------

describe('useFlightsStore — default values', () => {
  it('trailBucketMin default is 30 (30-min bucket for perf)', () => {
    // In the test environment (node) the persist middleware uses a noop storage,
    // so getState() returns the raw initial values defined in the store creator.
    const { trailBucketMin } = useFlightsStore.getState();
    expect(trailBucketMin).toBe(30);
  });

  it('trailWindowMin default is 120 (2h)', () => {
    const { trailWindowMin } = useFlightsStore.getState();
    expect(trailWindowMin).toBe(120);
  });
});
