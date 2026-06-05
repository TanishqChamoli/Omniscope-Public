/**
 * SanctionsLayer — Intelligence overlay flagging live ships whose MMSI or IMO
 * appears on the US Treasury OFAC SDN sanctioned-vessels list.
 *
 * Renders a red danger glow halo + a "SANCTIONED" label over each matching
 * vessel billboard (live + playback), via the shared {@link useShipHighlightLayer}
 * engine. Clicking a flagged vessel opens the existing ship inspector (the halo
 * carries the base marker's id), which surfaces the OFAC program + listed name.
 *
 * Unlike the flight-derived intel layers, this layer owns a fetched dataset: the
 * OFAC list is loaded on first enable (IndexedDB-cached, 24 h TTL) into the
 * sanctions store, then matched against live ship identifiers in O(1). Mounts
 * inside the Resium `<Viewer>` and renders nothing itself.
 */

import { useEffect } from 'react';
import { useShipHighlightLayer } from '@/hooks/useShipHighlightLayer';
import { useSanctionsStore } from '@/store/useSanctionsStore';
import { fetchSanctions, isSanctioned } from '@/lib/sanctions';

// --accent-red (#ef4444) — danger emphasis, matching the No-Fly / emergency accents.
const SANCTIONS_RGB = [239, 68, 68] as const;

const SANCTIONED_LABEL = 'SANCTIONED';

export function SanctionsLayer() {
  const enabled = useSanctionsStore((s) => s.enabled);
  const index = useSanctionsStore((s) => s.index);
  const setCount = useSanctionsStore((s) => s.setCount);

  // Lazy-load the OFAC dataset on first enable. This effect depends on `enabled`
  // ONLY — deliberately NOT on `loadState`. Listing loadState here was the cause
  // of the stuck "Loading OFAC SDN list…" spinner: `_setLoading()` flips
  // loadState to 'loading', which — as a dependency — tore this effect down and
  // re-ran it; the teardown aborted the very fetch just kicked off, while the
  // re-run bailed on the 'loading' guard, so neither success nor error ever
  // resolved. We instead read the loaded dataset imperatively and skip the fetch
  // only when it is already in hand (re-enabling stays instant; the index is
  // kept across toggles). Toggling the layer off→on after a failure re-runs this
  // effect and refetches, and the client-side timeout guarantees termination.
  useEffect(() => {
    if (!enabled) return;
    if (useSanctionsStore.getState().index.vessels.length > 0) return;

    const controller = new AbortController();
    let cancelled = false;
    useSanctionsStore.getState()._setLoading();
    fetchSanctions(controller.signal)
      .then((idx) => {
        if (!cancelled) useSanctionsStore.getState()._ingestSanctions(idx);
      })
      .catch((err: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        useSanctionsStore.getState()._setError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [enabled]);

  useShipHighlightLayer({
    enabled,
    rgb: SANCTIONS_RGB,
    pulse: false,
    matchLive: (ship) => isSanctioned(index, ship.mmsi, ship.imo),
    labelLive: () => SANCTIONED_LABEL,
    // Interpolated playback positions carry only an MMSI (no IMO), so playback
    // matching is MMSI-only; live matching uses both identifiers.
    matchPlayback: (pos) => isSanctioned(index, pos.id, null),
    labelPlayback: () => SANCTIONED_LABEL,
    onCountChange: setCount,
    // Re-sync the overlay the moment the dataset finishes loading after enable.
    syncSignal: index,
  });

  return null;
}
