import { create } from 'zustand';

/**
 * Geographic + screen state for the globe right-click context menu.
 *
 * Set by the RIGHT_CLICK handler installed in {@link Globe} and consumed by the
 * `<GlobeContextMenu />` overlay (mounted in {@link HudShell}). Coordinates are
 * decimal degrees; `height` is metres above the WGS-84 ellipsoid when the pick
 * resolved against terrain / 3D tiles, or `null` when only an ellipsoid pick
 * was possible (e.g. looking at the sky beyond the limb). Screen position is
 * in viewport `clientX / clientY` pixels so the menu can be absolutely
 * positioned without further conversion.
 *
 * Not persisted: this is a transient interaction popup.
 */
export interface ContextMenuState {
  /** Whether the menu is currently visible. */
  open: boolean;
  /** Cursor `clientX` at the moment of the right-click (viewport px). */
  x: number;
  /** Cursor `clientY` at the moment of the right-click (viewport px). */
  y: number;
  /** Latitude of the picked point in decimal degrees. */
  lat: number;
  /** Longitude of the picked point in decimal degrees. */
  lon: number;
  /** Height in metres above WGS-84 if a terrain/tileset pick succeeded, else `null`. */
  height: number | null;
}

export interface ContextMenuActions {
  /** Open the menu at a screen position with a resolved geographic point. */
  openMenu: (payload: {
    x: number;
    y: number;
    lat: number;
    lon: number;
    height: number | null;
  }) => void;
  /** Dismiss the menu. */
  close: () => void;
}

export type ContextMenuStore = ContextMenuState & ContextMenuActions;

export const useContextMenuStore = create<ContextMenuStore>()((set) => ({
  open: false,
  x: 0,
  y: 0,
  lat: 0,
  lon: 0,
  height: null,

  openMenu: ({ x, y, lat, lon, height }) =>
    set({ open: true, x, y, lat, lon, height }),

  close: () => set({ open: false }),
}));
