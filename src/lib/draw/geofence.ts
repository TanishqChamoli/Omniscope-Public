/**
 * Pure membership reconciliation for the GEOFENCE zone-watch tool.
 *
 * Nothing here imports Cesium, React, or the stores — it is the testable core of
 * the live geofence detector ({@link import('@/components/draw/GeofenceWatcher')}).
 * Given a zone's previous member set and the entities found inside the polygon on
 * the current poll, {@link reconcileMembers} computes the next member set plus the
 * ENTRY / EXIT transitions, preserving each continuing member's `since` timestamp
 * so dwell time accumulates across polls (and across reloads, since members are
 * persisted).
 *
 * Membership is decided upstream with {@link import('./geometry').pointInPolygon};
 * this module only diffs the resulting sets.
 */

import { ringCentroid } from './geometry';

/** Entity kind tracked inside a geofence. */
export type GeofenceEntityKind = 'ship' | 'flight';

/** An entity found inside a zone on the current poll (pre-reconciliation). */
export interface InsideEntity {
  /** Source entity id — MMSI for ships, ICAO24 for flights. */
  entityId: string;
  /** Human-readable label (vessel name / callsign, falling back to the id). */
  entityLabel: string;
  /** Entity kind. */
  type: GeofenceEntityKind;
  /**
   * Latitude of the entity at this poll, in decimal degrees. Logged on the
   * member + entry/exit event so a click can fly the camera there and show a
   * snapshot even after the entity has panned out of view / aged out.
   */
  lat: number;
  /** Longitude of the entity at this poll, in decimal degrees. */
  lon: number;
}

/** A current zone occupant: an {@link InsideEntity} plus when it entered. */
export interface GeofenceMember extends InsideEntity {
  /** Continuous-presence start time (ms since epoch) — the basis for dwell. */
  since: number;
}

/** Outcome of reconciling a zone's previous members against the current poll. */
export interface ReconcileResult {
  /** The next member map (entityId → member), with `since` preserved for stayers. */
  members: Record<string, GeofenceMember>;
  /** Entities that were not inside last poll but are now (fresh ENTRY events). */
  entered: InsideEntity[];
  /** Members that were inside last poll but are no longer (EXIT events). */
  exited: GeofenceMember[];
}

/**
 * Diff a zone's previous occupants against the entities currently inside it.
 *
 * Continuing members keep their original `since` (so dwell keeps accumulating)
 * but refresh their label/type from the latest sample. Newly-inside entities get
 * `since = ts` and are reported in `entered`; previously-inside entities absent
 * from `inside` are reported in `exited`.
 *
 * Pure and side-effect free — the same `prev` is never mutated.
 *
 * @param prev   Previous member map for the zone (entityId → member).
 * @param inside Entities found inside the polygon this poll.
 * @param ts     Wall-clock time of this poll (ms since epoch).
 */
export function reconcileMembers(
  prev: Readonly<Record<string, GeofenceMember>>,
  inside: readonly InsideEntity[],
  ts: number,
): ReconcileResult {
  const members: Record<string, GeofenceMember> = {};
  const entered: InsideEntity[] = [];
  const insideIds = new Set<string>();

  for (const e of inside) {
    if (insideIds.has(e.entityId)) continue; // de-dupe defensive
    insideIds.add(e.entityId);
    const existing = prev[e.entityId];
    if (existing) {
      members[e.entityId] = {
        entityId: e.entityId,
        entityLabel: e.entityLabel,
        type: e.type,
        lat: e.lat,
        lon: e.lon,
        since: existing.since,
      };
    } else {
      members[e.entityId] = {
        entityId: e.entityId,
        entityLabel: e.entityLabel,
        type: e.type,
        lat: e.lat,
        lon: e.lon,
        since: ts,
      };
      entered.push(e);
    }
  }

  const exited: GeofenceMember[] = [];
  for (const id of Object.keys(prev)) {
    if (!insideIds.has(id)) exited.push(prev[id]!);
  }

  return { members, entered, exited };
}

/** Split a member map into a ship / flight head-count. */
export function countByType(
  members: Readonly<Record<string, GeofenceMember>>,
): { ship: number; flight: number; total: number } {
  let ship = 0;
  let flight = 0;
  for (const id of Object.keys(members)) {
    if (members[id]!.type === 'ship') ship++;
    else flight++;
  }
  return { ship, flight, total: ship + flight };
}

/** A member annotated with its current dwell duration. */
export interface DwellMember extends GeofenceMember {
  /** Continuous time inside the zone so far (ms). */
  dwellMs: number;
}

/**
 * The longest-dwelling members of a zone, newest-`since` last.
 *
 * @param members Current member map.
 * @param now     Reference time (ms since epoch) for the dwell calculation.
 * @param limit   Maximum number of entries to return (default 5).
 * @returns Members sorted by dwell descending (longest first), capped at `limit`.
 */
export function longestDwell(
  members: Readonly<Record<string, GeofenceMember>>,
  now: number,
  limit = 5,
): DwellMember[] {
  return Object.keys(members)
    .map((id) => {
      const m = members[id]!;
      return { ...m, dwellMs: Math.max(0, now - m.since) };
    })
    .sort((a, b) => b.dwellMs - a.dwellMs)
    .slice(0, limit);
}

export { ringCentroid };
