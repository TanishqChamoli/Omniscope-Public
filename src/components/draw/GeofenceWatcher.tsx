/**
 * GeofenceWatcher — headless live occupancy detector for the GEOFENCE tool.
 *
 * Renders nothing. It subscribes to the live ship + flight stores (read-only)
 * and, on every poll, tests each entity's position against every active geofence
 * polygon via {@link pointInPolygon}. The resulting inside-set per zone is diffed
 * against the previous poll ({@link reconcileMembers}) to derive ENTRY / EXIT
 * transitions and to keep each occupant's continuous-dwell `since` timestamp;
 * the outcome is written to {@link useGeofenceStore} in a single batched update.
 *
 * Choke-point monitors need no special handling here — a choke-point is just a
 * geofence with a fixed polygon, so it flows through the exact same loop.
 *
 * The first pass after mount, after a zone is added/removed, or after a
 * live⇄playback transition is a *seed*: it establishes the baseline membership
 * (preserving persisted dwell) without logging events, bumping tallies, or
 * firing alerts — so a reload never replays historical crossings. To avoid
 * wiping persisted members before the entity stores have populated, the seed is
 * deferred until at least one entity is present.
 *
 * Counting is LIVE-mode only. In playback the live stores are frozen, so this
 * effect idles and the mode dependency forces a re-seed when live resumes.
 */

import { useEffect, useRef } from 'react';
import { pointInPolygon } from '@/lib/draw/geometry';
import { reconcileMembers, type InsideEntity } from '@/lib/draw/geofence';
import { useShipsStore } from '@/store/useShipsStore';
import { useFlightsStore } from '@/store/useFlightsStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { useGeofenceStore, type ZonePollUpdate } from '@/store/useGeofenceStore';

export function GeofenceWatcher() {
  const ships = useShipsStore((s) => s.ships);
  const aircraft = useFlightsStore((s) => s.aircraft);
  const mode = usePlaybackStore((s) => s.mode);
  // Re-seed whenever the set of zones (or any polygon) changes — cheap signature
  // string so this watcher does NOT re-run on every per-poll member update.
  const zoneSig = useGeofenceStore((s) =>
    s.zones.map((z) => `${z.id}:${z.ring.length}`).join('|'),
  );

  const seededRef = useRef(false);

  // A geometry change or a live/playback transition restarts tracking.
  useEffect(() => {
    seededRef.current = false;
  }, [zoneSig, mode]);

  useEffect(() => {
    if (mode !== 'live') return;

    const zones = useGeofenceStore.getState().zones;
    if (zones.length === 0) return;

    // Defer the very first seed until entities exist, so a reload doesn't reset
    // persisted members (and their dwell) against an empty initial snapshot.
    const seeding = !seededRef.current;
    if (seeding && ships.size === 0 && aircraft.size === 0) return;

    const ts = Date.now();

    const updates: ZonePollUpdate[] = zones.map((zone) => {
      const inside: InsideEntity[] = [];

      ships.forEach((s) => {
        if (Number.isFinite(s.lat) && Number.isFinite(s.lon) && pointInPolygon(s.lat, s.lon, zone.ring)) {
          inside.push({
            entityId: s.mmsi,
            entityLabel: s.name?.trim() || s.mmsi,
            type: 'ship',
            lat: s.lat,
            lon: s.lon,
          });
        }
      });
      aircraft.forEach((a) => {
        if (
          Number.isFinite(a.latitude) &&
          Number.isFinite(a.longitude) &&
          pointInPolygon(a.latitude, a.longitude, zone.ring)
        ) {
          inside.push({
            entityId: a.icao24,
            entityLabel: a.callsign?.trim() || a.icao24,
            type: 'flight',
            lat: a.latitude,
            lon: a.longitude,
          });
        }
      });

      const { members, entered, exited } = reconcileMembers(zone.members, inside, ts);
      return { zoneId: zone.id, members, entered, exited };
    });

    useGeofenceStore.getState().applyPoll(updates, ts, seeding);
    seededRef.current = true;
  }, [ships, aircraft, mode, zoneSig]);

  return null;
}
