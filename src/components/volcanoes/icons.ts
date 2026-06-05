/**
 * Emoji billboard textures + styling logic for volcano markers.
 *
 * Volcanoes are rendered as the 🌋 emoji rasterized onto a canvas and used as a
 * Cesium billboard `image`. Three size tiers map to activity status; status also
 * drives a billboard color tint/alpha (applied by the layer):
 *
 * - `erupting` — large (36px) + slight red tint for alarm emphasis
 * - `unrest`   — medium (28px), no tint
 * - `quiet`    — small (22px), faded (lower alpha) for historical/background
 *
 * The pure {@link volcanoBillboardStyle} mapping is kept free of Cesium so it can
 * be unit-tested in isolation. The canvas rasterization ({@link getVolcanoIcons})
 * is browser-only and lazily cached at first use.
 */

import type { VolcanoStatus } from '@/lib/volcanoes/types';

const VOLCANO_EMOJI = '🌋';

/** Canvas pixel size per status — larger = more prominent. */
const SIZE_ERUPTING = 36;
const SIZE_UNREST = 28;
const SIZE_QUIET = 22;

/**
 * Billboard color multiply tint + alpha for a volcano, expressed as 0–1 float
 * channels (matching the Cesium `Color` constructor argument order).
 */
export interface VolcanoBillboardStyle {
  /** Red channel multiplier, 0–1. */
  red: number;
  /** Green channel multiplier, 0–1. */
  green: number;
  /** Blue channel multiplier, 0–1. */
  blue: number;
  /** Billboard alpha, 0–1. */
  alpha: number;
}

/** Erupting: slight red tint at full opacity for alarm emphasis. */
const STYLE_ERUPTING: Readonly<VolcanoBillboardStyle> = { red: 1.0, green: 0.7, blue: 0.7, alpha: 1.0 };
/** Unrest: untinted, full opacity. */
const STYLE_UNREST: Readonly<VolcanoBillboardStyle> = { red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0 };
/** Quiet/historical: untinted but faded. */
const STYLE_QUIET: Readonly<VolcanoBillboardStyle> = { red: 1.0, green: 1.0, blue: 1.0, alpha: 0.6 };

/**
 * Map a volcano status to its billboard color tint + alpha.
 *
 * Pure and deterministic (no Cesium, no canvas) so it is unit-testable.
 *
 * @param status - Volcano activity status.
 * @returns The RGBA multiply tint (0–1 channels) the layer applies via `Color`.
 */
export function volcanoBillboardStyle(status: VolcanoStatus): VolcanoBillboardStyle {
  switch (status) {
    case 'erupting':
      return STYLE_ERUPTING;
    case 'unrest':
      return STYLE_UNREST;
    case 'quiet':
      return STYLE_QUIET;
  }
}

/**
 * Render an emoji centered on a transparent square canvas.
 *
 * The font stack covers macOS (Apple Color Emoji), Windows (Segoe UI Emoji) and
 * Linux/Chrome (Noto Color Emoji) so the colored glyph renders cross-browser.
 *
 * @param emoji - The emoji character to draw.
 * @param size - Canvas width/height in pixels.
 * @returns A canvas with the emoji rasterized at ~85% of `size`.
 */
function emojiToCanvas(emoji: string, size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.font = `${size * 0.85}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(emoji, size / 2, size / 2);
  return canvas;
}

/** Cached PNG data-URL billboard images, one per status tier. */
export interface VolcanoIconCache {
  erupting: string;
  unrest: string;
  quiet: string;
}

let cachedIcons: VolcanoIconCache | null = null;

/**
 * Get or lazily build the volcano emoji billboard images (PNG data URLs).
 *
 * Generated once and cached; reused across every volcano billboard so Cesium
 * dedupes them into a single texture per status tier. Browser-only — calls into
 * the canvas 2D API.
 */
export function getVolcanoIcons(): VolcanoIconCache {
  if (cachedIcons) return cachedIcons;

  cachedIcons = {
    erupting: emojiToCanvas(VOLCANO_EMOJI, SIZE_ERUPTING).toDataURL('image/png'),
    unrest: emojiToCanvas(VOLCANO_EMOJI, SIZE_UNREST).toDataURL('image/png'),
    quiet: emojiToCanvas(VOLCANO_EMOJI, SIZE_QUIET).toDataURL('image/png'),
  };
  return cachedIcons;
}

/**
 * Select the billboard image (data URL) for a volcano's status.
 *
 * @param icons - The icon cache from {@link getVolcanoIcons}.
 * @param status - Volcano activity status.
 */
export function selectVolcanoImage(icons: VolcanoIconCache, status: VolcanoStatus): string {
  switch (status) {
    case 'erupting':
      return icons.erupting;
    case 'unrest':
      return icons.unrest;
    case 'quiet':
      return icons.quiet;
  }
}
