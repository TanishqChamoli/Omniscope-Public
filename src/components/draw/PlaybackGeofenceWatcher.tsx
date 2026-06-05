/**
 * PlaybackGeofenceWatcher — headless PLAYBACK occupancy detector for the
 * GEOFENCE tool.
 *
 * Renders nothing. The sibling {@link import('./GeofenceWatcher').GeofenceWatcher}
 * counts zone occupancy in LIVE mode; this watcher does the same job while the
 * user reviews history in PLAYBACK mode, so geofences report occupancy +
 * entry/exit transitions in BOTH modes — exactly the parity the
 * {@link import('./PlaybackTripwireWatcher').PlaybackTripwireWatcher} gives the
 * tripwire tool.
 *
 * Without this watcher the live detector idles in playback (`mode !== 'live'`
 * early-return) and nothing else fills the gap, so a drawn zone shows zero
 * occupancy and an empty log while the timeline plays — the bug this fixes.
 *
 * As the playback clock advances it samples each entity's interpolated position
 * at the current cursor and tests it against every active polygon via the shared
 * {@link pointInPolygon} core — the exact containment logic the live watcher
 * uses — then diffs the inside-set against the zone's previous members with
 * {@link reconcileMembers} to derive ENTRY / EXIT transitions, writing the
 * outcome to the same {@link useGeofenceStore} in one batched update.
 *
 * ### Position source
 *
 * Positions come from the SAME interpolation the
 * {@link import('../playback/PlaybackLayer').PlaybackLayer} renders:
 * {@link buildFlightPositionsAt} / {@link buildShipPositionsAt} over the merged
 * playback tracks. Those tracks are published to the playback store by
 * `usePlaybackData` (mounted once inside `PlaybackLayer`); this watcher READS
 * them via `getState()` rather than calling `usePlaybackData()` itself — a
 * second call would spin up a duplicate fetch loop.
 *
 * ### Throttling
 *
 * Detection runs on a fixed real-time interval ({@link PLAYBACK_DETECT_INTERVAL_MS}),
 * NOT per animation frame. The interval reads the live clock + tracks
 * imperatively, so the component never re-renders during playback — matching the
 * playback tripwire cadence.
 *
 * ### Seed / scrub guard
 *
 * The first sweep after mount, a geometry change, or a mode/play toggle is a
 * *seed*: it establishes baseline membership without logging events, bumping
 * tallies, or firing alerts — so entering playback never replays historical
 * crossings. The seed is deferred until at least one interpolated position
 * exists, so flipping to playback before the tracks load doesn't wipe persisted
 * members against an empty snapshot.
 *
 * ### Timestamps
 *
 * Entry/exit EVENTS are stamped with the SIMULATED cursor (`currentTime`) — the
 * transition's moment in the reviewed timeline, mirroring how the playback
 * tripwire stamps crossings. Member `since` (the dwell basis) uses wall-clock
 * `Date.now()` so the panel's wall-clock dwell counter stays sane in playback.
 */

import { useEffect, useRef } from 'react';
import { pointInPolygon } from '@/lib/draw/geometry';
import { reconcileMembers, type InsideEntity } from '@/lib/draw/geofence';
import { buildFlightPositionsAt, buildShipPositionsAt } from '@/lib/playback/interpolate';
import type { FlightTrack, ShipTrack } from '@/lib/playback/types';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { useGeofenceStore, type ZonePollUpdate } from '@/store/useGeofenceStore';

/**
 * Real-time cadence (ms) of the throttled playback detection sweep — ~4 Hz.
 * Cheap (a handful of pure interpolations + point-in-polygon tests per tick) and
 * far coarser than the 60 fps render loop, matching the playback tripwire sweep.
 */
const PLAYBACK_DETECT_INTERVAL_MS = 250;

/**
 * Build the per-entity position samples for a playback instant from the merged
 * playback tracks.
 *
 * Mirrors the LIVE watcher's entity shaping (ships first, then flights; label
 * falls back to the entity id) but sources positions from the interpolation
 * engine instead of the live stores. Each sample is a *candidate* — the caller's
 * per-zone {@link pointInPolygon} filter then selects which samples actually lie
 * inside each polygon. Exported for unit testing without mounting the component.
 *
 * @param flightTracks Merged flight tracks (from the playback store).
 * @param shipTracks   Merged ship tracks (from the playback store).
 * @param t            Playback cursor (epoch ms) to interpolate at.
 * @returns One candidate {@link InsideEntity} per interpolatable entity at `t`.
 */
export function buildPlaybackGeofenceSamples(
  flightTracks: FlightTrack[],
  shipTracks: ShipTrack[],
  t: number,
): InsideEntity[] {
  const samples: InsideEntity[] = [];
  for (const pos of buildShipPositionsAt(shipTracks, t)) {
    samples.push({
      entityId: pos.id,
      entityLabel: pos.name?.trim() || pos.id,
      type: 'ship',
      lat: pos.lat,
      lon: pos.lon,
    });
  }
  for (const pos of buildFlightPositionsAt(flightTracks, t)) {
    samples.push({
      entityId: pos.id,
      entityLabel: pos.callsign?.trim() || pos.id,
      type: 'flight',
      lat: pos.lat,
      lon: pos.lon,
    });
  }
  return samples;
}

export function PlaybackGeofenceWatcher() {
  const mode = usePlaybackStore((s) => s.mode);
  const playing = usePlaybackStore((s) => s.playing);
  // Re-seed whenever the set of zones (or any polygon) changes — cheap signature
  // string so this watcher does NOT re-run on every per-poll member update.
  const zoneSig = useGeofenceStore((s) =>
    s.zones.map((z) => `${z.id}:${z.ring.length}`).join('|'),
  );

  // False until the first sweep after a (re)seed has recorded baselines.
  const seededRef = useRef(false);

  // A geometry change, a live⇄playback flip, or a play/pause toggle restarts
  // tracking so a stale baseline or a scrub jump is never counted.
  useEffect(() => {
    seededRef.current = false;
  }, [zoneSig, mode, playing]);

  useEffect(() => {
    if (mode !== 'playback' || !playing) return;

    const sweep = () => {
      const zones = useGeofenceStore.getState().zones;
      if (zones.length === 0) return;

      const pb = usePlaybackStore.getState();
      const t = pb.currentTime;
      const samples = buildPlaybackGeofenceSamples(pb.playbackFlightTracks, pb.playbackShipTracks, t);

      const seeding = !seededRef.current;
      // Defer the first seed until interpolated positions exist, so entering
      // playback before the tracks load doesn't wipe persisted members.
      if (seeding && samples.length === 0) return;

      // Wall-clock `since` keeps the panel's wall-clock dwell counter sane in
      // playback; events are stamped with the SIMULATED cursor below.
      const now = Date.now();
      const updates: ZonePollUpdate[] = zones.map((zone) => {
        const inside = samples.filter((s) => pointInPolygon(s.lat, s.lon, zone.ring));
        const { members, entered, exited } = reconcileMembers(zone.members, inside, now);
        return { zoneId: zone.id, members, entered, exited };
      });

      useGeofenceStore.getState().applyPoll(updates, t, seeding);
      seededRef.current = true;
    };

    const id = setInterval(sweep, PLAYBACK_DETECT_INTERVAL_MS);
    return () => clearInterval(id);
  }, [mode, playing, zoneSig]);

  return null;
}
