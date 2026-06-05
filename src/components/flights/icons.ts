/**
 * Canvas-generated billboard textures for aircraft rendering.
 *
 * Drawing functions come from the shared glyphs module
 * (`src/components/icons/glyphs.ts`) so that FlightLayer and PlaybackLayer
 * always render the same airplane silhouette — changing the glyph in one
 * place updates both live and playback automatically.
 *
 * Icons are cached (generated once per session) and reused for all aircraft
 * billboards.
 */

import { createCanvas, drawAirplane, drawGroundDot, getHaloIcon } from '../icons/glyphs';

export const COLOR_DEFAULT     = '#f59e0b';
export const COLOR_SELECTED    = '#22d3ee';
export const COLOR_MILITARY    = '#ef4444';
export const COLOR_INTERESTING = '#06b6d4';
const COLOR_GROUND             = '#6b7280';

function makeIcon(
  draw: (ctx: CanvasRenderingContext2D, color: string) => void,
  color: string,
): string {
  const [canvas, ctx] = createCanvas();
  draw(ctx, color);
  return canvas.toDataURL('image/png');
}

export interface IconCache {
  planeDefault:     string;
  planeSelected:    string;
  planeMilitary:    string;
  planeInteresting: string;
  groundDefault:    string;
  groundSelected:   string;
  /** Soft cyan glow ring placed behind the selected aircraft billboard. */
  haloIcon:         string;
}

let cachedIcons: IconCache | null = null;

/**
 * Get or create the icon cache containing all billboard texture data URLs.
 * Icons are generated once as PNG data URLs and reused for all aircraft billboards.
 */
export function getIcons(): IconCache {
  if (cachedIcons) return cachedIcons;

  cachedIcons = {
    planeDefault:     makeIcon(drawAirplane,  COLOR_DEFAULT),
    planeSelected:    makeIcon(drawAirplane,  COLOR_SELECTED),
    planeMilitary:    makeIcon(drawAirplane,  COLOR_MILITARY),
    planeInteresting: makeIcon(drawAirplane,  COLOR_INTERESTING),
    groundDefault:    makeIcon(drawGroundDot, COLOR_GROUND),
    groundSelected:   makeIcon(drawGroundDot, COLOR_SELECTED),
    haloIcon:         getHaloIcon(),
  };
  return cachedIcons;
}

/**
 * Select the appropriate icon data URL for an aircraft based on its state.
 *
 * Priority order: selected → on-ground → military → interesting → default.
 *
 * @param icons        - Icon cache from {@link getIcons}
 * @param onGround     - Whether the aircraft is currently on the ground
 * @param isSelected   - Whether this aircraft is currently selected
 * @param isMilitary   - Whether classified as military
 * @param isInteresting - Whether classified as interesting (watched)
 */
export function selectIcon(
  icons: IconCache,
  onGround: boolean,
  isSelected: boolean,
  isMilitary: boolean = false,
  isInteresting: boolean = false,
): string {
  if (isSelected) return onGround ? icons.groundSelected : icons.planeSelected;
  if (onGround)    return icons.groundDefault;
  if (isMilitary)  return icons.planeMilitary;
  if (isInteresting) return icons.planeInteresting;
  return icons.planeDefault;
}
