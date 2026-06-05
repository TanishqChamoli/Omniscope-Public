import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * Store for the "Surveillance / Military Aircraft of Interest" intelligence layer.
 *
 * Highlights aircraft flagged military or interesting via the existing adsb.lol
 * `dbFlags` bitfield (the same classification used by `flightTypeFilter`). Like
 * the emergency-squawks layer, this is a derivation over the existing flight
 * data — no new fetch — so the store only carries the toggle and a runtime count.
 *
 * Persistence mirrors the other intelligence stores (`omniscope-<name>-prefs`):
 * only `enabled` is persisted; `count` is ephemeral runtime state written by
 * the renderer each time the visible surveillance set changes.
 */
export interface SurveillanceState {
  /** Master toggle for the layer. Default OFF. */
  enabled: boolean;
  /** Number of military/interesting aircraft currently visible (runtime only). */
  count: number;
}

export interface SurveillanceActions {
  setEnabled: (enabled: boolean) => void;
  /** Set the count of currently-visible surveillance aircraft. Renderer-driven. */
  setCount: (count: number) => void;
}

export type SurveillanceStore = SurveillanceState & SurveillanceActions;

/** localStorage key for this layer's persisted prefs (mirrors the other intel stores). */
export const SURVEILLANCE_PERSIST_KEY = 'omniscope-surveillance-aircraft-prefs';

/**
 * Persisted projection: only `enabled` survives a reload. `count` is ephemeral
 * runtime state the renderer recomputes every frame, so it is intentionally
 * excluded — a stale badge value must never be rehydrated.
 */
export function surveillancePartialize(
  state: SurveillanceStore,
): Pick<SurveillanceState, 'enabled'> {
  return { enabled: state.enabled };
}

export const useSurveillanceStore = create<SurveillanceStore>()(
  persist(
    (set) => ({
      enabled: false,
      count: 0,

      setEnabled: (enabled) =>
        // Reset the count to 0 when toggling off so a stale badge never lingers.
        set(enabled ? { enabled } : { enabled, count: 0 }),

      setCount: (count) => set({ count }),
    }),
    {
      name: SURVEILLANCE_PERSIST_KEY,
      partialize: surveillancePartialize,
    },
  ),
);
