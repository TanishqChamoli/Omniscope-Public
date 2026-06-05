/**
 * SurveillanceLayer — Intelligence overlay highlighting military and
 * "interesting" aircraft flagged via the adsb.lol `dbFlags` bitfield (the same
 * classification used by `flightTypeFilter`).
 *
 * Renders a static amber glow halo + a "MILITARY" / "INTEREST" label over the
 * matching flight billboards (live + playback), via the shared
 * {@link useFlightHighlightLayer} engine. Clicking a highlighted aircraft opens
 * the existing flight inspector (the halo carries the base marker's id).
 *
 * A derivation over the existing flight data — no new fetch. Mounts inside the
 * Resium `<Viewer>` and renders nothing itself.
 */

import { useFlightHighlightLayer } from '@/hooks/useFlightHighlightLayer';
import { useSurveillanceStore } from '@/store/useSurveillanceStore';
import { classifyAircraft, classifyFromDbFlags } from '@/lib/flights/category';

// --accent-amber (#f59e0b) — distinct ring around the red (military) / cyan
// (interesting) base markers it emphasises.
const SURVEILLANCE_RGB = [245, 158, 11] as const;

export function SurveillanceLayer() {
  const enabled = useSurveillanceStore((s) => s.enabled);
  const setCount = useSurveillanceStore((s) => s.setCount);

  useFlightHighlightLayer({
    enabled,
    rgb: SURVEILLANCE_RGB,
    pulse: false,
    matchLive: (ac) => classifyAircraft(ac.isMilitary, ac.isInteresting) !== 'normal',
    labelLive: (ac) =>
      classifyAircraft(ac.isMilitary, ac.isInteresting) === 'military' ? 'MILITARY' : 'INTEREST',
    matchPlayback: (pos) => classifyFromDbFlags(pos.dbFlags ?? 0) !== 'normal',
    labelPlayback: (pos) =>
      classifyFromDbFlags(pos.dbFlags ?? 0) === 'military' ? 'MILITARY' : 'INTEREST',
    onCountChange: setCount,
  });

  return null;
}
