/**
 * EmergencySquawksLayer — Intelligence overlay highlighting aircraft squawking
 * one of the three internationally reserved emergency transponder codes:
 * 7500 (hijack), 7600 (radio failure), 7700 (general emergency).
 *
 * Renders a pulsing red glow halo + an always-on label with the squawk meaning
 * over the matching flight billboards (live + playback), via the shared
 * {@link useFlightHighlightLayer} engine. Clicking a highlighted aircraft opens
 * the existing flight inspector (the halo carries the base marker's id).
 *
 * A derivation over the existing flight data — no new fetch. Mounts inside the
 * Resium `<Viewer>` and renders nothing itself.
 */

import { useFlightHighlightLayer } from '@/hooks/useFlightHighlightLayer';
import { useEmergencySquawksStore } from '@/store/useEmergencySquawksStore';
import { isEmergencySquawk, lookupSquawk } from '@/lib/flights/squawk';

// --accent-red (#ef4444) — matches the military marker + No-Fly accent.
const EMERGENCY_RGB = [239, 68, 68] as const;

export function EmergencySquawksLayer() {
  const enabled = useEmergencySquawksStore((s) => s.enabled);
  const setCount = useEmergencySquawksStore((s) => s.setCount);

  useFlightHighlightLayer({
    enabled,
    rgb: EMERGENCY_RGB,
    pulse: true,
    matchLive: (ac) => isEmergencySquawk(ac.squawk),
    labelLive: (ac) => lookupSquawk(ac.squawk)?.label ?? 'EMERGENCY',
    matchPlayback: (pos) => isEmergencySquawk(pos.squawk),
    labelPlayback: (pos) => lookupSquawk(pos.squawk)?.label ?? 'EMERGENCY',
    onCountChange: setCount,
  });

  return null;
}
