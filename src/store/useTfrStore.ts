import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { TfrRecord } from '@/lib/tfr/types';

export interface TfrState {
  /** Master toggle. Default OFF. Dynamic dataset (live poll + playback windowing). */
  tfrEnabled: boolean;
  /**
   * Currently-displayed TFRs. In LIVE mode this is the active set (written by
   * `useTfrPolling`); in PLAYBACK it is the set active at the scrubbed instant
   * (written by `TfrLayer` from `/api/tfr/window`). The live poll is gated to
   * live mode, so the two writers never race.
   */
  tfrs: TfrRecord[];
  /** True while a fetch is in flight (live poll or playback window). */
  isLoading: boolean;
  lastError: string | null;
  /** Polygon fill opacity (0–1). */
  opacity: number;
  /** Currently-selected TFR notam_id (drives the inspector), or null. */
  selectedId: string | null;
}

export interface TfrActions {
  setTfrEnabled: (enabled: boolean) => void;
  setOpacity: (opacity: number) => void;
  setSelectedId: (id: string | null) => void;
  _ingestTfrs: (tfrs: TfrRecord[]) => void;
  _setLoading: (loading: boolean) => void;
  _setError: (msg: string) => void;
}

export type TfrStore = TfrState & TfrActions;

export const useTfrStore = create<TfrStore>()(
  persist(
    (set) => ({
      tfrEnabled: false,
      tfrs: [],
      isLoading: false,
      lastError: null,
      opacity: 0.3,
      selectedId: null,

      setTfrEnabled: (enabled) =>
        set(
          enabled
            ? { tfrEnabled: true, lastError: null }
            : { tfrEnabled: false, lastError: null, tfrs: [], isLoading: false, selectedId: null },
        ),

      setOpacity: (opacity) => set({ opacity: Math.max(0, Math.min(1, opacity)) }),

      setSelectedId: (id) => set({ selectedId: id }),

      _ingestTfrs: (tfrs) => set({ tfrs, isLoading: false, lastError: null }),

      _setLoading: (loading) => set({ isLoading: loading }),

      _setError: (msg) => set({ lastError: msg, isLoading: false }),
    }),
    {
      name: 'omniscope-tfr-prefs',
      // Persist user preferences only — runtime data (tfrs, isLoading, lastError,
      // selectedId) is re-fetched each session / on mode change.
      partialize: (state) => ({
        tfrEnabled: state.tfrEnabled,
        opacity: state.opacity,
      }),
    },
  ),
);
