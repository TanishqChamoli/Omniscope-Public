/**
 * Billboard icons for the EONET natural-events layer.
 *
 * Each category renders as an emoji centered on a dark disc ringed with the
 * category's accent color (see EONET_CATEGORIES). Icons are lazily rasterized
 * once onto an HTMLCanvas and cached as PNG data-URLs so Cesium dedupes them
 * into a single texture per category.
 */
import { EONET_CATEGORIES, DEFAULT_CATEGORY_META, categoryMeta } from '@/lib/eonet/types';

/** Render an emoji centered on a dark disc with a colored ring. */
function emojiRingCanvas(size: number, emoji: string, ring: string): string {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const r = size / 2 - 2;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(15,23,42,0.88)';
  ctx.fill();
  ctx.strokeStyle = ring;
  ctx.lineWidth = 2.5;
  ctx.stroke();

  const fontSize = size * 0.5;
  ctx.font = `${fontSize}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(emoji, size / 2, size / 2);

  return canvas.toDataURL('image/png');
}

const ICON_SIZE = 26;

let cache: Map<string, string> | null = null;

function buildCache(): Map<string, string> {
  const map = new Map<string, string>();
  for (const cat of EONET_CATEGORIES) {
    map.set(cat.id, emojiRingCanvas(ICON_SIZE, cat.emoji, cat.color));
  }
  map.set(DEFAULT_CATEGORY_META.id, emojiRingCanvas(ICON_SIZE, DEFAULT_CATEGORY_META.emoji, DEFAULT_CATEGORY_META.color));
  return map;
}

/**
 * Return the billboard icon (PNG data-URL) for an EONET category id.
 *
 * Builds the full icon set on first call (browser-only — uses the canvas 2D
 * API). Unknown categories fall back to the neutral default icon.
 *
 * @param categoryId - EONET category id (e.g. "severeStorms")
 */
export function getEonetIcon(categoryId: string): string {
  if (!cache) cache = buildCache();
  return cache.get(categoryId) ?? cache.get(DEFAULT_CATEGORY_META.id) ?? emojiRingCanvas(ICON_SIZE, categoryMeta(categoryId).emoji, categoryMeta(categoryId).color);
}
