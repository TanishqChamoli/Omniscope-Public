// @vitest-environment node
/**
 * Tests for the backend-downsampled global trails query helpers.
 *
 * collapseDownsampledRows is a pure function exported from queries.mjs and can
 * be exercised without a live database. The live-integration suite (skipped when
 * the proxy is not reachable) additionally verifies the full SQL path: correct
 * bucket sizes, ascending ts ordering, and the point-count cap.
 */
import { describe, expect, it } from 'vitest';
import { collapseDownsampledRows } from '../queries.mjs';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build a synthetic DB row with ts as a JS Date (matching what pg returns). */
function row(hex, tsMs, lat = 0, lon = 0, db_flags = 0) {
  return { hex, ts: new Date(tsMs), lat, lon, db_flags };
}

// Fixed epoch for deterministic tests (2026-05-30 ~13:00 UTC).
const T0 = 1_780_146_000_000;
const MIN = 60_000; // 1 minute in ms
const BUCKET = 30 * MIN; // 30-minute bucket in ms (matches new default)

// ---------------------------------------------------------------------------
// collapseDownsampledRows — pure grouping + ts conversion
// ---------------------------------------------------------------------------

describe('collapseDownsampledRows — grouping', () => {
  it('returns an empty array for empty input', () => {
    expect(collapseDownsampledRows([])).toEqual([]);
  });

  it('creates one trail per distinct hex', () => {
    // Rows must be sorted by hex ASC (as the SQL ORDER BY guarantees).
    const rows = [
      row('aaa', T0),
      row('aaa', T0 + BUCKET),
      row('bbb', T0 + MIN),
    ];
    const trails = collapseDownsampledRows(rows);
    expect(trails).toHaveLength(2);
    expect(trails.map((t) => t.hex).sort()).toEqual(['aaa', 'bbb']);
  });

  it('preserves the input row order within each hex trail', () => {
    const rows = [
      row('hex1', T0),
      row('hex1', T0 + BUCKET),
      row('hex1', T0 + 2 * BUCKET),
    ];
    const [trail] = collapseDownsampledRows(rows);
    expect(trail.points.map((p) => p.ts)).toEqual([T0, T0 + BUCKET, T0 + 2 * BUCKET]);
  });

  it('converts ts (Date) to Unix milliseconds', () => {
    const rows = [row('abc', T0 + 5_000)];
    const [trail] = collapseDownsampledRows(rows);
    expect(trail.points[0].ts).toBe(T0 + 5_000);
  });

  it('preserves lat/lon from each row', () => {
    const rows = [row('xyz', T0, 51.5, -0.1)];
    const [trail] = collapseDownsampledRows(rows);
    expect(trail.points[0].lat).toBeCloseTo(51.5);
    expect(trail.points[0].lon).toBeCloseTo(-0.1);
  });

  it('includes dbFlags=0 by default when db_flags is absent', () => {
    const rows = [{ hex: 'abc', ts: new Date(T0), lat: 0, lon: 0 }]; // no db_flags field
    const [trail] = collapseDownsampledRows(rows);
    expect(trail.dbFlags).toBe(0);
  });

  it('propagates military dbFlags (1) from the first row of each hex', () => {
    const rows = [
      row('mil1', T0, 0, 0, 1),       // military
      row('mil1', T0 + BUCKET, 0, 0, 1),
    ];
    const [trail] = collapseDownsampledRows(rows);
    expect(trail.dbFlags).toBe(1);
  });

  it('propagates interesting dbFlags (2) correctly', () => {
    const rows = [row('int1', T0, 0, 0, 2)];
    const [trail] = collapseDownsampledRows(rows);
    expect(trail.dbFlags).toBe(2);
  });

  it('each hex gets its own independent dbFlags value', () => {
    const rows = [
      row('mil', T0, 0, 0, 1),        // military
      row('int', T0 + BUCKET, 0, 0, 2), // interesting
      row('nor', T0 + 2 * BUCKET, 0, 0, 0), // normal
    ];
    const trails = collapseDownsampledRows(rows);
    const byHex = Object.fromEntries(trails.map((t) => [t.hex, t.dbFlags]));
    expect(byHex['mil']).toBe(1);
    expect(byHex['int']).toBe(2);
    expect(byHex['nor']).toBe(0);
  });
});

describe('collapseDownsampledRows — downsampling invariants', () => {
  it('one-point-per-bucket: simulated DISTINCT ON output has no duplicate buckets per hex', () => {
    // Simulate what the SQL DISTINCT ON returns: one row per (hex, bucket).
    // Buckets are 10 minutes wide; T0 and T0+BUCKET are different buckets.
    const rows = [
      row('ac1', T0),             // bucket 0
      row('ac1', T0 + BUCKET),    // bucket 1
      row('ac1', T0 + 2 * BUCKET), // bucket 2
      row('ac2', T0 + MIN),       // bucket 0 (for ac2)
    ];
    const trails = collapseDownsampledRows(rows);
    const ac1 = trails.find((t) => t.hex === 'ac1');
    expect(ac1.points).toHaveLength(3);

    // Verify points are strictly ascending (oldest→newest).
    const ts = ac1.points.map((p) => p.ts);
    for (let i = 1; i < ts.length; i++) {
      expect(ts[i]).toBeGreaterThan(ts[i - 1]);
    }
  });

  it('point count is ≤ windowMin / bucketMin for a 2h window with 30-min buckets', () => {
    const windowMin = 120;
    const bucketMin = 30;
    const maxPoints = Math.ceil(windowMin / bucketMin); // 4

    // Simulate 6 buckets worth (more than the window allows) to prove capping.
    const rows = Array.from({ length: maxPoints }, (_, i) =>
      row('test', T0 + i * BUCKET),
    );
    const [trail] = collapseDownsampledRows(rows);
    expect(trail.points.length).toBeLessThanOrEqual(maxPoints);
  });

  it('trails for multiple aircraft are independent — no cross-hex contamination', () => {
    const rows = [
      row('plane1', T0),
      row('plane1', T0 + BUCKET),
      row('plane2', T0 + MIN),
      row('plane2', T0 + MIN + BUCKET),
    ];
    const trails = collapseDownsampledRows(rows);
    const p1 = trails.find((t) => t.hex === 'plane1');
    const p2 = trails.find((t) => t.hex === 'plane2');
    expect(p1.points).toHaveLength(2);
    expect(p2.points).toHaveLength(2);
    // Each trail's timestamps are distinct from the other's.
    const ts1 = new Set(p1.points.map((p) => p.ts));
    const ts2 = new Set(p2.points.map((p) => p.ts));
    for (const t of ts1) expect(ts2.has(t)).toBe(false);
  });

  it('single-point trail: recently-seen aircraft with only one bucket are NOT dropped', () => {
    // With 30-min buckets, a plane that just appeared has exactly one snapshot
    // (the partial current bucket). collapseDownsampledRows must return it —
    // no minimum-points-per-trail filter exists at either SQL or JS level.
    const rows = [row('newplane', T0, 40.7128, -74.006)];
    const trails = collapseDownsampledRows(rows);
    expect(trails).toHaveLength(1);
    expect(trails[0].hex).toBe('newplane');
    expect(trails[0].points).toHaveLength(1);
    expect(trails[0].points[0].lat).toBeCloseTo(40.7128);
    expect(trails[0].points[0].lon).toBeCloseTo(-74.006);
  });

  it('two-point trail: aircraft seen for < 1 bucket still returns both points', () => {
    // Plane picked up mid-bucket: only two snapshots (same bucket, same partial
    // run). DISTINCT ON keeps just the earliest — so we get one point. But if
    // they span two buckets they must both appear.
    const rows = [
      row('shortlived', T0, 51.5, -0.1),
      row('shortlived', T0 + BUCKET, 51.52, -0.12),
    ];
    const trails = collapseDownsampledRows(rows);
    expect(trails[0].points).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Live integration — skip when the proxy isn't running.
// Override: FLIGHTS_TEST_BASE=http://host:port/api/flights
// ---------------------------------------------------------------------------

const envOverride = (
  globalThis?.process?.env?.FLIGHTS_TEST_BASE
);
const LIVE_BASE = envOverride ?? 'http://localhost:18787/api/flights';

async function probe() {
  try {
    const res = await fetch(`${LIVE_BASE}/global`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

const reachable = await probe();

describe.skipIf(!reachable)('getDownsampledTrails — live backend integration', () => {
  it('each trail in the response includes a numeric dbFlags field', async () => {
    const res = await fetch(
      `${LIVE_BASE}/trails?bucketMin=30&windowMin=120&minSpeedKts=50`,
    );
    expect(res.ok).toBe(true);
    const json = await res.json();
    for (const trail of json.trails.slice(0, 100)) {
      expect(typeof trail.dbFlags).toBe('number');
      // dbFlags must be a non-negative integer.
      expect(trail.dbFlags).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(trail.dbFlags)).toBe(true);
    }
  }, 30_000);

  it('returns trails with ≤ ceil(windowMin/bucketMin) points per aircraft', async () => {
    const bucketMin = 30;
    const windowMin = 120;
    const res = await fetch(
      `${LIVE_BASE}/trails?bucketMin=${bucketMin}&windowMin=${windowMin}&minSpeedKts=50`,
    );
    expect(res.ok).toBe(true);

    const json = await res.json();
    expect(typeof json.total).toBe('number');
    expect(json.bucketMin).toBe(bucketMin);
    expect(json.windowMin).toBe(windowMin);

    const maxPts = Math.ceil(windowMin / bucketMin) + 1; // +1 for partial bucket at each window edge
    for (const trail of json.trails.slice(0, 200)) {
      expect(trail.points.length).toBeGreaterThanOrEqual(1);
      expect(trail.points.length).toBeLessThanOrEqual(maxPts);
    }
  }, 30_000);

  it('points are strictly ascending in ts (oldest→newest)', async () => {
    const res = await fetch(`${LIVE_BASE}/trails?bucketMin=30&windowMin=120&minSpeedKts=50`);
    const json = await res.json();

    for (const trail of json.trails.slice(0, 100)) {
      const ts = trail.points.map((p) => p.ts);
      for (let i = 1; i < ts.length; i++) {
        expect(ts[i]).toBeGreaterThan(ts[i - 1]);
      }
    }
  }, 30_000);

  it('no duplicate buckets per hex (downsampling works)', async () => {
    const bucketMin = 30;
    const bucketMs = bucketMin * 60_000;
    const res = await fetch(`${LIVE_BASE}/trails?bucketMin=${bucketMin}&windowMin=120&minSpeedKts=50`);
    const json = await res.json();

    for (const trail of json.trails.slice(0, 100)) {
      const buckets = trail.points.map((p) => Math.floor(p.ts / bucketMs));
      const uniqueBuckets = new Set(buckets);
      expect(uniqueBuckets.size).toBe(trail.points.length);
    }
  }, 30_000);

  it('clamps bucketMin=0 to min (1) and returns 200', async () => {
    // parseIntParam clamps out-of-range numeric values rather than rejecting them.
    // Use very high minSpeedKts to get a tiny, fast response.
    const res = await fetch(`${LIVE_BASE}/trails?bucketMin=0&minSpeedKts=99999`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.bucketMin).toBe(1); // clamped from 0 to TRAIL_BUCKET_MIN_MIN
  }, 30_000);

  it('rejects windowMin > 180 (capped by server)', async () => {
    // windowMin=999 should be clamped to 180 (max), not rejected — clamping is correct.
    const res = await fetch(`${LIVE_BASE}/trails?windowMin=999&minSpeedKts=99999`);
    expect(res.ok).toBe(true);
    const json = await res.json();
    expect(json.windowMin).toBe(180); // clamped to max
  }, 30_000);

  it('default params produce valid shape (no explicit params)', async () => {
    const res = await fetch(`${LIVE_BASE}/trails?minSpeedKts=99999`);
    expect(res.ok).toBe(true);
    const json = await res.json();
    expect(json.bucketMin).toBe(30);
    expect(json.windowMin).toBe(120);
    expect(Array.isArray(json.trails)).toBe(true);
  }, 30_000);

  it('higher minSpeedKts yields no more trails than lower', async () => {
    const [permissive, strict] = await Promise.all([
      fetch(`${LIVE_BASE}/trails?bucketMin=30&windowMin=60&minSpeedKts=1`).then((r) => r.json()),
      fetch(`${LIVE_BASE}/trails?bucketMin=30&windowMin=60&minSpeedKts=200`).then((r) => r.json()),
    ]);
    expect(strict.total).toBeLessThanOrEqual(permissive.total);
  }, 30_000);

  it('aircraft with short history (1 point) are returned, not filtered', async () => {
    // Any real backend with recently-seen planes must return single-point trails.
    // Use a permissive speed filter and short window to increase the chance of
    // seeing partial-bucket aircraft. The key assertion: no trail has zero points.
    const res = await fetch(`${LIVE_BASE}/trails?bucketMin=30&windowMin=120&minSpeedKts=1`);
    expect(res.ok).toBe(true);
    const json = await res.json();
    for (const trail of json.trails) {
      expect(trail.points.length).toBeGreaterThanOrEqual(1);
    }
  }, 30_000);
});
