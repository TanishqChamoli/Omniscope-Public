import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type SceneMode = '3D' | '2.5D' | '2D';

interface AppState {
  globeReady: boolean;
  sidebarOpen: boolean;
  photorealEnabled: boolean;
  photorealLoading: boolean;
  terrainEnabled: boolean;
  imageryEnabled: boolean;
  lightingEnabled: boolean;
  showPlaceLabels: boolean;
  sceneMode: SceneMode;
  layerOpacity: Record<string, number>;
  setGlobeReady: (ready: boolean) => void;
  toggleSidebar: () => void;
  setPhotorealEnabled: (enabled: boolean) => void;
  setPhotorealLoading: (loading: boolean) => void;
  setTerrainEnabled: (enabled: boolean) => void;
  setImageryEnabled: (enabled: boolean) => void;
  setLightingEnabled: (enabled: boolean) => void;
  setShowPlaceLabels: (enabled: boolean) => void;
  setSceneMode: (mode: SceneMode) => void;
  setLayerOpacity: (layerId: string, opacity: number) => void;
}

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      globeReady: false,
      sidebarOpen: true,
      photorealEnabled: false,
      photorealLoading: false,
      terrainEnabled: true,
      imageryEnabled: true,
      lightingEnabled: false,
      showPlaceLabels: false,
      sceneMode: '3D',
      layerOpacity: {
        terrain: 1,
        imagery: 1,
        photoreal: 1,
        flights: 1,
        satellites: 1,
        quakes: 1,
      },
      setGlobeReady: (ready) => set({ globeReady: ready }),
      toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
      setPhotorealEnabled: (enabled) => set({ photorealEnabled: enabled }),
      setPhotorealLoading: (loading) => set({ photorealLoading: loading }),
      setTerrainEnabled: (enabled) => set({ terrainEnabled: enabled }),
      setImageryEnabled: (enabled) => set({ imageryEnabled: enabled }),
      setLightingEnabled: (enabled) => set({ lightingEnabled: enabled }),
      setShowPlaceLabels: (enabled) => set({ showPlaceLabels: enabled }),
      setSceneMode: (mode) => set({ sceneMode: mode }),
      setLayerOpacity: (layerId, opacity) =>
        set((s) => ({
          layerOpacity: {
            ...s.layerOpacity,
            [layerId]: Math.max(0, Math.min(1, opacity)),
          },
        })),
    }),
    {
      name: 'omniscope-layer-prefs',
      partialize: (state) => ({
        terrainEnabled: state.terrainEnabled,
        imageryEnabled: state.imageryEnabled,
        photorealEnabled: state.photorealEnabled,
        lightingEnabled: state.lightingEnabled,
        showPlaceLabels: state.showPlaceLabels,
        sceneMode: state.sceneMode,
        layerOpacity: state.layerOpacity,
      }),
    }
  )
);
