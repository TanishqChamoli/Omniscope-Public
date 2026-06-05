/**
 * Shared tripwire crossing-detection core (used by BOTH the LIVE and PLAYBACK
 * watchers).
 *
 * This module is pure: no React, Cesium, store, or DOM access, so the exact
 * same crossing logic runs against live ship/flight samples and against
 * interpolated playback samples, and is fully unit-testable in the Node
 * environment.
 *
 * The detector is *stateless* across calls — the caller owns the
 * previous-position `Map` and the `seeded` flag and threads them back in on the
 * next pass. The first pass after a (re)seed records NO crossings; it only
 * establishes baseline positions. Callers reset (`seeded = false`, empty
 * `prev`) on any discontinuity — a new wire, a live⇄playback flip, or a
 * play/pause toggle — so a stale baseline or a scrub jump is never counted.
 */

import {
  segmentsIntersect,
  classifyCrossingSide,
  bearingBetween,
  type LatLon,
  type CrossingSide,
} from './geometry';

/** A directed tripwire leg as an `[A, B]` endpoint pair (wire travels A→B). */
export type WireSegment = readonly [LatLon, LatLon];

/** Entity kind that can trip the wire. */
export type TripwireEntityType = 'ship' | 'flight';

/**
 * One entity position sample fed to {@link detectCrossings}.
 *
 * Both the live stores (ship MMSI / flight ICAO24 positions) and the playback
 * interpolation engine are normalised into this shape before detection, so the
 * detector is agnostic to the data source.
 */
export interface TripwireSample {
  /** Stable entity id — MMSI for ships, ICAO24 (hex) for flights. */
  id: string;
  /** Entity kind. */
  type: TripwireEntityType;
  /** Latitude in decimal degrees. */
  lat: number;
  /** Longitude in decimal degrees. */
  lon: number;
  /** Human-readable label (vessel name / callsign), falling back to the id. */
  label: string;
}

/**
 * A crossing detected by {@link detectCrossings}.
 *
 * Deliberately timeless — the caller stamps the `ts` (wall-clock for live, the
 * simulated cursor for playback) when forwarding it to the tripwire store.
 */
export interface DetectedCrossing {
  /** Source entity id. */
  entityId: string;
  /** Human-readable label captured at detection time. */
  entityLabel: string;
  /** Entity kind. */
  type: TripwireEntityType;
  /** Side-to-side direction relative to the directed wire. */
  direction: CrossingSide;
  /** Compass bearing of the entity's actual movement at the crossing (deg). */
  bearingDeg: number;
  /**
   * Latitude of the crossing (the entity's current sample position), in decimal
   * degrees. Logged so a click on the crossing can fly the camera there and show
   * a snapshot even after the entity has panned out of view / aged out.
   */
  lat: number;
  /** Longitude of the crossing (the entity's current sample position), in decimal degrees. */
  lon: number;
}

/** Outcome of one {@link detectCrossings} pass. */
export interface DetectResult {
  /** Crossings detected this pass (always empty while seeding). */
  crossings: DetectedCrossing[];
  /**
   * Rebuilt previous-position map to retain for the next pass. Contains exactly
   * the entities seen this pass (bounded growth — gone entities drop out).
   */
  next: Map<string, LatLon>;
}

/**
 * Split a tripwire polyline into its consecutive directed `[A, B]` legs.
 *
 * @param line Ordered vertices of the drawn wire. Returns `[]` for fewer than
 *             two vertices (no leg to cross).
 */
export function lineToSegments(line: readonly LatLon[]): WireSegment[] {
  const segs: WireSegment[] = [];
  for (let i = 1; i < line.length; i++) {
    segs.push([line[i - 1]!, line[i]!]);
  }
  return segs;
}

/**
 * Detect tripwire crossings for a batch of entity position samples.
 *
 * For each sample, tests its previous→current movement segment against every
 * wire leg; the first true intersection that has a clean side-direction yields
 * one {@link DetectedCrossing}. At most one crossing is recorded per entity per
 * pass (the wire-leg loop breaks on the first intersection).
 *
 * Samples with a non-finite `lat`/`lon` are skipped. The returned `next` map
 * always records every (finite) sample's current position regardless of the
 * `seeded` flag, so the following pass has a baseline to compare against.
 *
 * @param segs    Directed wire legs from {@link lineToSegments}.
 * @param prev    Previous-pass positions, keyed by entity id.
 * @param samples Current entity positions (iterated in order; the recorded log
 *                order mirrors this iteration order).
 * @param seeded  `false` on the first pass after a (re)seed — suppresses
 *                crossing detection so a stale/initial baseline is never
 *                counted. `true` thereafter.
 * @returns The crossings detected this pass plus the rebuilt previous-position
 *          map for the next pass.
 */
export function detectCrossings(
  segs: readonly WireSegment[],
  prev: ReadonlyMap<string, LatLon>,
  samples: Iterable<TripwireSample>,
  seeded: boolean,
): DetectResult {
  const next = new Map<string, LatLon>();
  const crossings: DetectedCrossing[] = [];

  for (const s of samples) {
    if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) continue;
    const cur: LatLon = { lat: s.lat, lon: s.lon };
    const p = prev.get(s.id);
    if (seeded && p) {
      for (const [a, b] of segs) {
        if (segmentsIntersect(p, cur, a, b)) {
          const side = classifyCrossingSide(a, b, p, cur);
          if (side) {
            crossings.push({
              entityId: s.id,
              entityLabel: s.label,
              type: s.type,
              direction: side,
              bearingDeg: bearingBetween(p, cur),
              lat: cur.lat,
              lon: cur.lon,
            });
          }
          break; // at most one crossing per entity per pass
        }
      }
    }
    next.set(s.id, cur);
  }

  return { crossings, next };
}
