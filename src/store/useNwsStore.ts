import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { NwsAlert, NwsSeverity } from '@/lib/nws/types';

export type SeverityFilter = NwsSeverity | 'all';

export interface NwsState {
  nwsEnabled: boolean;
  alerts: NwsAlert[];
  lastFetchAt: number | null;
  isLoading: boolean;
  lastError: string | null;
  /** Minimum severity to display (or 'all'). */
  severityFilter: SeverityFilter;
  /** Polygon fill/outline opacity (0–1). */
  opacity: number;
  /** Currently selected alert id (drives the inspector), or null. Not persisted. */
  selectedAlertId: string | null;
}

export interface NwsActions {
  setNwsEnabled: (enabled: boolean) => void;
  _ingestAlerts: (alerts: NwsAlert[]) => void;
  _setError: (msg: string | null) => void;
  _setLoading: (loading: boolean) => void;
  setSeverityFilter: (filter: SeverityFilter) => void;
  setOpacity: (opacity: number) => void;
  /** Select an alert by id (or `null` to clear) — opens/closes the inspector. */
  setSelectedAlertId: (id: string | null) => void;
}

export type NwsStore = NwsState & NwsActions;

export const useNwsStore = create<NwsStore>()(
  persist(
    (set) => ({
      nwsEnabled: false,
      alerts: [],
      lastFetchAt: null,
      isLoading: false,
      lastError: null,
      severityFilter: 'all',
      opacity: 0.6,
      selectedAlertId: null,

      setNwsEnabled: (enabled) =>
        set({
          nwsEnabled: enabled,
          ...(enabled
            ? { lastError: null }
            : { alerts: [], lastFetchAt: null, lastError: null, isLoading: false, selectedAlertId: null }),
        }),

      _ingestAlerts: (alerts) =>
        set({
          alerts,
          lastFetchAt: Date.now(),
          lastError: null,
          isLoading: false,
        }),

      _setError: (msg) => set({ lastError: msg, isLoading: false }),

      _setLoading: (loading) => set({ isLoading: loading }),

      setSeverityFilter: (filter) => set({ severityFilter: filter }),

      setOpacity: (opacity) => set({ opacity: Math.max(0, Math.min(1, opacity)) }),

      setSelectedAlertId: (id) => set({ selectedAlertId: id }),
    }),
    {
      name: 'omniscope-nws-prefs',
      partialize: (state) => ({
        nwsEnabled: state.nwsEnabled,
        severityFilter: state.severityFilter,
        opacity: state.opacity,
      }),
    },
  ),
);
