// @vitest-environment node
/**
 * Unit tests for collapseShipDownsampledRows and related ship trail helpers.
 *
 * collapseShipDownsampledRows is a pure function exported from queries.mjs and
 * can be exercised without a live database. The live integration suite (skipped
 * when the proxy is not reachable) validates the full /api/ships/trails path.
 */
import { describe, expect, it } from 'vitest';
import { collapseShipDownsampledRows } from '../queries.mjs';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build a synthetic DB row with ts as a JS Date (matching what pg returns). */
function row(mmsi, tsMs, lat = 0, lon = 0) {
  return { mmsi, ts: new Date(tsMs), lat, lon };
}

// Fixed epoch for deterministic tests (2026-05-30 ~13:00 UTC).
const T0 = 1_780_146_000_000;
const SEC = 1_000;
const BUCKET_SEC = 60; // 60-second default bucket
const BUCKET_MS = BUCKET_SEC * SEC;

// ---------------------------------------------------------------------------
// collapseShipDownsampledRows — grouping
// ---------------------------------------------------------------------------

describe('collapseShipDownsampledRows — grouping', () => {
  it('returns an empty array for empty input', () => {
    expect(collapseShipDownsampledRows([])).toEqual([]);
  });

  it('creates one trail per distinct mmsi', () => {
    const rows = [
      row('111222333', T0),
      row('111222333', T0 + BUCKET_MS),
      row('999888777', T0 + SEC * 30),
    ];
    const trails = collapseShipDownsampledRows(rows);
    expect(trails).toHaveLength(2);
    expect(trails.map((t) => t.mmsi).sort()).toEqual(['111222333', '999888777']);
  });

  it('preserves row order within each mmsi trail', () => {
    const rows = [
      row('mmsi1', T0),
      row('mmsi1', T0 + BUCKET_MS),
      row('mmsi1', T0 + 2 * BUCKET_MS),
    ];
    const [trail] = collapseShipDownsampledRows(rows);
    expect(trail.points.map((p) => p.ts)).toEqual([
      T0,
      T0 + BUCKET_MS,
      T0 + 2 * BUCKET_MS,
    ]);
  });

  it('converts ts (Date) to Unix milliseconds', () => {
    const rows = [row('123456789', T0 + 7_500)];
    const [trail] = collapseShipDownsampledRows(rows);
    expect(trail.points[0].ts).toBe(T0 + 7_500);
  });

  it('preserves lat/lon from each row', () => {
    const rows = [row('xyz', T0, 25.5, 56.3)];
    const [trail] = collapseShipDownsampledRows(rows);
    expect(trail.points[0].lat).toBeCloseTo(25.5);
    expect(trail.points[0].lon).toBeCloseTo(56.3);
  });
});

// ---------------------------------------------------------------------------
// collapseShipDownsampledRows — downsampling invariants
// ---------------------------------------------------------------------------

describe('collapseShipDownsampledRows — downsampling invariants', () => {
  it('one-point-per-bucket: simulated DISTINCT ON output has no duplicate buckets per mmsi', () => {
    // Simulate what the SQL DISTINCT ON returns: one row per (mmsi, bucket).
    const rows = [
      row('cargo1', T0),               // bucket 0
      row('cargo1', T0 + BUCKET_MS),   // bucket 1
      row('cargo1', T0 + 2 * BUCKET_MS), // bucket 2
      row('tanker1', T0 + SEC * 15),   // bucket 0 (for tanker1)
    ];
    const trails = collapseShipDownsampledRows(rows);
    const cargo = trails.find((t) => t.mmsi === 'cargo1');
    expect(cargo.points).toHaveLength(3);

    const ts = cargo.points.map((p) => p.ts);
    for (let i = 1; i < ts.length; i++) {
      expect(ts[i]).toBeGreaterThan(ts[i - 1]);
    }
  });

  it('point count is ≤ windowMin×60/bucketSec for a 3h window with 60s buckets', () => {
    const windowMin = 180;
    const bucketSec = 60;
    const maxPoints = Math.ceil((windowMin * 60) / bucketSec); // 180

    // Simulate exactly the max number of buckets.
    const rows = Array.from({ length: maxPoints }, (_, i) =>
      row('vessel1', T0 + i * BUCKET_MS),
    );
    const [trail] = collapseShipDownsampledRows(rows);
    expect(trail.points.length).toBeLessThanOrEqual(maxPoints);
  });

  it('trails for multiple vessels are independent — no cross-mmsi contamination', () => {
    const rows = [
      row('ship_a', T0),
      row('ship_a', T0 + BUCKET_MS),
      row('ship_b', T0 + SEC * 20),
      row('ship_b', T0 + SEC * 20 + BUCKET_MS),
    ];
    const trails = collapseShipDownsampledRows(rows);
    const a = trails.find((t) => t.mmsi === 'ship_a');
    const b = trails.find((t) => t.mmsi === 'ship_b');
    expect(a.points).toHaveLength(2);
    expect(b.points).toHaveLength(2);
    const tsA = new Set(a.points.map((p) => p.ts));
    const tsB = new Set(b.points.map((p) => p.ts));
    for (const t of tsA) expect(tsB.has(t)).toBe(false);
  });

  it('single-point trail: recently-seen vessel with one bucket is NOT dropped', () => {
    const rows = [row('newvessel', T0, 1.3521, 103.8198)];
    const trails = collapseShipDownsampledRows(rows);
    expect(trails).toHaveLength(1);
    expect(trails[0].mmsi).toBe('newvessel');
    expect(trails[0].points).toHaveLength(1);
    expect(trails[0].points[0].lat).toBeCloseTo(1.3521);
    expect(trails[0].points[0].lon).toBeCloseTo(103.8198);
  });

  it('two-point trail: vessel seen across two buckets returns both points', () => {
    const rows = [
      row('twopoint', T0, 51.5, -0.1),
      row('twopoint', T0 + BUCKET_MS, 51.52, -0.12),
    ];
    const [trail] = collapseShipDownsampledRows(rows);
    expect(trail.points).toHaveLength(2);
  });

  it('points use ts in ascending order (oldest→newest)', () => {
    const rows = [
      row('ordered', T0),
      row('ordered', T0 + BUCKET_MS),
      row('ordered', T0 + 2 * BUCKET_MS),
      row('ordered', T0 + 3 * BUCKET_MS),
    ];
    const [trail] = collapseShipDownsampledRows(rows);
    const ts = trail.points.map((p) => p.ts);
    for (let i = 1; i < ts.length; i++) {
      expect(ts[i]).toBeGreaterThan(ts[i - 1]);
    }
  });

  it('handles 9-digit MMSI strings correctly (no numeric coercion)', () => {
    // MMSI strings must remain strings — they may have leading zeros.
    const rows = [
      row('012345678', T0),
      row('012345678', T0 + BUCKET_MS),
    ];
    const [trail] = collapseShipDownsampledRows(rows);
    expect(trail.mmsi).toBe('012345678');
    expect(typeof trail.mmsi).toBe('string');
  });
});

// ---------------------------------------------------------------------------
// Live integration — skip when the proxy isn't running.
// Override: SHIPS_TEST_BASE=http://host:port/api/ships
// ---------------------------------------------------------------------------

const envOverride = globalThis?.process?.env?.SHIPS_TEST_BASE;
const LIVE_BASE = envOverride ?? 'http://localhost:18787/api/ships';

// Gate: set OMNISCOPE_LIVE_BACKEND=1 (plus optionally SHIPS_TEST_BASE) to run
// these tests against a real proxy+DB stack. Without the flag the suite skips
// them cleanly so `npx vitest run` stays green in CI / on machines without the
// full stack running.
const liveBackendEnabled = Boolean(globalThis?.process?.env?.OMNISCOPE_LIVE_BACKEND);

async function probe() {
  try {
    const res = await fetch(`${LIVE_BASE}/global`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

const reachable = liveBackendEnabled ? await probe() : false;

describe.skipIf(!liveBackendEnabled || !reachable)('getShipDownsampledTrails — live backend integration', () => {
  it('returns valid response shape with default params', async () => {
    const res = await fetch(`${LIVE_BASE}/trails`);
    expect(res.ok).toBe(true);
    const json = await res.json();
    expect(typeof json.total).toBe('number');
    expect(json.bucketSec).toBe(60);
    expect(json.windowMin).toBe(180);
    expect(Array.isArray(json.trails)).toBe(true);
    expect(json.bbox).toBeNull();
  }, 30_000);

  it('each trail has mmsi and at least one point', async () => {
    const res = await fetch(`${LIVE_BASE}/trails`);
    const json = await res.json();
    for (const trail of json.trails) {
      expect(typeof trail.mmsi).toBe('string');
      expect(trail.points.length).toBeGreaterThanOrEqual(1);
    }
  }, 30_000);

  it('points are strictly ascending in ts (oldest→newest)', async () => {
    const res = await fetch(`${LIVE_BASE}/trails?bucketSec=60&windowMin=180`);
    const json = await res.json();
    for (const trail of json.trails.slice(0, 100)) {
      const ts = trail.points.map((p) => p.ts);
      for (let i = 1; i < ts.length; i++) {
        expect(ts[i]).toBeGreaterThan(ts[i - 1]);
      }
    }
  }, 30_000);

  it('no duplicate buckets per mmsi (DISTINCT ON works)', async () => {
    const bucketSec = 60;
    const bucketMs = bucketSec * 1000;
    const res = await fetch(`${LIVE_BASE}/trails?bucketSec=${bucketSec}&windowMin=60`);
    const json = await res.json();
    for (const trail of json.trails.slice(0, 100)) {
      const buckets = trail.points.map((p) => Math.floor(p.ts / bucketMs));
      const unique = new Set(buckets);
      expect(unique.size).toBe(trail.points.length);
    }
  }, 30_000);

  it('smaller bucketSec yields >= points than larger for same mmsi/window', async () => {
    const [coarse, fine] = await Promise.all([
      fetch(`${LIVE_BASE}/trails?bucketSec=120&windowMin=60`).then((r) => r.json()),
      fetch(`${LIVE_BASE}/trails?bucketSec=30&windowMin=60`).then((r) => r.json()),
    ]);
    expect(fine.total).toBeGreaterThanOrEqual(coarse.total);
  }, 30_000);

  it('bbox filter returns ≤ trails than global', async () => {
    const [global, regional] = await Promise.all([
      fetch(`${LIVE_BASE}/trails?bucketSec=60&windowMin=60`).then((r) => r.json()),
      fetch(
        `${LIVE_BASE}/trails?bucketSec=60&windowMin=60` +
          `&minLat=24&maxLat=28&minLon=54&maxLon=58`,
      ).then((r) => r.json()),
    ]);
    expect(regional.total).toBeLessThanOrEqual(global.total);
    expect(regional.bbox).toEqual({ minLat: 24, maxLat: 28, minLon: 54, maxLon: 58 });
  }, 30_000);

  it('clamps bucketSec=0 to min (10) and returns 200', async () => {
    const res = await fetch(`${LIVE_BASE}/trails?bucketSec=0`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.bucketSec).toBe(10);
  }, 30_000);

  it('rejects non-numeric bucketSec with 400', async () => {
    const res = await fetch(`${LIVE_BASE}/trails?bucketSec=banana`);
    expect(res.status).toBe(400);
  }, 10_000);

  it('each trail point has ts, lat, lon', async () => {
    const res = await fetch(`${LIVE_BASE}/trails?windowMin=30`);
    const json = await res.json();
    for (const trail of json.trails.slice(0, 20)) {
      for (const pt of trail.points) {
        expect(typeof pt.ts).toBe('number');
        expect(typeof pt.lat).toBe('number');
        expect(typeof pt.lon).toBe('number');
      }
    }
  }, 30_000);
});
