// @vitest-environment node
/**
 * Unit tests for the GEOFENCE membership reconciliation (src/lib/draw/geofence.ts)
 * and the bundled choke-point presets (src/lib/draw/chokepoints.ts).
 *
 * Pure functions, no Cesium / DOM — runs in the Node environment. Covers the
 * entry/exit transition diff, dwell-since preservation, per-type counting, the
 * longest-dwell ranking, the per-member position (lat/lon) propagation used by
 * the clickable panel rows, and a sanity check that each preset polygon actually
 * contains a representative interior point.
 */
import { describe, it, expect } from 'vitest';
import {
  reconcileMembers,
  countByType,
  longestDwell,
  type GeofenceMember,
  type InsideEntity,
} from '../geofence';
import { pointInPolygon } from '../geometry';
import { CHOKEPOINT_PRESETS, getChokepointPreset } from '../chokepoints';

const ship = (id: string, label = id, lat = 10, lon = 20): InsideEntity => ({
  entityId: id,
  entityLabel: label,
  type: 'ship',
  lat,
  lon,
});
const flight = (id: string, label = id, lat = 30, lon = 40): InsideEntity => ({
  entityId: id,
  entityLabel: label,
  type: 'flight',
  lat,
  lon,
});
const member = (
  id: string,
  type: 'ship' | 'flight',
  since: number,
  label = id,
  lat = 0,
  lon = 0,
): GeofenceMember => ({ entityId: id, entityLabel: label, type, lat, lon, since });

// ─── reconcileMembers — entry / exit transitions ─────────────────────────────

describe('reconcileMembers', () => {
  it('reports every entity as ENTERED when starting from an empty zone', () => {
    const { members, entered, exited } = reconcileMembers({}, [ship('111'), flight('a1')], 1000);
    expect(entered.map((e) => e.entityId).sort()).toEqual(['111', 'a1']);
    expect(exited).toEqual([]);
    expect(members['111']!.since).toBe(1000);
    expect(members['a1']!.since).toBe(1000);
  });

  it('preserves the original since for a member that stays inside (dwell accrues)', () => {
    const prev: Record<string, GeofenceMember> = {
      '111': member('111', 'ship', 1000, 'BOATY'),
    };
    const { members, entered, exited } = reconcileMembers(prev, [ship('111', 'BOATY MCBOATFACE')], 5000);
    expect(entered).toEqual([]);
    expect(exited).toEqual([]);
    // since is kept from the previous poll …
    expect(members['111']!.since).toBe(1000);
    // … but the label is refreshed from the latest sample.
    expect(members['111']!.entityLabel).toBe('BOATY MCBOATFACE');
  });

  it('refreshes a continuing member position from the latest sample (for fly-to/snapshot)', () => {
    const prev: Record<string, GeofenceMember> = {
      '111': member('111', 'ship', 1000, 'BOATY', 10, 20),
    };
    // Vessel has moved since the previous poll — the new lat/lon must win.
    const { members } = reconcileMembers(prev, [ship('111', 'BOATY', 11.5, 21.5)], 5000);
    expect(members['111']!.lat).toBe(11.5);
    expect(members['111']!.lon).toBe(21.5);
    // since is still preserved across the position refresh.
    expect(members['111']!.since).toBe(1000);
  });

  it('carries the entry position onto a freshly-entered member', () => {
    const { members, entered } = reconcileMembers({}, [flight('a1', 'SWR123', 33.3, 44.4)], 1000);
    expect(members['a1']!.lat).toBe(33.3);
    expect(members['a1']!.lon).toBe(44.4);
    expect(entered[0]!.lat).toBe(33.3);
    expect(entered[0]!.lon).toBe(44.4);
  });

  it('reports an entity that left as EXITED and drops it from members', () => {
    const prev: Record<string, GeofenceMember> = {
      '111': member('111', 'ship', 1000),
      a1: member('a1', 'flight', 2000),
    };
    const { members, entered, exited } = reconcileMembers(prev, [ship('111')], 6000);
    expect(entered).toEqual([]);
    expect(exited.map((e) => e.entityId)).toEqual(['a1']);
    expect(Object.keys(members)).toEqual(['111']);
  });

  it('handles simultaneous entry + exit in one poll', () => {
    const prev: Record<string, GeofenceMember> = {
      old: member('old', 'ship', 1000),
    };
    const { entered, exited } = reconcileMembers(prev, [ship('new')], 7000);
    expect(entered.map((e) => e.entityId)).toEqual(['new']);
    expect(exited.map((e) => e.entityId)).toEqual(['old']);
  });

  it('does not mutate the previous member map', () => {
    const prev: Record<string, GeofenceMember> = {
      '111': member('111', 'ship', 1000),
    };
    reconcileMembers(prev, [], 9000);
    expect(prev['111']).toBeDefined(); // prev untouched
  });

  it('de-dupes a repeated entity id within the same poll', () => {
    const { members, entered } = reconcileMembers({}, [ship('111'), ship('111')], 1000);
    expect(Object.keys(members)).toEqual(['111']);
    expect(entered).toHaveLength(1);
  });
});

// ─── countByType ─────────────────────────────────────────────────────────────

describe('countByType', () => {
  it('splits members into ship / flight head-counts', () => {
    const members: Record<string, GeofenceMember> = {
      s1: member('s1', 'ship', 0),
      s2: member('s2', 'ship', 0),
      f1: member('f1', 'flight', 0),
    };
    expect(countByType(members)).toEqual({ ship: 2, flight: 1, total: 3 });
  });

  it('is all-zero for an empty zone', () => {
    expect(countByType({})).toEqual({ ship: 0, flight: 0, total: 0 });
  });
});

// ─── longestDwell ────────────────────────────────────────────────────────────

describe('longestDwell', () => {
  const members: Record<string, GeofenceMember> = {
    a: member('a', 'ship', 1000), // oldest → longest dwell
    b: member('b', 'ship', 4000),
    c: member('c', 'flight', 9000), // newest → shortest
  };

  it('ranks members by dwell descending (longest first)', () => {
    const ranked = longestDwell(members, 10_000);
    expect(ranked.map((m) => m.entityId)).toEqual(['a', 'b', 'c']);
    expect(ranked[0]!.dwellMs).toBe(9000);
    expect(ranked[2]!.dwellMs).toBe(1000);
  });

  it('respects the limit', () => {
    expect(longestDwell(members, 10_000, 2)).toHaveLength(2);
  });

  it('never returns a negative dwell when now precedes since (clock skew)', () => {
    const ranked = longestDwell(members, 0);
    for (const m of ranked) expect(m.dwellMs).toBeGreaterThanOrEqual(0);
  });

  it('carries each member position through to the dwell ranking (for fly-to)', () => {
    const withPos: Record<string, GeofenceMember> = {
      a: member('a', 'ship', 1000, 'a', 12.5, -7.25),
    };
    const ranked = longestDwell(withPos, 10_000);
    expect(ranked[0]!.lat).toBe(12.5);
    expect(ranked[0]!.lon).toBe(-7.25);
  });
});

// ─── Choke-point presets ─────────────────────────────────────────────────────

describe('CHOKEPOINT_PRESETS', () => {
  it('bundles five named presets with valid rings and unique ids', () => {
    expect(CHOKEPOINT_PRESETS).toHaveLength(5);
    const ids = new Set<string>();
    for (const p of CHOKEPOINT_PRESETS) {
      expect(p.name.length).toBeGreaterThan(0);
      expect(p.ring.length).toBeGreaterThanOrEqual(3);
      expect(ids.has(p.id)).toBe(false);
      ids.add(p.id);
    }
  });

  // A representative interior point per strait — must read as inside its polygon.
  const interiorPoints: Record<string, { lat: number; lon: number }> = {
    hormuz: { lat: 26.4, lon: 56.4 },
    malacca: { lat: 3.0, lon: 101.0 },
    suez: { lat: 30.6, lon: 32.43 },
    bosphorus: { lat: 41.1, lon: 29.05 },
    panama: { lat: 9.15, lon: -79.7 },
  };

  it('each preset polygon contains its representative interior point', () => {
    for (const p of CHOKEPOINT_PRESETS) {
      const pt = interiorPoints[p.id];
      expect(pt, `missing interior point for ${p.id}`).toBeDefined();
      expect(pointInPolygon(pt!.lat, pt!.lon, p.ring), `${p.name} should contain its center`).toBe(true);
    }
  });

  it('rejects a point on the far side of the planet for every preset', () => {
    for (const p of CHOKEPOINT_PRESETS) {
      expect(pointInPolygon(-60, -120, p.ring)).toBe(false);
    }
  });

  it('getChokepointPreset resolves by id and returns undefined for unknown ids', () => {
    expect(getChokepointPreset('hormuz')?.name).toBe('Strait of Hormuz');
    expect(getChokepointPreset('atlantis')).toBeUndefined();
  });
});
