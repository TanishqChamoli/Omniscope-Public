// @vitest-environment node
/**
 * Unit tests for the playback time-window query helpers.
 *
 * All tested functions are pure / side-effect-free and can be exercised without
 * a live database connection:
 *
 *   - collapseFlightWindowRows  — row grouping + point shape (flights)
 *   - collapseShipWindowRows    — row grouping + point shape (ships)
 *   - parseBboxParams           — bbox validation, antimeridian detection
 *   - buildBboxClause           — SQL fragment + param-slot construction
 *   - parseTimeParam            — epoch ms / ISO 8601 → Unix ms
 *
 * Live integration tests (skipped when proxy is not reachable) validate the
 * full SQL path: bucketed DISTINCT ON, ascending ts ordering, bbox filtering.
 */
import { describe, expect, it } from 'vitest';
import {
  collapseFlightWindowRows,
  collapseShipWindowRows,
  parseBboxParams,
  buildBboxClause,
  pointInBbox,
  parseTimeParam,
  effectiveBucketSec,
  selectWindowSource,
  ROLLUP_MIN_BUCKET_SEC,
  ROLLUP_WINDOW_THRESHOLD_MS,
  ROLLUP_RETENTION_MS,
  ROLLUP_RETENTION_SAFETY_MS,
  WINDOW_MAX_POINTS_PER_ENTITY,
} from '../queries.mjs';
import { computeBackfillSlice } from '../rollupBackfill.mjs';
import { FLIGHT_ROLLUP_BUCKET_SEC, SHIP_ROLLUP_BUCKET_SEC } from '../rollupConfig.mjs';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const T0 = 1_780_146_000_000; // fixed epoch (2026-05-30 ~13:00 UTC)
const SEC = 1_000;
const MIN = 60 * SEC;
const BUCKET_MS = 60 * SEC; // 60-second bucket

function flightRow(hex, tsMs, { lat = 0, lon = 0, alt = null, gs = null, track = null } = {}) {
  return { hex, ts: new Date(tsMs), lat, lon, alt, gs, track };
}

function shipRow(mmsi, tsMs, { lat = 0, lon = 0, sog = null, heading = null } = {}) {
  return { mmsi, ts: new Date(tsMs), lat, lon, sog, heading };
}

// ---------------------------------------------------------------------------
// parseTimeParam
// ---------------------------------------------------------------------------

describe('parseTimeParam', () => {
  it('returns null for null input', () => {
    expect(parseTimeParam(null)).toBeNull();
  });

  it('returns null for empty string', () => {
    expect(parseTimeParam('')).toBeNull();
    expect(parseTimeParam('   ')).toBeNull();
  });

  it('parses epoch-ms integer strings', () => {
    expect(parseTimeParam('1780146000000')).toBe(1_780_146_000_000);
  });

  it('parses ISO 8601 strings', () => {
    const iso = '2026-05-30T13:00:00.000Z';
    expect(parseTimeParam(iso)).toBe(new Date(iso).getTime());
  });

  it('returns null for non-numeric junk', () => {
    expect(parseTimeParam('not-a-date')).toBeNull();
    expect(parseTimeParam('abc123')).toBeNull();
  });

  it('handles partial ISO strings gracefully (new Date fallback)', () => {
    // '2026-05-30' is a valid date string in most environments.
    const ms = parseTimeParam('2026-05-30');
    expect(typeof ms).toBe('number');
    expect(ms).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// parseBboxParams
// ---------------------------------------------------------------------------

describe('parseBboxParams — absent → null', () => {
  it('returns null when all four params are absent', () => {
    expect(parseBboxParams({})).toBeNull();
    expect(parseBboxParams({ minLat: null, maxLat: null, minLon: null, maxLon: null })).toBeNull();
    expect(parseBboxParams({ minLat: '', maxLat: '', minLon: '', maxLon: '' })).toBeNull();
  });
});

describe('parseBboxParams — valid bbox', () => {
  it('parses a normal non-antimeridian bbox', () => {
    const bbox = parseBboxParams({ minLat: '24', maxLat: '28', minLon: '54', maxLon: '58' });
    expect(bbox).toEqual({ minLat: 24, maxLat: 28, minLon: 54, maxLon: 58 });
  });

  it('parses a negative-longitude bbox (Atlantic)', () => {
    const bbox = parseBboxParams({ minLat: '30', maxLat: '60', minLon: '-80', maxLon: '-10' });
    expect(bbox).toEqual({ minLat: 30, maxLat: 60, minLon: -80, maxLon: -10 });
  });

  it('accepts antimeridian bbox (minLon > maxLon)', () => {
    // e.g. North Pacific spanning ±180°
    const bbox = parseBboxParams({ minLat: '20', maxLat: '60', minLon: '150', maxLon: '-150' });
    expect(bbox).toEqual({ minLat: 20, maxLat: 60, minLon: 150, maxLon: -150 });
  });

  it('accepts boundary values: lat=[-90,90], lon=[-180,180]', () => {
    const bbox = parseBboxParams({ minLat: '-90', maxLat: '90', minLon: '-180', maxLon: '180' });
    expect(bbox).toEqual({ minLat: -90, maxLat: 90, minLon: -180, maxLon: 180 });
  });
});

describe('parseBboxParams — invalid input throws', () => {
  it('throws when only some bbox params are provided', () => {
    expect(() => parseBboxParams({ minLat: '10', maxLat: '20' })).toThrow(/all four params/);
  });

  it('throws on non-numeric values', () => {
    expect(() =>
      parseBboxParams({ minLat: 'north', maxLat: '28', minLon: '54', maxLon: '58' }),
    ).toThrow(/finite numbers/);
  });

  it('throws when minLat >= maxLat', () => {
    expect(() =>
      parseBboxParams({ minLat: '30', maxLat: '20', minLon: '0', maxLon: '10' }),
    ).toThrow(/latitude range/);
  });

  it('throws when lat is out of [-90,90]', () => {
    expect(() =>
      parseBboxParams({ minLat: '-95', maxLat: '28', minLon: '0', maxLon: '10' }),
    ).toThrow(/latitude range/);
  });

  it('throws when lon is out of [-180,180]', () => {
    expect(() =>
      parseBboxParams({ minLat: '10', maxLat: '20', minLon: '-190', maxLon: '10' }),
    ).toThrow(/longitude range/);
  });
});

// ---------------------------------------------------------------------------
// buildBboxClause
// ---------------------------------------------------------------------------

describe('buildBboxClause', () => {
  it('returns an empty clause and empty params for null bbox', () => {
    const { clause, params, nextIndex } = buildBboxClause(null, 4);
    expect(clause).toBe('');
    expect(params).toEqual([]);
    expect(nextIndex).toBe(4);
  });

  it('returns a BETWEEN clause for a normal bbox', () => {
    const { clause, params, nextIndex } = buildBboxClause(
      { minLat: 24, maxLat: 28, minLon: 54, maxLon: 58 },
      4,
    );
    expect(clause).toContain('lat BETWEEN $4 AND $5');
    expect(clause).toContain('lon BETWEEN $6 AND $7');
    expect(params).toEqual([24, 28, 54, 58]);
    expect(nextIndex).toBe(8);
  });

  it('returns an OR clause for antimeridian bbox (minLon > maxLon)', () => {
    const { clause, params, nextIndex } = buildBboxClause(
      { minLat: 20, maxLat: 60, minLon: 150, maxLon: -150 },
      4,
    );
    expect(clause).toContain('lat BETWEEN $4 AND $5');
    expect(clause).toMatch(/lon >= \$6 OR lon <= \$7/);
    expect(params).toEqual([20, 60, 150, -150]);
    expect(nextIndex).toBe(8);
  });

  it('respects arbitrary startParamIndex (e.g. after a speed param)', () => {
    // If $4 is minSpeedKts, bbox params start at $5.
    const { clause, params, nextIndex } = buildBboxClause(
      { minLat: 10, maxLat: 20, minLon: -10, maxLon: 10 },
      5,
    );
    expect(clause).toContain('lat BETWEEN $5 AND $6');
    expect(clause).toContain('lon BETWEEN $7 AND $8');
    expect(params).toEqual([10, 20, -10, 10]);
    expect(nextIndex).toBe(9);
  });
});

// ---------------------------------------------------------------------------
// effectiveBucketSec (playback guardrail: wider window → coarser bucket)
// ---------------------------------------------------------------------------

describe('effectiveBucketSec', () => {
  const HOUR_MS = 60 * 60 * 1000;

  it('never lowers a caller-supplied bucket (client presets pass through)', () => {
    // Client speed→bucket presets over their matching windows (windowMin × 2 sec).
    expect(effectiveBucketSec(10 * 60 * 1000, 20)).toBe(20);   // 10-min window, 20s
    expect(effectiveBucketSec(30 * 60 * 1000, 60)).toBe(60);   // 30-min window, 60s
    expect(effectiveBucketSec(60 * 60 * 1000, 120)).toBe(120); // 1-h window, 120s
    expect(effectiveBucketSec(3 * HOUR_MS, 360)).toBe(360);    // 3-h window, 360s
    expect(effectiveBucketSec(5 * HOUR_MS, 600)).toBe(600);    // 5-h window, 600s
  });

  it('scales bucket UP for a wide window with a too-fine bucket', () => {
    // 6h = 21600s; 21600 / 1500 = 14.4 → ceil 15. Caller asked for the 5s floor.
    expect(effectiveBucketSec(6 * HOUR_MS, 5)).toBe(15);
    // 1h = 3600s; 3600 / 1500 = 2.4 → ceil 3, but the 5s minimum wins.
    expect(effectiveBucketSec(HOUR_MS, 5)).toBe(5);
  });

  it('never returns below the 5-second minimum', () => {
    expect(effectiveBucketSec(60 * 1000, 1)).toBeGreaterThanOrEqual(5);
    expect(effectiveBucketSec(0, 0)).toBeGreaterThanOrEqual(5);
  });

  it('bounds points-per-entity to WINDOW_MAX_POINTS_PER_ENTITY for any window/bucket', () => {
    for (const hours of [1, 2, 3, 6]) {
      for (const requested of [5, 60, 600]) {
        const windowMs = hours * HOUR_MS;
        const eff = effectiveBucketSec(windowMs, requested);
        const pointsPerEntity = (windowMs / 1000) / eff;
        expect(pointsPerEntity).toBeLessThanOrEqual(WINDOW_MAX_POINTS_PER_ENTITY);
        expect(eff).toBeGreaterThanOrEqual(requested); // monotonic: never lowers
      }
    }
  });

  it('is monotonic in window width for a fixed requested bucket (wider → coarser-or-equal)', () => {
    const widths = [1, 2, 4, 6].map((h) => h * HOUR_MS);
    let prev = 0;
    for (const w of widths) {
      const eff = effectiveBucketSec(w, 5);
      expect(eff).toBeGreaterThanOrEqual(prev);
      prev = eff;
    }
  });
});

// ---------------------------------------------------------------------------
// selectWindowSource — read-routing (rollup vs raw)
// ---------------------------------------------------------------------------

describe('selectWindowSource', () => {
  const HOUR_MS = 60 * 60 * 1000;

  it('exposes the documented routing constants', () => {
    // ROLLUP_MIN_BUCKET_SEC is the SMALLEST native rollup bucket (flights' 2-min).
    expect(ROLLUP_MIN_BUCKET_SEC).toBe(120);
    expect(ROLLUP_MIN_BUCKET_SEC).toBe(Math.min(FLIGHT_ROLLUP_BUCKET_SEC, SHIP_ROLLUP_BUCKET_SEC));
    expect(ROLLUP_WINDOW_THRESHOLD_MS).toBe(2 * 60 * 60 * 1000);
  });

  it('routes fine buckets over narrow windows to raw (sub-bucket fidelity)', () => {
    expect(selectWindowSource(5, 10 * 60 * 1000, 'flights')).toBe('raw');
    expect(selectWindowSource(30, 30 * 60 * 1000, 'ships')).toBe('raw');
    expect(selectWindowSource(119, HOUR_MS, 'flights')).toBe('raw'); // just under the 120s flight gate
    expect(selectWindowSource(299, HOUR_MS, 'ships')).toBe('raw');   // just under the 300s ship gate
  });

  it('routes at/above the per-entity native bucket gate to the rollup', () => {
    // Flights roll up at 2-min (120s); ships at 5-min (300s).
    expect(selectWindowSource(120, 10 * 60 * 1000, 'flights')).toBe('rollup'); // flight boundary
    expect(selectWindowSource(300, 10 * 60 * 1000, 'ships')).toBe('rollup');   // ship boundary
    expect(selectWindowSource(3600, 60 * 1000, 'flights')).toBe('rollup');
  });

  it('applies the correct gate per entity (a 200s bucket splits flights vs ships)', () => {
    // 200s ≥ 120 (flights → rollup) but < 300 (ships → raw) for a narrow window.
    expect(selectWindowSource(200, 10 * 60 * 1000, 'flights')).toBe('rollup');
    expect(selectWindowSource(200, 10 * 60 * 1000, 'ships')).toBe('raw');
  });

  it('routes windows wider than the 2h threshold to the rollup regardless of bucket', () => {
    // Even the 5s floor must hit the rollup once the window is wide — for both entities.
    expect(selectWindowSource(5, 2 * HOUR_MS + 1, 'flights')).toBe('rollup');
    expect(selectWindowSource(5, 6 * HOUR_MS, 'ships')).toBe('rollup');
    expect(selectWindowSource(5, 24 * HOUR_MS, 'flights')).toBe('rollup');
  });

  it('keeps raw for windows at or under the 2h threshold with a fine bucket', () => {
    expect(selectWindowSource(5, 2 * HOUR_MS, 'flights')).toBe('raw'); // exactly 2h → still raw (strict >)
    expect(selectWindowSource(5, 90 * 60 * 1000, 'ships')).toBe('raw');
  });

  it('closes the effectiveBucketSec dead zone (24h window, fine bucket → 58s → rollup)', () => {
    // effectiveBucketSec caps a 24h window at ⌈86400/1500⌉ = 58s, which is < either
    // native bucket (120s/300s) and would slip past the bucket gate alone. The
    // window-width trigger catches it for both entity types.
    const windowMs = 24 * HOUR_MS;
    const eff = effectiveBucketSec(windowMs, 5); // 5 = WINDOW_MIN_BUCKET_SEC floor
    expect(eff).toBe(58); // documents the dead-zone value
    expect(eff).toBeLessThan(ROLLUP_MIN_BUCKET_SEC); // would route raw on bucket alone…
    expect(selectWindowSource(eff, windowMs, 'flights')).toBe('rollup'); // …but width saves it
    expect(selectWindowSource(eff, windowMs, 'ships')).toBe('rollup');
  });

  it('defaults entityType to flights and windowMs to 0 (gates on the 120s flight bucket)', () => {
    expect(selectWindowSource(120)).toBe('rollup');
    expect(selectWindowSource(119)).toBe('raw');
  });

  it('falls back to ROLLUP_MIN_BUCKET_SEC for an unknown entity type', () => {
    expect(selectWindowSource(120, 0, 'spaceships')).toBe('rollup'); // 120 ≥ min(120,300)
    expect(selectWindowSource(119, 0, 'spaceships')).toBe('raw');
  });

  // -------------------------------------------------------------------------
  // Retention gate (playback regression fix): a window older than the rollup
  // retention horizon MUST read raw, because the rollup is pruned to 24h while
  // raw keeps 5 days. Without this, a coarse/wide OLD window routed to the
  // (pruned-empty) rollup returned NO rows for ships AND flights — the exact
  // playback breakage, since the client's default playback day is *yesterday*.
  // -------------------------------------------------------------------------
  describe('retention gate (older-than-rollup windows force raw)', () => {
    const HOUR_MS = 60 * 60 * 1000;
    const NOW = 1_780_342_484_000; // fixed reference "now"

    it('exposes the retention constants', () => {
      expect(ROLLUP_RETENTION_MS).toBe(24 * HOUR_MS); // ROLLUP_RETENTION_HOURS = 24
      expect(ROLLUP_RETENTION_SAFETY_MS).toBe(HOUR_MS);
    });

    it('forces raw for a coarse-bucket window older than the rollup horizon', () => {
      // 6-min ship bucket (≥ 300s native) over a narrow window would normally
      // route to the rollup — but a start 30h ago predates the 24h rollup, so raw.
      const start = NOW - 30 * HOUR_MS;
      expect(selectWindowSource(360, 30 * 60 * 1000, 'ships', start, NOW)).toBe('raw');
      expect(selectWindowSource(360, 30 * 60 * 1000, 'flights', start, NOW)).toBe('raw');
    });

    it('forces raw for a WIDE window older than the rollup horizon', () => {
      // 3h window (> 2h threshold) would normally route to the rollup regardless
      // of bucket; an old start (37h ago) overrides that to raw for both entities.
      const start = NOW - 37 * HOUR_MS;
      expect(selectWindowSource(5, 3 * HOUR_MS, 'flights', start, NOW)).toBe('raw');
      expect(selectWindowSource(5, 3 * HOUR_MS, 'ships', start, NOW)).toBe('raw');
    });

    it('keeps rollup routing for a recent coarse/wide window (within retention)', () => {
      // A window starting 1h ago is well inside the rollup horizon → rollup still wins.
      const start = NOW - 1 * HOUR_MS;
      expect(selectWindowSource(360, 3 * HOUR_MS, 'ships', start, NOW)).toBe('rollup');
      expect(selectWindowSource(120, HOUR_MS, 'flights', start, NOW)).toBe('rollup');
    });

    it('switches to raw one safety-margin BEFORE the hard retention edge', () => {
      // Effective horizon = now - (24h - 1h safety) = now - 23h.
      const justInside = NOW - (23 * HOUR_MS - 1);    // newer than horizon → rollup eligible
      const justOutside = NOW - (23 * HOUR_MS + 1);   // older than horizon → forced raw
      expect(selectWindowSource(360, 3 * HOUR_MS, 'ships', justInside, NOW)).toBe('rollup');
      expect(selectWindowSource(360, 3 * HOUR_MS, 'ships', justOutside, NOW)).toBe('raw');
    });

    it('does NOT apply the gate when windowStartMs is null (bucket/width-only callers)', () => {
      // Existing 3-arg callers and tests must be unaffected by the new gate.
      expect(selectWindowSource(360, 3 * HOUR_MS, 'ships')).toBe('rollup');
      expect(selectWindowSource(120, HOUR_MS, 'flights')).toBe('rollup');
      expect(selectWindowSource(5, 10 * 60 * 1000, 'flights')).toBe('raw');
    });
  });
});

// ---------------------------------------------------------------------------
// computeBackfillSlice — bounded backward-walk slice math (pure, no DB)
// ---------------------------------------------------------------------------

describe('computeBackfillSlice (rollup backfill walk)', () => {
  const CHUNK_MIN = 10;
  const CHUNK_MS = CHUNK_MIN * 60_000;
  const HORIZON = 1_780_000_000_000; // arbitrary fixed epoch ms floor

  it('returns a full chunk when the cursor is well above the horizon', () => {
    const cursor = HORIZON + 60 * 60_000; // 60 min above horizon
    const slice = computeBackfillSlice(cursor, CHUNK_MIN, HORIZON);
    expect(slice).not.toBeNull();
    expect(slice.hiMs).toBe(cursor);
    expect(slice.loMs).toBe(cursor - CHUNK_MS);
    expect(slice.reachesHorizon).toBe(false);
    expect(slice.hiMs - slice.loMs).toBe(CHUNK_MS); // exact chunk width
  });

  it('clamps the lower bound to the horizon and flags reachesHorizon on the last chunk', () => {
    const cursor = HORIZON + 4 * 60_000; // only 4 min above horizon (< one 10-min chunk)
    const slice = computeBackfillSlice(cursor, CHUNK_MIN, HORIZON);
    expect(slice).not.toBeNull();
    expect(slice.hiMs).toBe(cursor);
    expect(slice.loMs).toBe(HORIZON); // clamped, not cursor - CHUNK_MS (which is below horizon)
    expect(slice.reachesHorizon).toBe(true);
  });

  it('flags reachesHorizon when a full chunk lands exactly on the horizon', () => {
    const cursor = HORIZON + CHUNK_MS;
    const slice = computeBackfillSlice(cursor, CHUNK_MIN, HORIZON);
    expect(slice.loMs).toBe(HORIZON);
    expect(slice.reachesHorizon).toBe(true);
  });

  it('returns null once the cursor reaches or passes the horizon (walk complete)', () => {
    expect(computeBackfillSlice(HORIZON, CHUNK_MIN, HORIZON)).toBeNull();
    expect(computeBackfillSlice(HORIZON - 1, CHUNK_MIN, HORIZON)).toBeNull();
  });

  it('walks strictly backward and terminates (monotonic, bounded)', () => {
    let cursor = HORIZON + 35 * 60_000; // 3.5 chunks above horizon
    const seen = [];
    for (let i = 0; i < 100; i++) {
      const slice = computeBackfillSlice(cursor, CHUNK_MIN, HORIZON);
      if (slice === null) break;
      expect(slice.loMs).toBeLessThan(slice.hiMs); // each slice is non-empty
      expect(slice.loMs).toBeGreaterThanOrEqual(HORIZON); // never below the floor
      seen.push(slice);
      cursor = slice.loMs; // advance: next slice's upper bound is this slice's lower bound
    }
    // 35 min / 10-min chunks = 4 slices (10,10,10,5) ending clamped at the horizon.
    expect(seen.length).toBe(4);
    expect(seen[seen.length - 1].reachesHorizon).toBe(true);
    expect(seen[seen.length - 1].loMs).toBe(HORIZON);
  });
});

// ---------------------------------------------------------------------------
// pointInBbox (in-memory cull, mirrors buildBboxClause SQL semantics)
// ---------------------------------------------------------------------------

describe('pointInBbox', () => {
  it('includes points inside a normal bbox (inclusive edges)', () => {
    const bbox = { minLat: 24, maxLat: 28, minLon: 54, maxLon: 58 };
    expect(pointInBbox(26, 56, bbox)).toBe(true);
    expect(pointInBbox(24, 54, bbox)).toBe(true); // SW corner
    expect(pointInBbox(28, 58, bbox)).toBe(true); // NE corner
  });

  it('excludes points outside a normal bbox', () => {
    const bbox = { minLat: 24, maxLat: 28, minLon: 54, maxLon: 58 };
    expect(pointInBbox(30, 56, bbox)).toBe(false); // north of box
    expect(pointInBbox(26, 60, bbox)).toBe(false); // east of box
    expect(pointInBbox(20, 56, bbox)).toBe(false); // south of box
    expect(pointInBbox(26, 50, bbox)).toBe(false); // west of box
  });

  it('handles antimeridian-crossing bbox (minLon > maxLon)', () => {
    // North Pacific spanning ±180°: band is [150,180] ∪ [-180,-150].
    const bbox = { minLat: 20, maxLat: 60, minLon: 150, maxLon: -150 };
    expect(pointInBbox(40, 170, bbox)).toBe(true);   // east side of seam
    expect(pointInBbox(40, -170, bbox)).toBe(true);  // west side of seam
    expect(pointInBbox(40, 180, bbox)).toBe(true);   // exactly on seam
    expect(pointInBbox(40, 0, bbox)).toBe(false);    // far away (prime meridian)
    expect(pointInBbox(40, 149, bbox)).toBe(false);  // just west of band
    expect(pointInBbox(40, -149, bbox)).toBe(false); // just east of band
  });

  it('respects latitude bounds on antimeridian boxes too', () => {
    const bbox = { minLat: 20, maxLat: 60, minLon: 150, maxLon: -150 };
    expect(pointInBbox(10, 170, bbox)).toBe(false); // longitude in band but lat too low
    expect(pointInBbox(70, 170, bbox)).toBe(false); // longitude in band but lat too high
  });
});

// ---------------------------------------------------------------------------
// collapseFlightWindowRows
// ---------------------------------------------------------------------------

describe('collapseFlightWindowRows — grouping', () => {
  it('returns empty array for empty input', () => {
    expect(collapseFlightWindowRows([])).toEqual([]);
  });

  it('creates one track per distinct hex', () => {
    const rows = [
      flightRow('aaa', T0),
      flightRow('aaa', T0 + BUCKET_MS),
      flightRow('bbb', T0 + MIN),
    ];
    const tracks = collapseFlightWindowRows(rows);
    expect(tracks).toHaveLength(2);
    expect(tracks.map((t) => t.hex).sort()).toEqual(['aaa', 'bbb']);
  });

  it('preserves input order within a track', () => {
    const rows = [
      flightRow('hex1', T0),
      flightRow('hex1', T0 + BUCKET_MS),
      flightRow('hex1', T0 + 2 * BUCKET_MS),
    ];
    const [track] = collapseFlightWindowRows(rows);
    const ts = track.points.map((p) => p.ts);
    expect(ts).toEqual([T0, T0 + BUCKET_MS, T0 + 2 * BUCKET_MS]);
  });

  it('converts ts (Date) to Unix milliseconds', () => {
    const rows = [flightRow('abc', T0 + 5_000)];
    const [track] = collapseFlightWindowRows(rows);
    expect(track.points[0].ts).toBe(T0 + 5_000);
  });

  it('maps alt, gs, track fields onto each point', () => {
    const rows = [flightRow('xyz', T0, { lat: 51.5, lon: -0.1, alt: 35000, gs: 450, track: 90 })];
    const [{ points }] = collapseFlightWindowRows(rows);
    expect(points[0]).toMatchObject({ lat: 51.5, lon: -0.1, alt: 35000, gs: 450, track: 90 });
  });

  it('converts undefined/missing alt/gs/track to null', () => {
    const rows = [{ hex: 'nf', ts: new Date(T0), lat: 0, lon: 0 }]; // no alt/gs/track
    const [{ points }] = collapseFlightWindowRows(rows);
    expect(points[0].alt).toBeNull();
    expect(points[0].gs).toBeNull();
    expect(points[0].track).toBeNull();
  });

  it('single-point tracks are kept (partially-visible aircraft)', () => {
    const rows = [flightRow('solo', T0, { lat: 40.7, lon: -74.0 })];
    const tracks = collapseFlightWindowRows(rows);
    expect(tracks).toHaveLength(1);
    expect(tracks[0].points).toHaveLength(1);
  });

  it('independent tracks share no points across hexes', () => {
    // Use widely-separated timestamps to guarantee no overlap between p1 and p2.
    // (BUCKET_MS == MIN here, so T0+BUCKET_MS == T0+MIN would collide if not separated.)
    const rows = [
      flightRow('p1', T0),
      flightRow('p1', T0 + BUCKET_MS),
      flightRow('p2', T0 + 5 * MIN),            // clearly after p1's last point
      flightRow('p2', T0 + 5 * MIN + BUCKET_MS),
    ];
    const tracks = collapseFlightWindowRows(rows);
    const p1 = tracks.find((t) => t.hex === 'p1');
    const p2 = tracks.find((t) => t.hex === 'p2');
    expect(p1.points).toHaveLength(2);
    expect(p2.points).toHaveLength(2);
    const tsSet1 = new Set(p1.points.map((p) => p.ts));
    const tsSet2 = new Set(p2.points.map((p) => p.ts));
    for (const t of tsSet1) expect(tsSet2.has(t)).toBe(false);
  });
});

describe('collapseFlightWindowRows — bucket invariants (simulated DISTINCT ON output)', () => {
  it('one-point-per-bucket: no duplicate bucket assignments per hex', () => {
    const bucketSec = 60;
    const bucketMs = bucketSec * 1000;
    // Simulate the DB returning one row per (hex, bucket).
    const rows = [
      flightRow('ac1', T0),                // bucket floor(T0_sec / 60)
      flightRow('ac1', T0 + bucketMs),     // bucket + 1
      flightRow('ac1', T0 + 2 * bucketMs), // bucket + 2
    ];
    const [track] = collapseFlightWindowRows(rows);
    const buckets = track.points.map((p) => Math.floor(p.ts / bucketMs));
    expect(new Set(buckets).size).toBe(track.points.length); // all distinct
  });

  it('points are strictly ascending in ts', () => {
    const rows = [
      flightRow('order', T0),
      flightRow('order', T0 + BUCKET_MS),
      flightRow('order', T0 + 2 * BUCKET_MS),
    ];
    const [track] = collapseFlightWindowRows(rows);
    const ts = track.points.map((p) => p.ts);
    for (let i = 1; i < ts.length; i++) {
      expect(ts[i]).toBeGreaterThan(ts[i - 1]);
    }
  });
});

// ---------------------------------------------------------------------------
// collapseShipWindowRows
// ---------------------------------------------------------------------------

describe('collapseShipWindowRows — grouping', () => {
  it('returns empty array for empty input', () => {
    expect(collapseShipWindowRows([])).toEqual([]);
  });

  it('creates one track per distinct mmsi', () => {
    const rows = [
      shipRow('123456789', T0),
      shipRow('123456789', T0 + BUCKET_MS),
      shipRow('987654321', T0 + MIN),
    ];
    const tracks = collapseShipWindowRows(rows);
    expect(tracks).toHaveLength(2);
    expect(tracks.map((t) => t.mmsi).sort()).toEqual(['123456789', '987654321']);
  });

  it('maps sog and heading onto each point', () => {
    const rows = [shipRow('111222333', T0, { lat: 25.5, lon: 56.3, sog: 12.4, heading: 270 })];
    const [{ points }] = collapseShipWindowRows(rows);
    expect(points[0]).toMatchObject({ lat: 25.5, lon: 56.3, sog: 12.4, heading: 270 });
  });

  it('converts missing sog/heading to null', () => {
    const rows = [{ mmsi: 'xyz', ts: new Date(T0), lat: 0, lon: 0 }];
    const [{ points }] = collapseShipWindowRows(rows);
    expect(points[0].sog).toBeNull();
    expect(points[0].heading).toBeNull();
  });

  it('converts ts (Date) to Unix milliseconds', () => {
    const rows = [shipRow('mmsi1', T0 + 3_000)];
    const [track] = collapseShipWindowRows(rows);
    expect(track.points[0].ts).toBe(T0 + 3_000);
  });

  it('preserves chronological order within a track', () => {
    const rows = [
      shipRow('s1', T0),
      shipRow('s1', T0 + BUCKET_MS),
      shipRow('s1', T0 + 2 * BUCKET_MS),
    ];
    const [track] = collapseShipWindowRows(rows);
    const ts = track.points.map((p) => p.ts);
    expect(ts).toEqual([T0, T0 + BUCKET_MS, T0 + 2 * BUCKET_MS]);
  });
});

// ---------------------------------------------------------------------------
// Live integration — skip when the proxy is not running.
// Override: FLIGHTS_TEST_BASE / SHIPS_TEST_BASE env vars.
// ---------------------------------------------------------------------------

const LIVE_FLIGHTS_BASE = process.env.FLIGHTS_TEST_BASE ?? 'http://localhost:18787/api/flights';
const LIVE_SHIPS_BASE = process.env.SHIPS_TEST_BASE ?? 'http://localhost:18787/api/ships';

async function probeFlights() {
  try {
    const res = await fetch(`${LIVE_FLIGHTS_BASE}/global`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

const reachable = await probeFlights();

// Use a 2-hour window ending now so there is likely real data.
const endMs = Date.now();
const startMs = endMs - 2 * 60 * 60 * 1000;

describe.skipIf(!reachable)('getFlightWindow — live backend integration', () => {
  it('returns valid response shape for a global 2h window', async () => {
    const res = await fetch(
      `${LIVE_FLIGHTS_BASE}/window?start=${startMs}&end=${endMs}&bucketSec=300`,
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(typeof json.total).toBe('number');
    expect(json.bucketSec).toBe(300);
    expect(json.bbox).toBeNull();
    expect(Array.isArray(json.tracks)).toBe(true);
    expect(json.start).toMatch(/^\d{4}-/); // ISO string
    expect(json.end).toMatch(/^\d{4}-/);
  }, 30_000);

  it('bbox filter returns ≤ tracks than global query', async () => {
    const [global, regional] = await Promise.all([
      fetch(`${LIVE_FLIGHTS_BASE}/window?start=${startMs}&end=${endMs}&bucketSec=300`).then((r) =>
        r.json(),
      ),
      fetch(
        `${LIVE_FLIGHTS_BASE}/window?start=${startMs}&end=${endMs}&bucketSec=300` +
          `&minLat=24&maxLat=28&minLon=54&maxLon=58`,
      ).then((r) => r.json()),
    ]);
    expect(regional.total).toBeLessThanOrEqual(global.total);
    expect(regional.bbox).toEqual({ minLat: 24, maxLat: 28, minLon: 54, maxLon: 58 });
  }, 30_000);

  it('points are strictly ascending in ts within each track', async () => {
    const res = await fetch(
      `${LIVE_FLIGHTS_BASE}/window?start=${startMs}&end=${endMs}&bucketSec=300`,
    );
    const json = await res.json();
    for (const track of json.tracks.slice(0, 50)) {
      const ts = track.points.map((p) => p.ts);
      for (let i = 1; i < ts.length; i++) {
        expect(ts[i]).toBeGreaterThan(ts[i - 1]);
      }
    }
  }, 30_000);

  it('each point has ts within [start, end]', async () => {
    const res = await fetch(
      `${LIVE_FLIGHTS_BASE}/window?start=${startMs}&end=${endMs}&bucketSec=300`,
    );
    const json = await res.json();
    for (const track of json.tracks.slice(0, 50)) {
      for (const pt of track.points) {
        expect(pt.ts).toBeGreaterThanOrEqual(startMs);
        expect(pt.ts).toBeLessThan(endMs);
      }
    }
  }, 30_000);

  it('rejects missing start param with 400', async () => {
    const res = await fetch(`${LIVE_FLIGHTS_BASE}/window?end=${endMs}`);
    expect(res.status).toBe(400);
  }, 10_000);

  it('rejects end before start with 400', async () => {
    const res = await fetch(`${LIVE_FLIGHTS_BASE}/window?start=${endMs}&end=${startMs}`);
    expect(res.status).toBe(400);
  }, 10_000);

  it('accepts a window > 6h now the cap is 24h (rollup-backed)', async () => {
    const sevenHourEnd = startMs + 7 * 60 * 60 * 1000;
    const res = await fetch(`${LIVE_FLIGHTS_BASE}/window?start=${startMs}&end=${sevenHourEnd}`);
    expect(res.status).toBe(200);
  }, 30_000);

  it('rejects window > 24h with 400', async () => {
    const tooLargeEnd = startMs + 25 * 60 * 60 * 1000;
    const res = await fetch(`${LIVE_FLIGHTS_BASE}/window?start=${startMs}&end=${tooLargeEnd}`);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/24-hour/);
  }, 10_000);

  it('rejects bucketSec < 5 with 400', async () => {
    const res = await fetch(
      `${LIVE_FLIGHTS_BASE}/window?start=${startMs}&end=${endMs}&bucketSec=2`,
    );
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/bucketSec/);
  }, 10_000);

  it('rejects partial bbox params with 400', async () => {
    const res = await fetch(
      `${LIVE_FLIGHTS_BASE}/window?start=${startMs}&end=${endMs}&minLat=10&maxLat=20`,
    );
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/all four params/);
  }, 10_000);

  it('no track has zero points', async () => {
    const res = await fetch(
      `${LIVE_FLIGHTS_BASE}/window?start=${startMs}&end=${endMs}&bucketSec=300`,
    );
    const json = await res.json();
    for (const track of json.tracks) {
      expect(track.points.length).toBeGreaterThanOrEqual(1);
    }
  }, 30_000);
});

describe.skipIf(!reachable)('getShipWindow — live backend integration', () => {
  it('returns valid response shape for a global 2h window', async () => {
    const res = await fetch(
      `${LIVE_SHIPS_BASE}/window?start=${startMs}&end=${endMs}&bucketSec=300`,
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(typeof json.total).toBe('number');
    expect(json.bucketSec).toBe(300);
    expect(json.bbox).toBeNull();
    expect(Array.isArray(json.tracks)).toBe(true);
  }, 30_000);

  it('points are strictly ascending in ts within each track', async () => {
    const res = await fetch(
      `${LIVE_SHIPS_BASE}/window?start=${startMs}&end=${endMs}&bucketSec=300`,
    );
    const json = await res.json();
    for (const track of json.tracks.slice(0, 50)) {
      const ts = track.points.map((p) => p.ts);
      for (let i = 1; i < ts.length; i++) {
        expect(ts[i]).toBeGreaterThan(ts[i - 1]);
      }
    }
  }, 30_000);

  it('bbox filter (Strait of Hormuz) returns ≤ tracks than global', async () => {
    const [global, regional] = await Promise.all([
      fetch(`${LIVE_SHIPS_BASE}/window?start=${startMs}&end=${endMs}&bucketSec=300`).then((r) =>
        r.json(),
      ),
      fetch(
        `${LIVE_SHIPS_BASE}/window?start=${startMs}&end=${endMs}&bucketSec=300` +
          `&minLat=24&maxLat=28&minLon=54&maxLon=58`,
      ).then((r) => r.json()),
    ]);
    expect(regional.total).toBeLessThanOrEqual(global.total);
  }, 30_000);

  it('accepts a window > 6h now the cap is 24h (rollup-backed)', async () => {
    const sevenHourEnd = startMs + 7 * 60 * 60 * 1000;
    const res = await fetch(`${LIVE_SHIPS_BASE}/window?start=${startMs}&end=${sevenHourEnd}`);
    expect(res.status).toBe(200);
  }, 30_000);

  it('rejects window > 24h with 400', async () => {
    const tooLargeEnd = startMs + 25 * 60 * 60 * 1000;
    const res = await fetch(`${LIVE_SHIPS_BASE}/window?start=${startMs}&end=${tooLargeEnd}`);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/24-hour/);
  }, 10_000);
});
