import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { EMPTY_SANCTIONS_INDEX, isSanctioned, lookupSanction } from '@/lib/sanctions';
import type { SanctionedVessel, SanctionsIndex } from '@/lib/sanctions';

/** Lifecycle of the one-shot OFAC dataset fetch (mirrors the ports/military-bases layers). */
export type SanctionsLoadState = 'idle' | 'loading' | 'loaded' | 'error';

/**
 * Store for the "Sanctioned Vessels" intelligence layer.
 *
 * Flags live ships whose MMSI or IMO appears on the US Treasury OFAC SDN list
 * with a red danger halo + "SANCTIONED" label. Unlike the flight-derived intel
 * layers (which are pure derivations over existing data), this layer owns a
 * fetched dataset: the OFAC vessel list is loaded on first enable and held as a
 * query-ready {@link SanctionsIndex} (MMSI/IMO membership sets + detail maps).
 *
 * Persistence mirrors the other intelligence stores (`omniscope-<name>-prefs`):
 * only `enabled` is persisted. `count`, `loadState`, `error`, and the loaded
 * `index` are ephemeral runtime state — the dataset is re-fetched (from the
 * IndexedDB cache) on the next enable, never rehydrated from a stale blob.
 */
export interface SanctionsState {
  /** Master toggle for the layer. Default OFF. */
  enabled: boolean;
  /** Number of sanctioned ships currently visible (runtime only). */
  count: number;
  /** Loaded OFAC dataset (empty until the first fetch resolves). Runtime only. */
  index: SanctionsIndex;
  /** Lifecycle of the dataset fetch. Runtime only. */
  loadState: SanctionsLoadState;
  /** Last fetch error message, or null. Runtime only. */
  error: string | null;
}

export interface SanctionsActions {
  setEnabled: (enabled: boolean) => void;
  /** Set the count of currently-visible sanctioned ships. Renderer-driven. */
  setCount: (count: number) => void;
  _setLoading: () => void;
  _ingestSanctions: (index: SanctionsIndex) => void;
  _setError: (msg: string) => void;
  /** O(1): is a vessel with this MMSI/IMO sanctioned? (reads the loaded index). */
  isShipSanctioned: (
    mmsi: string | number | null | undefined,
    imo: string | number | null | undefined,
  ) => boolean;
  /** Matched sanctioned-vessel detail for a ship's identifiers, or null. */
  lookup: (
    mmsi: string | number | null | undefined,
    imo: string | number | null | undefined,
  ) => SanctionedVessel | null;
}

export type SanctionsStore = SanctionsState & SanctionsActions;

/** localStorage key for this layer's persisted prefs (mirrors the other intel stores). */
export const SANCTIONS_PERSIST_KEY = 'omniscope-sanctions-prefs';

/**
 * Persisted projection: only `enabled` survives a reload. The loaded `index`,
 * `count`, `loadState`, and `error` are ephemeral runtime state — a stale
 * dataset or badge value must never be rehydrated from storage.
 */
export function sanctionsPartialize(state: SanctionsStore): Pick<SanctionsState, 'enabled'> {
  return { enabled: state.enabled };
}

export const useSanctionsStore = create<SanctionsStore>()(
  persist(
    (set, get) => ({
      enabled: false,
      count: 0,
      index: EMPTY_SANCTIONS_INDEX,
      loadState: 'idle',
      error: null,

      setEnabled: (enabled) =>
        // Reset the count to 0 when toggling off so a stale badge never lingers.
        // The loaded index is intentionally KEPT so re-enabling is instant.
        set(enabled ? { enabled, error: null } : { enabled, count: 0 }),

      setCount: (count) => set({ count }),

      _setLoading: () => set({ loadState: 'loading', error: null }),

      _ingestSanctions: (index) => set({ index, loadState: 'loaded', error: null }),

      _setError: (msg) => set({ loadState: 'error', error: msg }),

      isShipSanctioned: (mmsi, imo) => isSanctioned(get().index, mmsi, imo),

      lookup: (mmsi, imo) => lookupSanction(get().index, mmsi, imo),
    }),
    {
      name: SANCTIONS_PERSIST_KEY,
      partialize: sanctionsPartialize,
    },
  ),
);
