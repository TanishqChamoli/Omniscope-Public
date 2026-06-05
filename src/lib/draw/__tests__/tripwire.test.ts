// @vitest-environment node
/**
 * Unit tests for the shared tripwire crossing-detection core
 * (src/lib/draw/tripwire.ts).
 *
 * Pure functions, no React / Cesium / store — runs in the Node environment.
 * This core is shared by BOTH the live (`TripwireWatcher`) and playback
 * (`PlaybackTripwireWatcher`) detectors, so these cases pin the crossing
 * semantics, the seed-then-count behaviour, and the transition guard that
 * prevents a stale baseline from being miscounted across a mode flip.
 */
import { describe, it, expect } from 'vitest';
import { lineToSegments, detectCrossings, type TripwireSample } from '../tripwire';
import type { LatLon } from '../geometry';

const ll = (lat: number, lon: number): LatLon => ({ lat, lon });

// A vertical wire along lon = 0 from lat −1 (A) to lat +1 (B): direction points
// north, so its LEFT half-plane is west (lon < 0) and its RIGHT half is east.
// ⇒ a west→east crosser is 'LR'; an east→west crosser is 'RL'.
const VERTICAL_WIRE: LatLon[] = [ll(-1, 0), ll(1, 0)];
const VERTICAL_SEGS = lineToSegments(VERTICAL_WIRE);

const ship = (id: string, lat: number, lon: number, label = id): TripwireSample => ({
  id,
  type: 'ship',
  lat,
  lon,
  label,
});
const flight = (id: string, lat: number, lon: number, label = id): TripwireSample => ({
  id,
  type: 'flight',
  lat,
  lon,
  label,
});

// ─── lineToSegments ────────────────────────────────────────────────────────

describe('lineToSegments', () => {
  it('returns no segments for fewer than two vertices', () => {
    expect(lineToSegments([])).toEqual([]);
    expect(lineToSegments([ll(0, 0)])).toEqual([]);
  });

  it('returns one segment for two vertices', () => {
    const segs = lineToSegments([ll(-1, 0), ll(1, 0)]);
    expect(segs).toHaveLength(1);
    expect(segs[0]).toEqual([ll(-1, 0), ll(1, 0)]);
  });

  it('returns N−1 consecutive segments for N vertices', () => {
    const segs = lineToSegments([ll(0, 0), ll(0, 1), ll(0, 2)]);
    expect(segs).toHaveLength(2);
    expect(segs[0]).toEqual([ll(0, 0), ll(0, 1)]);
    expect(segs[1]).toEqual([ll(0, 1), ll(0, 2)]);
  });
});

// ─── detectCrossings: seeding ────────────────────────────────────────────────

describe('detectCrossings — seeding', () => {
  it('records NO crossings on the first (unseeded) pass, only baselines', () => {
    const { crossings, next } = detectCrossings(
      VERTICAL_SEGS,
      new Map(),
      [ship('s1', 0, -0.5), flight('f1', 0, -0.5)],
      false,
    );
    expect(crossings).toEqual([]);
    expect(next.get('s1')).toEqual(ll(0, -0.5));
    expect(next.get('f1')).toEqual(ll(0, -0.5));
  });

  it('does not count an entity with no previous position even when seeded', () => {
    const { crossings, next } = detectCrossings(
      VERTICAL_SEGS,
      new Map(), // no prior baseline for s1
      [ship('s1', 0, 0.5)],
      true,
    );
    expect(crossings).toEqual([]);
    expect(next.get('s1')).toEqual(ll(0, 0.5));
  });
});

// ─── detectCrossings: crossing detection + direction ──────────────────────────

describe('detectCrossings — crossing detection', () => {
  it('counts a west→east ship crossing as LR with an eastbound bearing', () => {
    const prev = new Map<string, LatLon>([['s1', ll(0, -0.5)]]);
    const { crossings, next } = detectCrossings(VERTICAL_SEGS, prev, [ship('s1', 0, 0.5, 'Boaty')], true);

    expect(crossings).toHaveLength(1);
    const c = crossings[0]!;
    expect(c.entityId).toBe('s1');
    expect(c.entityLabel).toBe('Boaty');
    expect(c.type).toBe('ship');
    expect(c.direction).toBe('LR');
    expect(c.bearingDeg).toBeCloseTo(90, 5); // due east
    // The crossing carries the entity's current sample position so a panel-row
    // click can fly the camera there / show a snapshot.
    expect(c.lat).toBe(0);
    expect(c.lon).toBe(0.5);
    expect(next.get('s1')).toEqual(ll(0, 0.5));
  });

  it('counts an east→west flight crossing as RL with a westbound bearing', () => {
    const prev = new Map<string, LatLon>([['f1', ll(0, 0.5)]]);
    const { crossings } = detectCrossings(VERTICAL_SEGS, prev, [flight('f1', 0, -0.5, 'SWR123')], true);

    expect(crossings).toHaveLength(1);
    const c = crossings[0]!;
    expect(c.type).toBe('flight');
    expect(c.direction).toBe('RL');
    expect(c.bearingDeg).toBeCloseTo(270, 5); // due west
  });

  it('counts ships AND flights in the same pass', () => {
    const prev = new Map<string, LatLon>([
      ['s1', ll(0, -0.5)],
      ['f1', ll(0, -0.5)],
    ]);
    const { crossings } = detectCrossings(
      VERTICAL_SEGS,
      prev,
      [ship('s1', 0, 0.5), flight('f1', 0, 0.5)],
      true,
    );
    expect(crossings).toHaveLength(2);
    expect(crossings.map((c) => c.type).sort()).toEqual(['flight', 'ship']);
    expect(crossings.every((c) => c.direction === 'LR')).toBe(true);
  });

  it('does not count an entity that stays on the same side', () => {
    const prev = new Map<string, LatLon>([['s1', ll(0, -0.8)]]);
    const { crossings, next } = detectCrossings(VERTICAL_SEGS, prev, [ship('s1', 0, -0.3)], true);
    expect(crossings).toEqual([]);
    expect(next.get('s1')).toEqual(ll(0, -0.3)); // baseline still advances
  });

  it('skips samples with non-finite coordinates', () => {
    const prev = new Map<string, LatLon>([['s1', ll(0, -0.5)]]);
    const { crossings, next } = detectCrossings(
      VERTICAL_SEGS,
      prev,
      [ship('s1', Number.NaN, 0.5)],
      true,
    );
    expect(crossings).toEqual([]);
    expect(next.has('s1')).toBe(false); // not recorded — invalid sample dropped
  });

  it('records at most one crossing per entity per pass (breaks on first leg)', () => {
    // A "⊓" wire: two vertical legs at lon −1 and lon +1 joined across the top.
    // A single east-moving track at lat 0 crosses BOTH vertical legs, but only
    // the first intersection is counted.
    const wire = [ll(-1, -1), ll(1, -1), ll(1, 1), ll(-1, 1)];
    const segs = lineToSegments(wire);
    const prev = new Map<string, LatLon>([['s1', ll(0, -2)]]);
    const { crossings } = detectCrossings(segs, prev, [ship('s1', 0, 2)], true);
    expect(crossings).toHaveLength(1);
  });
});

// ─── detectCrossings: mode-transition / discontinuity guard ───────────────────

describe('detectCrossings — transition guard', () => {
  it('the first pass after a reset (empty prev + unseeded) never counts, even across sides', () => {
    // Simulate a live⇄playback flip: the caller drops its prev map and clears
    // `seeded`. Even though the entity is now on the opposite side from where it
    // last was in the OTHER mode, the seed pass records nothing.
    const { crossings, next } = detectCrossings(
      VERTICAL_SEGS,
      new Map(), // prev wiped on the flip
      [ship('s1', 0, 0.5)], // would have been a crossing vs a stale (0,-0.5)
      false, // unseeded after the flip
    );
    expect(crossings).toEqual([]);

    // The NEXT pass (now seeded) only counts genuinely new movement: staying put
    // does not count…
    const stay = detectCrossings(VERTICAL_SEGS, next, [ship('s1', 0, 0.5)], true);
    expect(stay.crossings).toEqual([]);

    // …but a real subsequent crossing back across the wire does.
    const back = detectCrossings(VERTICAL_SEGS, stay.next, [ship('s1', 0, -0.5)], true);
    expect(back.crossings).toHaveLength(1);
    expect(back.crossings[0]!.direction).toBe('RL');
  });
});
