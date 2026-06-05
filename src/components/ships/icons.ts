/**
 * Canvas-generated billboard textures for ship rendering.
 *
 * Drawing functions come from the shared glyphs module
 * (`src/components/icons/glyphs.ts`) so that ShipLayer and PlaybackLayer
 * always render the same vessel silhouette — changing the glyph in one
 * place updates both live and playback automatically.
 *
 * Colors are imported from `SHIP_TYPE_COLOR` (`src/lib/ships/types.ts`) so
 * globe markers always match the layer-panel legend swatches.
 *
 * Icons are cached (generated once per session) and reused for all ship
 * billboards.
 */

import { SHIP_TYPE_COLOR } from '@/lib/ships/types';
import type { ShipType } from '@/lib/ships/types';
import { createCanvas, drawShip, getHaloIcon } from '../icons/glyphs';

/** Bright cyan used only for the selected-ship highlight. */
const COLOR_SELECTED = '#22d3ee';

function makeIcon(color: string): string {
  const [canvas, ctx] = createCanvas();
  drawShip(ctx, color);
  return canvas.toDataURL('image/png');
}

export interface ShipIconCache {
  defaultIcon: string;
  cargo:       string;
  tanker:      string;
  passenger:   string;
  fishing:     string;
  tug:         string;
  military:    string;
  sailing:     string;
  pleasure:    string;
  hsc:         string;
  selected:    string;
  /** Soft cyan glow ring placed behind the selected ship billboard. */
  haloIcon:    string;
}

let cachedIcons: ShipIconCache | null = null;

/**
 * Select the billboard icon for a vessel based on its classified ship type.
 * Returns the `defaultIcon` (slate/other color) for `'other'` and any
 * unrecognised values.
 */
export function selectShipIconByType(icons: ShipIconCache, shipType: ShipType): string {
  switch (shipType) {
    case 'cargo':     return icons.cargo;
    case 'tanker':    return icons.tanker;
    case 'passenger': return icons.passenger;
    case 'fishing':   return icons.fishing;
    case 'tug':       return icons.tug;
    case 'military':  return icons.military;
    case 'sailing':   return icons.sailing;
    case 'pleasure':  return icons.pleasure;
    case 'hsc':       return icons.hsc;
    default:          return icons.defaultIcon;
  }
}

/**
 * Get or create the ship icon cache containing all billboard texture data URLs.
 * Icons are generated once as PNG data URLs and reused for all ship billboards.
 */
export function getShipIcons(): ShipIconCache {
  if (cachedIcons) return cachedIcons;

  cachedIcons = {
    defaultIcon: makeIcon(SHIP_TYPE_COLOR.other),
    cargo:       makeIcon(SHIP_TYPE_COLOR.cargo),
    tanker:      makeIcon(SHIP_TYPE_COLOR.tanker),
    passenger:   makeIcon(SHIP_TYPE_COLOR.passenger),
    fishing:     makeIcon(SHIP_TYPE_COLOR.fishing),
    tug:         makeIcon(SHIP_TYPE_COLOR.tug),
    military:    makeIcon(SHIP_TYPE_COLOR.military),
    sailing:     makeIcon(SHIP_TYPE_COLOR.sailing),
    pleasure:    makeIcon(SHIP_TYPE_COLOR.pleasure),
    hsc:         makeIcon(SHIP_TYPE_COLOR.hsc),
    selected:    makeIcon(COLOR_SELECTED),
    haloIcon:    getHaloIcon(),
  };
  return cachedIcons;
}
