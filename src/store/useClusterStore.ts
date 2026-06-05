import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * Subset of cluster settings persisted to `localStorage`.
 *
 * Extracted as a named function so the persisted partition can be unit-tested
 * without a live `localStorage` (absent in the Node test environment).
 */
export const partializeClusterSettings = (
  state: ClusterState,
): Partial<ClusterState> => ({
  clusteringEnabled: state.clusteringEnabled,
});

interface ClusterState {
  /**
   * Master switch for grid clustering + level-of-detail on the high-count live
   * layers (flights, ships). When ON (default), zoomed-out views merge nearby
   * markers into count badges and reveal individuals only past the detail-zoom
   * threshold; when OFF, every entity always renders individually (legacy
   * behaviour). Satellites are never clustered. Default: `true`. Persisted.
   */
  clusteringEnabled: boolean;
  setClusteringEnabled: (enabled: boolean) => void;
  toggleClustering: () => void;
}

export const useClusterStore = create<ClusterState>()(
  persist(
    (set) => ({
      clusteringEnabled: true,
      setClusteringEnabled: (enabled) => set({ clusteringEnabled: enabled }),
      toggleClustering: () =>
        set((s) => ({ clusteringEnabled: !s.clusteringEnabled })),
    }),
    {
      name: 'omniscope-cluster-prefs',
      version: 1,
      partialize: partializeClusterSettings,
    },
  ),
);
