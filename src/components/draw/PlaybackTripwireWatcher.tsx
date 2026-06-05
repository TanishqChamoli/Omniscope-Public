/**
 * PlaybackTripwireWatcher — headless PLAYBACK crossing detector for the TRIPWIRE
 * tool.
 *
 * Renders nothing. The sibling {@link import('./TripwireWatcher').TripwireWatcher}
 * counts crossings in LIVE mode; this watcher does the same job while the user
 * reviews history in PLAYBACK mode, so the tripwire tallies crossings in both.
 *
 * As the playback clock advances, it samples each entity's interpolated
 * position at the current cursor and tests its previous→current movement
 * against the drawn wire via the shared {@link detectCrossings} core — the exact
 * same crossing logic the live watcher uses — writing crossings (with
 * side-direction + travel bearing) into the same {@link useTripwireStore}.
 *
 * ### Position source
 *
 * Positions come from the SAME interpolation the {@link import('../playback/PlaybackLayer').PlaybackLayer}
 * renders: {@link buildFlightPositionsAt} / {@link buildShipPositionsAt} over the
 * merged playback tracks. Those tracks are published to the playback store by
 * `usePlaybackData` (mounted once inside `PlaybackLayer`); this watcher READS
 * them via `getState()` rather than calling `usePlaybackData()` itself — a
 * second call would spin up a duplicate fetch loop.
 *
 * ### Throttling
 *
 * Detection runs on a fixed real-time interval ({@link PLAYBACK_DETECT_INTERVAL_MS}),
 * NOT per animation frame. The interval reads the live clock + tracks
 * imperatively, so the component never re-renders during playback. Each sweep's
 * `prev→cur` segment spans one interval of *simulated* time (interval × speed),
 * giving the detector a real movement segment to test — the playback analogue
 * of the live poll cadence.
 *
 * ### Transition / scrub guard
 *
 * Previous-position tracking is reset (empty map, `seeded = false`) whenever the
 * wire geometry changes, the mode flips live⇄playback, or playback is
 * paused/resumed. The first sweep after any reset only seeds baselines (records
 * nothing), so:
 *  - a live⇄playback flip never carries a stale baseline across the boundary
 *    (no double-count — the live and playback detectors own separate maps and
 *    are mutually exclusive by mode);
 *  - a scrub jump while paused is never counted (detection only runs while
 *    `playing`, and resuming re-seeds from the post-scrub position).
 */

import { useEffect, useRef } from 'react';
import { lineToSegments, detectCrossings, type LatLon, type TripwireSample } from '@/lib/draw';
import { buildFlightPositionsAt, buildShipPositionsAt } from '@/lib/playback/interpolate';
import type { FlightTrack, ShipTrack } from '@/lib/playback/types';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { useTripwireStore } from '@/store/useTripwireStore';

/**
 * Real-time cadence (ms) of the throttled playback detection sweep — ~4 Hz.
 * Cheap (a handful of pure interpolations per tick) and far coarser than the
 * 60 fps render loop, while fine enough that the `prev→cur` simulated-time
 * segment stays small even at the fastest speed preset.
 */
const PLAYBACK_DETECT_INTERVAL_MS = 250;

/**
 * Build the tripwire detection samples for a playback instant from the merged
 * playback tracks.
 *
 * Mirrors the LIVE watcher's sample shaping (ships first, then flights; label
 * falls back to the entity id) but sources positions from the interpolation
 * engine instead of the live stores. Exported for unit testing without mounting
 * the component.
 *
 * @param flightTracks Merged flight tracks (from the playback store).
 * @param shipTracks   Merged ship tracks (from the playback store).
 * @param t            Playback cursor (epoch ms) to interpolate at.
 * @returns One {@link TripwireSample} per interpolatable entity at time `t`.
 */
export function buildPlaybackTripwireSamples(
  flightTracks: FlightTrack[],
  shipTracks: ShipTrack[],
  t: number,
): TripwireSample[] {
  const samples: TripwireSample[] = [];
  for (const pos of buildShipPositionsAt(shipTracks, t)) {
    samples.push({
      id: pos.id,
      type: 'ship',
      lat: pos.lat,
      lon: pos.lon,
      label: pos.name?.trim() || pos.id,
    });
  }
  for (const pos of buildFlightPositionsAt(flightTracks, t)) {
    samples.push({
      id: pos.id,
      type: 'flight',
      lat: pos.lat,
      lon: pos.lon,
      label: pos.callsign?.trim() || pos.id,
    });
  }
  return samples;
}

export function PlaybackTripwireWatcher() {
  const line = useTripwireStore((s) => s.line);
  const mode = usePlaybackStore((s) => s.mode);
  const playing = usePlaybackStore((s) => s.playing);

  // Last observed position per entity id (rebuilt each sweep to bound growth).
  const prevRef = useRef<Map<string, LatLon>>(new Map());
  // False until the first sweep after a (re)seed has recorded baselines.
  const seededRef = useRef(false);

  // A new wire, a live⇄playback flip, or a play/pause toggle restarts tracking
  // so a stale baseline or a scrub jump is never counted as a crossing.
  useEffect(() => {
    prevRef.current = new Map();
    seededRef.current = false;
  }, [line, mode, playing]);

  useEffect(() => {
    if (mode !== 'playback' || !playing) return;
    if (!line || line.length < 2) return;

    const segs = lineToSegments(line);

    const sweep = () => {
      const pb = usePlaybackStore.getState();
      const t = pb.currentTime;
      const samples = buildPlaybackTripwireSamples(pb.playbackFlightTracks, pb.playbackShipTracks, t);

      const { crossings, next } = detectCrossings(segs, prevRef.current, samples, seededRef.current);

      const record = useTripwireStore.getState().recordCrossing;
      for (const c of crossings) {
        // Stamp with the SIMULATED cursor — the crossing's time in the reviewed
        // timeline, which is what the panel's clock should show in playback.
        record({ ...c, ts: t });
      }

      prevRef.current = next;
      seededRef.current = true;
    };

    const id = setInterval(sweep, PLAYBACK_DETECT_INTERVAL_MS);
    return () => clearInterval(id);
  }, [line, mode, playing]);

  return null;
}
