/**
 * TripwireWatcher — headless live crossing detector for the TRIPWIRE tool.
 *
 * Renders nothing. It subscribes to the live ship + flight stores (read-only)
 * and, on every poll that changes an entity's position, tests that entity's
 * previous→current movement segment against each segment of the drawn tripwire.
 * A true segment intersection records a crossing (with side-direction + travel
 * bearing) into {@link useTripwireStore}.
 *
 * Position tracking is seeded, not counted, on the first pass after the wire is
 * (re)drawn, after a reload (the persisted line is restored but live positions
 * are fresh), or after a live⇄playback transition — so a crossing is only ever
 * built from two consecutive *live* samples and never from a stale baseline.
 *
 * This watcher handles LIVE mode only. In playback the live stores are frozen
 * (their polls are gated off), so this effect simply idles, and the mode
 * dependency forces a re-seed when live resumes. Playback-mode crossings are
 * counted by the sibling {@link import('./PlaybackTripwireWatcher').PlaybackTripwireWatcher},
 * which feeds interpolated playback positions through the same shared
 * {@link detectCrossings} core and writes to the same {@link useTripwireStore}.
 */

import { useEffect, useRef } from 'react';
import { lineToSegments, detectCrossings, type LatLon, type TripwireSample } from '@/lib/draw';
import { useShipsStore } from '@/store/useShipsStore';
import { useFlightsStore } from '@/store/useFlightsStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { useTripwireStore } from '@/store/useTripwireStore';

export function TripwireWatcher() {
  const ships = useShipsStore((s) => s.ships);
  const aircraft = useFlightsStore((s) => s.aircraft);
  const line = useTripwireStore((s) => s.line);
  const mode = usePlaybackStore((s) => s.mode);

  // Last observed position per entity id (rebuilt each pass to bound growth).
  const prevRef = useRef<Map<string, LatLon>>(new Map());
  // False until the first pass has recorded baseline positions for the current
  // wire/mode — guards against counting a crossing from a stale "previous".
  const seededRef = useRef(false);

  // A new wire geometry or a live/playback transition restarts tracking.
  useEffect(() => {
    prevRef.current = new Map();
    seededRef.current = false;
  }, [line, mode]);

  useEffect(() => {
    if (mode !== 'live') return;
    if (!line || line.length < 2) return;

    const segs = lineToSegments(line);

    const samples: TripwireSample[] = [];
    ships.forEach((s) =>
      samples.push({ id: s.mmsi, type: 'ship', lat: s.lat, lon: s.lon, label: s.name?.trim() || s.mmsi }),
    );
    aircraft.forEach((a) =>
      samples.push({
        id: a.icao24,
        type: 'flight',
        lat: a.latitude,
        lon: a.longitude,
        label: a.callsign?.trim() || a.icao24,
      }),
    );

    const { crossings, next } = detectCrossings(segs, prevRef.current, samples, seededRef.current);

    const record = useTripwireStore.getState().recordCrossing;
    for (const c of crossings) {
      record({ ...c, ts: Date.now() });
    }

    prevRef.current = next;
    seededRef.current = true;
  }, [ships, aircraft, line, mode]);

  return null;
}
