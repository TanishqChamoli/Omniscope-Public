/**
 * Browser-only cluster marker texture generator.
 *
 * Produces a Palantir-styled "count badge" PNG data URL for a cluster billboard:
 * a soft outer glow, a dark disc, a coloured ring, and the (abbreviated) member
 * count baked into the centre. Textures are cached so the Cesium billboard
 * atlas only ever holds a handful of distinct images even as counts churn —
 * {@link formatClusterCount} bounds the label set and the radius is bucketed
 * into a few size tiers.
 *
 * This module touches the DOM (`document.createElement('canvas')`) and so is
 * deliberately kept out of {@link ./grid}, which stays pure/Node-testable.
 */

import { formatClusterCount } from './grid';

/** Texture resolution — matches the entity glyphs in `components/icons/glyphs`. */
const ICON_SIZE = 96;
const HALF = ICON_SIZE / 2;

/** Default accent colours per layer (CSS colour strings). */
export const CLUSTER_COLOR_FLIGHT = '#fbbf24'; // amber-400
export const CLUSTER_COLOR_SHIP = '#38bdf8'; // sky-400

const cache = new Map<string, string>();

/**
 * Bucket a member count into a disc-radius tier so visually larger clusters
 * read as "more", while keeping the distinct-texture count tiny.
 */
function radiusForCount(count: number): number {
  if (count < 10) return 26;
  if (count < 100) return 31;
  if (count < 1000) return 36;
  return 42;
}

/** Pick a bold pixel font size that fits `chars` glyphs inside `radius`. */
function fontSizeFor(chars: number, radius: number): number {
  // Usable inner width ≈ 1.7·r; divide across characters with a min/max clamp.
  const perChar = (radius * 1.7) / Math.max(2, chars);
  return Math.max(18, Math.min(34, Math.round(perChar * 1.6)));
}

/**
 * Get (or build and cache) a cluster marker texture.
 *
 * @param count - Number of entities merged into the cluster (`>= 2`).
 * @param color - Ring/glow accent colour (defaults to amber); pass the
 *                layer colour so flights and ships read differently.
 * @returns PNG data URL suitable for a Cesium `Billboard.image`.
 */
export function getClusterIcon(count: number, color: string = CLUSTER_COLOR_FLIGHT): string {
  const label = formatClusterCount(count);
  const radius = radiusForCount(count);
  const key = `${color}|${label}|${radius}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const canvas = document.createElement('canvas');
  canvas.width = ICON_SIZE;
  canvas.height = ICON_SIZE;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, ICON_SIZE, ICON_SIZE);

  // Soft outer glow ring (radial gradient peaking just outside the disc).
  const glow = ctx.createRadialGradient(HALF, HALF, radius * 0.6, HALF, HALF, radius + 10);
  glow.addColorStop(0, hexToRgba(color, 0));
  glow.addColorStop(0.7, hexToRgba(color, 0.35));
  glow.addColorStop(1, hexToRgba(color, 0));
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(HALF, HALF, radius + 10, 0, Math.PI * 2);
  ctx.fill();

  // Dark disc body (Palantir charcoal, slightly translucent).
  ctx.beginPath();
  ctx.arc(HALF, HALF, radius, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(9, 13, 18, 0.88)';
  ctx.fill();

  // Coloured ring.
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = color;
  ctx.beginPath();
  ctx.arc(HALF, HALF, radius - 1.75, 0, Math.PI * 2);
  ctx.stroke();

  // Count label, baked dead-centre.
  const fontPx = fontSizeFor(label.length, radius);
  ctx.fillStyle = '#f8fafc'; // slate-50
  ctx.font = `600 ${fontPx}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // Subtle shadow for legibility against busy basemaps.
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 3;
  ctx.fillText(label, HALF, HALF + 1);

  const url = canvas.toDataURL('image/png');
  cache.set(key, url);
  return url;
}

/** Convert `#rrggbb` (or `#rgb`) + alpha into an `rgba()` string. */
function hexToRgba(hex: string, alpha: number): string {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
