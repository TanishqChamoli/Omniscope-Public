import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { GpsJamHex, GpsJamSource } from '@/lib/gpsjam/types';

export interface GpsJamState {
  gpsJamEnabled: boolean;
  /** Active data source: GPSJam.org daily tiles vs. our live detection. */
  source: GpsJamSource;

  // ─── External source (GPSJam.org daily CSV) ───
  hexes: GpsJamHex[];
  dataDate: string | null;
  lastFetchAt: number | null;
  isLoading: boolean;
  lastError: string | null;

  // ─── Live source (/api/gpsjam/live) ───
  liveHexes: GpsJamHex[];
  /** Collector last-success timestamp (ISO 8601) — the live data's freshness. */
  liveUpdatedAt: string | null;
  /** When the client last fetched the live endpoint (epoch ms). */
  liveFetchAt: number | null;
  liveLoading: boolean;
  liveError: string | null;

  selectedHexId: string | null;
}

export interface GpsJamActions {
  setGpsJamEnabled: (enabled: boolean) => void;
  setSource: (source: GpsJamSource) => void;
  _ingestHexes: (hexes: GpsJamHex[], date: string) => void;
  _setError: (msg: string | null) => void;
  _setLoading: (loading: boolean) => void;
  _ingestLiveHexes: (hexes: GpsJamHex[], updatedAt: string | null) => void;
  _setLiveError: (msg: string | null) => void;
  _setLiveLoading: (loading: boolean) => void;
  setSelectedHex: (id: string | null) => void;
}

export type GpsJamStore = GpsJamState & GpsJamActions;

const LIVE_RESET = {
  liveHexes: [] as GpsJamHex[],
  liveUpdatedAt: null,
  liveFetchAt: null,
  liveLoading: false,
  liveError: null,
};

export const useGpsJamStore = create<GpsJamStore>()(
  persist(
    (set) => ({
      gpsJamEnabled: false,
      source: 'external',
      hexes: [],
      dataDate: null,
      lastFetchAt: null,
      isLoading: false,
      lastError: null,
      liveHexes: [],
      liveUpdatedAt: null,
      liveFetchAt: null,
      liveLoading: false,
      liveError: null,
      selectedHexId: null,

      setGpsJamEnabled: (enabled) =>
        set({
          gpsJamEnabled: enabled,
          ...(enabled
            ? { lastError: null, liveError: null }
            : {
                hexes: [],
                dataDate: null,
                lastFetchAt: null,
                lastError: null,
                isLoading: false,
                selectedHexId: null,
                ...LIVE_RESET,
              }),
        }),

      // Switching source clears the selection (live hexes have no inspector
      // entry) and the now-inactive source's transient error/loading flags.
      setSource: (source) =>
        set({ source, selectedHexId: null, lastError: null, liveError: null }),

      _ingestHexes: (hexes, date) =>
        set({
          hexes,
          dataDate: date,
          lastFetchAt: Date.now(),
          lastError: null,
          isLoading: false,
        }),

      _setError: (msg) => set({ lastError: msg, isLoading: false }),

      _setLoading: (loading) => set({ isLoading: loading }),

      _ingestLiveHexes: (hexes, updatedAt) =>
        set({
          liveHexes: hexes,
          liveUpdatedAt: updatedAt,
          liveFetchAt: Date.now(),
          liveError: null,
          liveLoading: false,
        }),

      _setLiveError: (msg) => set({ liveError: msg, liveLoading: false }),

      _setLiveLoading: (loading) => set({ liveLoading: loading }),

      setSelectedHex: (id) => set({ selectedHexId: id }),
    }),
    {
      name: 'omniscope-gpsjam-prefs',
      partialize: (state) => ({
        gpsJamEnabled: state.gpsJamEnabled,
        source: state.source,
      }),
    },
  ),
);
