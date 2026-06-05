import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface ScanPoint {
  lat: number;
  lon: number;
}

export type AreaScanTab = 'flights' | 'ships' | 'satellites';

export const DEFAULT_SCAN_RADIUS_KM = 500;
export const MIN_SCAN_RADIUS_KM = 1;
export const MAX_SCAN_RADIUS_KM = 3000;

// ── Right-side panel layout (single source — shared by AreaScanPanel + InspectorShell) ─────────
/** Width of the Area Scan panel in px (mirrors the Tailwind w-[340px] class on the panel). */
export const AREA_SCAN_PANEL_WIDTH = 340;
/** Base `right` offset for all right-anchored panels in px (= Tailwind right-4 = 1 rem = 16 px). */
export const PANEL_BASE_RIGHT = 16;
/** Gap between the Area Scan panel and an open inspector when both are visible (px). */
export const PANEL_GAP = 16;
/**
 * `right` value for an inspector when Area Scan is open.
 * Formula: PANEL_BASE_RIGHT + AREA_SCAN_PANEL_WIDTH + PANEL_GAP = 372 px.
 * Keeps both panels side-by-side with no overlap.
 */
export const INSPECTOR_AREA_SCAN_OFFSET_PX =
  PANEL_BASE_RIGHT + AREA_SCAN_PANEL_WIDTH + PANEL_GAP;

/** Inspector panel width in px (mirrors the Tailwind `w-[360px]` on InspectorShell). */
export const INSPECTOR_PANEL_WIDTH = 360;

/**
 * Minimum viewport width (px) at which the Area Scan panel and a side-by-side
 * inspector both fit without consuming more than ~50% of the screen.
 *
 * The combined right-side chrome spans `INSPECTOR_AREA_SCAN_OFFSET_PX` (base
 * gap + Area Scan panel + inter-panel gap) plus the inspector's own width.
 * Below twice that span (= 1464 px) the side-by-side layout would exceed half
 * the viewport, so the inspector falls back to an overlay (see R3).
 */
export const SIDE_BY_SIDE_MIN_VIEWPORT_PX =
  (INSPECTOR_AREA_SCAN_OFFSET_PX + INSPECTOR_PANEL_WIDTH) * 2;

/**
 * Decide whether an inspector should overlay the Area Scan panel (`true`)
 * instead of sitting beside it (`false`), for the given viewport width.
 *
 * Overlay mode engages only when Area Scan is open AND the viewport is too
 * narrow to fit both panels side-by-side within ~50% of the screen. A dragged
 * (user-positioned) panel always opts out — the user chose its place.
 *
 * @param viewportWidth current viewport width in px (`window.innerWidth`)
 * @param areaScanOpen whether the Area Scan panel is currently open
 * @param isDragged whether the inspector has a custom, user-dragged position
 */
export function shouldOverlayInspector(
  viewportWidth: number,
  areaScanOpen: boolean,
  isDragged: boolean,
): boolean {
  if (!areaScanOpen || isDragged) return false;
  return viewportWidth < SIDE_BY_SIDE_MIN_VIEWPORT_PX;
}

function clampRadius(km: number): number {
  if (!Number.isFinite(km)) return DEFAULT_SCAN_RADIUS_KM;
  return Math.max(MIN_SCAN_RADIUS_KM, Math.min(MAX_SCAN_RADIUS_KM, Math.round(km)));
}

export interface AreaScanState {
  /** Whether area scan mode is active (Shift+Click places the scan center). */
  areaScanEnabled: boolean;
  /** The scan center point, null until the user places it. Not persisted. */
  scanPoint: ScanPoint | null;
  /** Scan radius in km (1–3000). Flights/ships within this distance are shown. */
  scanRadiusKm: number;
  /** Currently active tab in the scan panel. */
  activeTab: AreaScanTab;
}

export interface AreaScanActions {
  setAreaScanEnabled: (enabled: boolean) => void;
  setScanPoint: (point: ScanPoint | null) => void;
  setScanRadiusKm: (km: number) => void;
  setActiveTab: (tab: AreaScanTab) => void;
}

export type AreaScanStore = AreaScanState & AreaScanActions;

export const useAreaScanStore = create<AreaScanStore>()(
  persist(
    (set) => ({
      areaScanEnabled: false,
      scanPoint: null,
      scanRadiusKm: DEFAULT_SCAN_RADIUS_KM,
      activeTab: 'flights',

      setAreaScanEnabled: (enabled) => {
        set({ areaScanEnabled: enabled });
        if (!enabled) set({ scanPoint: null });
      },

      setScanPoint: (point) => set({ scanPoint: point }),

      setScanRadiusKm: (km) => set({ scanRadiusKm: clampRadius(km) }),

      setActiveTab: (tab) => set({ activeTab: tab }),
    }),
    {
      name: 'omniscope-area-scan-prefs',
      // v1: initial version
      version: 1,
      migrate: (persisted: unknown, version: number) => {
        if (typeof persisted === 'object' && persisted !== null) {
          const p = persisted as Record<string, unknown>;
          if (version < 1) {
            p.scanRadiusKm = DEFAULT_SCAN_RADIUS_KM;
            p.activeTab = 'flights';
          }
        }
        return persisted as Partial<AreaScanState>;
      },
      partialize: (state) => ({
        areaScanEnabled: state.areaScanEnabled,
        scanRadiusKm: state.scanRadiusKm,
        activeTab: state.activeTab,
        // scanPoint intentionally not persisted — always starts fresh
      }),
    },
  ),
);
