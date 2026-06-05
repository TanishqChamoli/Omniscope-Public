import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Port } from '@/lib/ports/types';

export type PortsLoadingState = 'idle' | 'loading' | 'loaded' | 'error';

export interface PortsState {
  /** Master toggle. Default OFF. Static dataset (renders in live + playback). */
  portsEnabled: boolean;
  /** Normalized ports (empty until the first fetch resolves). */
  ports: Port[];
  loadingState: PortsLoadingState;
  lastError: string | null;
  /** Marker opacity (0–1). */
  opacity: number;
  /** Id of the selected port (drives the inspector). Not persisted. */
  selectedPortId: string | null;
}

export interface PortsActions {
  setPortsEnabled: (enabled: boolean) => void;
  setOpacity: (opacity: number) => void;
  setSelectedPortId: (id: string | null) => void;
  _ingestPorts: (ports: Port[]) => void;
  _setLoading: () => void;
  _setError: (msg: string) => void;
}

export type PortsStore = PortsState & PortsActions;

export const usePortsStore = create<PortsStore>()(
  persist(
    (set) => ({
      portsEnabled: false,
      ports: [],
      loadingState: 'idle',
      lastError: null,
      opacity: 0.9,
      selectedPortId: null,

      setPortsEnabled: (enabled) =>
        set(
          enabled
            ? { portsEnabled: true, lastError: null }
            : {
                portsEnabled: false,
                lastError: null,
                loadingState: 'idle',
                ports: [],
                selectedPortId: null,
              },
        ),

      setOpacity: (opacity) => set({ opacity: Math.max(0, Math.min(1, opacity)) }),

      setSelectedPortId: (id) => set({ selectedPortId: id }),

      _ingestPorts: (ports) => set({ ports, loadingState: 'loaded', lastError: null }),

      _setLoading: () => set({ loadingState: 'loading', lastError: null }),

      _setError: (msg) => set({ loadingState: 'error', lastError: msg }),
    }),
    {
      name: 'omniscope-ports-prefs',
      // Persist only user preferences — never the fetched dataset or transient
      // selection / loading state.
      partialize: (state) => ({
        portsEnabled: state.portsEnabled,
        opacity: state.opacity,
      }),
    },
  ),
);
