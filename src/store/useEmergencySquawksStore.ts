import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * Store for the "Emergency Squawks" intelligence layer.
 *
 * Highlights aircraft transmitting one of the three internationally reserved
 * emergency transponder codes (7500 hijack, 7600 radio failure, 7700 general
 * emergency). The highlight is a derivation over the existing flight data — no
 * new fetch — so this store only carries the toggle and a runtime count.
 *
 * Persistence mirrors the other intelligence stores (`omniscope-<name>-prefs`):
 * only `enabled` is persisted; `count` is ephemeral runtime state written by
 * the renderer each time the visible emergency set changes.
 */
export interface EmergencySquawksState {
  /** Master toggle for the layer. Default OFF. */
  enabled: boolean;
  /** Number of emergency-squawking aircraft currently visible (runtime only). */
  count: number;
}

export interface EmergencySquawksActions {
  setEnabled: (enabled: boolean) => void;
  /** Set the count of currently-visible emergency aircraft. Renderer-driven. */
  setCount: (count: number) => void;
}

export type EmergencySquawksStore = EmergencySquawksState & EmergencySquawksActions;

/** localStorage key for this layer's persisted prefs (mirrors the other intel stores). */
export const EMERGENCY_SQUAWKS_PERSIST_KEY = 'omniscope-emergency-squawks-prefs';

/**
 * Persisted projection: only `enabled` survives a reload. `count` is ephemeral
 * runtime state the renderer recomputes every frame, so it is intentionally
 * excluded — a stale badge value must never be rehydrated.
 */
export function emergencySquawksPartialize(
  state: EmergencySquawksStore,
): Pick<EmergencySquawksState, 'enabled'> {
  return { enabled: state.enabled };
}

export const useEmergencySquawksStore = create<EmergencySquawksStore>()(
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
      name: EMERGENCY_SQUAWKS_PERSIST_KEY,
      partialize: emergencySquawksPartialize,
    },
  ),
);
