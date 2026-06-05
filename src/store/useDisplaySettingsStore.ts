import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { SpeedUnit } from '@/lib/units';
import {
  DEFAULT_GLOBE_MODE,
  type GlobeMode,
  DEFAULT_RENDER_QUALITY,
  type RenderQuality,
} from '@/lib/cesium';

export type ImageryGrading = 'off' | 'subtle' | 'strong';

/**
 * Subset of display settings that is persisted to `localStorage`.
 *
 * Extracted as a named function (rather than inlined in the `persist` config)
 * so the persisted partition can be unit-tested directly without depending on
 * a live `localStorage` (which is absent in the Node test environment).
 */
export const partializeDisplaySettings = (
  state: DisplaySettingsState,
): Partial<DisplaySettingsState> => ({
  bloomEnabled: state.bloomEnabled,
  imageryGrading: state.imageryGrading,
  atmosphereTint: state.atmosphereTint,
  speedUnit: state.speedUnit,
  loadAllGlobally: state.loadAllGlobally,
  globeMode: state.globeMode,
  renderQuality: state.renderQuality,
});

interface DisplaySettingsState {
  /** Enable Cesium bloom post-processing (glow on bright pixels). Default: false. */
  bloomEnabled: boolean;
  /**
   * Imagery colour grading intensity applied to the base map layer.
   * - `'off'`    → Cesium native defaults (brightness/contrast/gamma/saturation = 1)
   * - `'subtle'` → Mild darkening and desaturation
   * - `'strong'` → Full dark-ops grading (original Wave-A look)
   * Default: `'off'`
   */
  imageryGrading: ImageryGrading;
  /**
   * Shift the sky-atmosphere limb toward cyan/teal + tune fog for a richer
   * space view.  When false, Cesium's default atmosphere and fog are used.
   * Default: false.
   */
  atmosphereTint: boolean;
  /**
   * Preferred unit for speed filter display and input.
   * Underlying filter values in useFlightsStore / useShipsStore remain in knots.
   * Default: `'kmh'` (metric).
   */
  speedUnit: SpeedUnit;
  /**
   * Load every flight and ship globally, bypassing viewport-bounded fetching
   * and the in-view render cull. Default: false (viewport-bounded).
   *
   * - `false` → fetch + render only what the current camera viewport covers
   *   (point/radius for flights, bbox for ships). Best performance.
   * - `true`  → fetch the full global set for both layers and render ALL of
   *   them regardless of the camera viewport. May be slow with dense data.
   */
  loadAllGlobally: boolean;
  /**
   * User-selected globe appearance preset. Drives imagery grading, terrain
   * elevation, and scene lighting via the reactive basemap effects in `Globe`.
   * Default: `'dark'` (Dark / Tactical). Persisted.
   */
  globeMode: GlobeMode;
  /**
   * GPU render-quality preset — trades per-frame fill-rate (MSAA samples +
   * internal resolution scale) against image crispness. Wired to the Cesium
   * scene via `applyRenderQuality` in `Globe`; the scene also temporarily
   * downgrades to the cheapest tier while the camera is moving, independent of
   * this preset. Default: `'balanced'`. Persisted.
   */
  renderQuality: RenderQuality;
  setBloomEnabled: (enabled: boolean) => void;
  setImageryGrading: (grading: ImageryGrading) => void;
  setAtmosphereTint: (enabled: boolean) => void;
  setSpeedUnit: (unit: SpeedUnit) => void;
  setLoadAllGlobally: (enabled: boolean) => void;
  setGlobeMode: (mode: GlobeMode) => void;
  setRenderQuality: (quality: RenderQuality) => void;
}

export const useDisplaySettingsStore = create<DisplaySettingsState>()(
  persist(
    (set) => ({
      bloomEnabled: false,
      imageryGrading: 'off',
      atmosphereTint: false,
      speedUnit: 'kmh',
      loadAllGlobally: false,
      globeMode: DEFAULT_GLOBE_MODE,
      renderQuality: DEFAULT_RENDER_QUALITY,
      setBloomEnabled: (enabled) => set({ bloomEnabled: enabled }),
      setImageryGrading: (grading) => set({ imageryGrading: grading }),
      setAtmosphereTint: (enabled) => set({ atmosphereTint: enabled }),
      setSpeedUnit: (unit) => set({ speedUnit: unit }),
      setLoadAllGlobally: (enabled) => set({ loadAllGlobally: enabled }),
      setGlobeMode: (mode) => set({ globeMode: mode }),
      setRenderQuality: (quality) => set({ renderQuality: quality }),
    }),
    {
      name: 'omniscope-display-prefs',
      version: 3,
      migrate: (persisted: unknown, fromVersion: number) => {
        const state = persisted as Partial<DisplaySettingsState>;
        if (fromVersion < 2) {
          // Existing users default to metric on first load after upgrade.
          state.speedUnit = 'kmh';
        }
        if (fromVersion < 3) {
          // New render-quality pref defaults to 'balanced' on upgrade.
          state.renderQuality = DEFAULT_RENDER_QUALITY;
        }
        return state;
      },
      partialize: partializeDisplaySettings,
    },
  ),
);
