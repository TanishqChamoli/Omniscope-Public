/**
 * Billboard icons for the Space Launches layer.
 *
 * Each launch renders as a 🚀 centered on a dark disc ringed with its status
 * colour (green Go / amber TBD / cyan In-Flight / gray Success / red Failure).
 * A `selected` variant adds a brighter, thicker outer ring so the inspected
 * launch stands out. Icons are lazily rasterized once onto an HTMLCanvas and
 * cached as PNG data-URLs so Cesium dedupes them into one texture per variant.
 */
import { type LaunchStatusCategory, statusMeta } from '@/lib/launches/types';

const ICON_SIZE = 28;
const ROCKET = '🚀';

/** Render the rocket glyph on a dark disc with a coloured ring. */
function rocketRingCanvas(size: number, ring: string, selected: boolean): string {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const cx = size / 2;
  const cy = size / 2;

  // Selected markers reserve an outer halo ring, so the disc is a touch smaller.
  const r = size / 2 - (selected ? 4 : 2);

  if (selected) {
    // Bright outer halo ring for the inspected launch.
    ctx.beginPath();
    ctx.arc(cx, cy, size / 2 - 1.5, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(248,250,252,0.95)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(15,23,42,0.88)';
  ctx.fill();
  ctx.strokeStyle = ring;
  ctx.lineWidth = selected ? 3 : 2.5;
  ctx.stroke();

  const fontSize = size * 0.46;
  ctx.font = `${fontSize}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(ROCKET, cx, cy);

  return canvas.toDataURL('image/png');
}

type IconCacheKey = `${LaunchStatusCategory}:${'0' | '1'}`;

let cache: Map<IconCacheKey, string> | null = null;

function keyFor(category: LaunchStatusCategory, selected: boolean): IconCacheKey {
  return `${category}:${selected ? '1' : '0'}`;
}

/**
 * Return the billboard icon (PNG data-URL) for a launch status category.
 *
 * Builds + caches icon variants on demand (browser-only — uses the canvas 2D
 * API). The `selected` variant adds a bright halo ring for the inspected launch.
 *
 * @param category - Coarse launch status bucket (drives ring colour)
 * @param selected - Whether to render the emphasised (selected) variant
 */
export function getLaunchIcon(category: LaunchStatusCategory, selected = false): string {
  if (!cache) cache = new Map();
  const key = keyFor(category, selected);
  const hit = cache.get(key);
  if (hit) return hit;
  const icon = rocketRingCanvas(ICON_SIZE, statusMeta(category).color, selected);
  cache.set(key, icon);
  return icon;
}
