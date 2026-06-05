/**
 * Browser-only marker texture generator for static point layers (seaports,
 * military bases, data centers). Produces small, crisp PNG data URLs for Cesium
 * billboards.
 *
 * Five shapes are offered so layers read apart by SHAPE as well as colour:
 *   - {@link getDiscIcon}     — a filled disc + ring (seaports, power plants).
 *   - {@link getDiamondIcon}  — a filled diamond + ring (military bases).
 *   - {@link getTriangleIcon} — a filled triangle + ring (nuclear facilities).
 *   - {@link getSquareIcon}   — a filled rounded square + ring (PeeringDB
 *                               internet-infrastructure facilities).
 *   - {@link getRingIcon}     — a bold ring around a dark core (airports /
 *                               airfields).
 *
 * Textures are cached by `(shape|color|selected)` so the Cesium billboard atlas
 * only ever holds a handful of distinct images regardless of how many thousands
 * of markers reference them — this shared-texture reuse is what keeps a single
 * BillboardCollection cheap at global zoom.
 *
 * This module touches the DOM (`document.createElement('canvas')`), so it is
 * deliberately kept out of the pure/Node-testable `lib` cores.
 */

/** Texture resolution. A power-of-two keeps the GPU atlas packing tidy. */
const ICON_SIZE = 64;
const HALF = ICON_SIZE / 2;

/** Seaport marker accent (matches `--accent-cyan`). */
export const PORT_COLOR = '#22d3ee';
/** Military-base marker accent (matches `--accent-green`). */
export const MILITARY_BASE_COLOR = '#34d399';
/** Nuclear-facility marker accent — radiation-hazard yellow. */
export const NUCLEAR_COLOR = '#fde047';
/** PeeringDB internet-infrastructure (data center) marker accent — indigo. */
export const PEERINGDB_COLOR = '#818cf8';

const cache = new Map<string, string>();

/** Convert `#rrggbb` (or `#rgb`) + alpha into an `rgba()` string. */
function hexToRgba(hex: string, alpha: number): string {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function newCanvasCtx(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = ICON_SIZE;
  canvas.height = ICON_SIZE;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, ICON_SIZE, ICON_SIZE);
  return { canvas, ctx };
}

/** Soft outer glow ring centred on the marker. */
function paintGlow(ctx: CanvasRenderingContext2D, color: string, radius: number): void {
  const glow = ctx.createRadialGradient(HALF, HALF, radius * 0.5, HALF, HALF, radius + 8);
  glow.addColorStop(0, hexToRgba(color, 0));
  glow.addColorStop(0.7, hexToRgba(color, 0.3));
  glow.addColorStop(1, hexToRgba(color, 0));
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(HALF, HALF, radius + 8, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * Get (or build and cache) a filled-disc marker texture.
 *
 * @param color    - Fill/ring accent colour (CSS hex string).
 * @param selected - When true, a brighter, larger, thicker-ringed variant.
 * @returns PNG data URL suitable for a Cesium `Billboard.image`.
 */
export function getDiscIcon(color: string, selected = false): string {
  const key = `disc|${color}|${selected ? 'sel' : 'def'}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const { canvas, ctx } = newCanvasCtx();
  const radius = selected ? 13 : 10;

  paintGlow(ctx, color, radius);

  // Dark core so the bright ring/fill pop against busy basemaps.
  ctx.beginPath();
  ctx.arc(HALF, HALF, radius, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(9, 13, 18, 0.9)';
  ctx.fill();

  // Filled accent disc.
  ctx.beginPath();
  ctx.arc(HALF, HALF, radius - 3, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();

  // Outer ring.
  ctx.lineWidth = selected ? 3 : 2;
  ctx.strokeStyle = selected ? '#ffffff' : color;
  ctx.beginPath();
  ctx.arc(HALF, HALF, radius - (selected ? 1.5 : 1), 0, Math.PI * 2);
  ctx.stroke();

  const url = canvas.toDataURL('image/png');
  cache.set(key, url);
  return url;
}

/**
 * Get (or build and cache) a filled-triangle marker texture (point-up). The
 * triangle reads as a hazard/warning glyph, used for the Nuclear Facilities
 * layer so it stands apart from the disc (ports) and diamond (military bases).
 *
 * @param color    - Fill/ring accent colour (CSS hex string).
 * @param selected - When true, a brighter, larger, thicker-ringed variant.
 * @returns PNG data URL suitable for a Cesium `Billboard.image`.
 */
export function getTriangleIcon(color: string, selected = false): string {
  const key = `triangle|${color}|${selected ? 'sel' : 'def'}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const { canvas, ctx } = newCanvasCtx();
  const r = selected ? 15 : 12;

  paintGlow(ctx, color, r);

  // Point-up isosceles triangle, visually centred on the marker anchor.
  const triangle = (size: number) => {
    const top = HALF - size;
    const bottom = HALF + size * 0.78;
    const half = size * 0.92;
    ctx.beginPath();
    ctx.moveTo(HALF, top);
    ctx.lineTo(HALF + half, bottom);
    ctx.lineTo(HALF - half, bottom);
    ctx.closePath();
  };

  // Dark core.
  triangle(r);
  ctx.fillStyle = 'rgba(9, 13, 18, 0.9)';
  ctx.fill();

  // Filled accent triangle.
  triangle(r - 3);
  ctx.fillStyle = color;
  ctx.fill();

  // Outer ring.
  triangle(r - (selected ? 1.5 : 1));
  ctx.lineWidth = selected ? 3 : 2;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = selected ? '#ffffff' : color;
  ctx.stroke();

  const url = canvas.toDataURL('image/png');
  cache.set(key, url);
  return url;
}

/**
 * Get (or build and cache) a filled-diamond marker texture.
 *
 * @param color    - Fill/ring accent colour (CSS hex string).
 * @param selected - When true, a brighter, larger, thicker-ringed variant.
 * @returns PNG data URL suitable for a Cesium `Billboard.image`.
 */
export function getDiamondIcon(color: string, selected = false): string {
  const key = `diamond|${color}|${selected ? 'sel' : 'def'}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const { canvas, ctx } = newCanvasCtx();
  const r = selected ? 14 : 11;

  paintGlow(ctx, color, r);

  const diamond = (size: number) => {
    ctx.beginPath();
    ctx.moveTo(HALF, HALF - size);
    ctx.lineTo(HALF + size, HALF);
    ctx.lineTo(HALF, HALF + size);
    ctx.lineTo(HALF - size, HALF);
    ctx.closePath();
  };

  // Dark core.
  diamond(r);
  ctx.fillStyle = 'rgba(9, 13, 18, 0.9)';
  ctx.fill();

  // Filled accent diamond.
  diamond(r - 3);
  ctx.fillStyle = color;
  ctx.fill();

  // Outer ring.
  diamond(r - (selected ? 1.5 : 1));
  ctx.lineWidth = selected ? 3 : 2;
  ctx.strokeStyle = selected ? '#ffffff' : color;
  ctx.stroke();

  const url = canvas.toDataURL('image/png');
  cache.set(key, url);
  return url;
}

/**
 * Get (or build and cache) a ring (annulus) marker texture — a bold accent ring
 * around a dark core. The ring reads as an airfield / runway-circle glyph, used
 * for the Airports layer so it stands apart from the disc (ports / power
 * plants), diamond (military bases), triangle (nuclear) and square (PeeringDB).
 *
 * @param color    - Ring accent colour (CSS hex string).
 * @param selected - When true, a brighter, larger, thicker-ringed variant.
 * @returns PNG data URL suitable for a Cesium `Billboard.image`.
 */
export function getRingIcon(color: string, selected = false): string {
  const key = `ring|${color}|${selected ? 'sel' : 'def'}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const { canvas, ctx } = newCanvasCtx();
  const radius = selected ? 13 : 10;

  paintGlow(ctx, color, radius);

  // Dark backing disc so the ring reads against busy basemaps.
  ctx.beginPath();
  ctx.arc(HALF, HALF, radius, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(9, 13, 18, 0.9)';
  ctx.fill();

  // Bold accent ring (a thick stroke leaves a dark centre hole).
  ctx.beginPath();
  ctx.arc(HALF, HALF, radius - 3, 0, Math.PI * 2);
  ctx.lineWidth = selected ? 5 : 4;
  ctx.strokeStyle = color;
  ctx.stroke();

  // Bright thin outer rim when selected.
  if (selected) {
    ctx.beginPath();
    ctx.arc(HALF, HALF, radius - 0.5, 0, Math.PI * 2);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }

  const url = canvas.toDataURL('image/png');
  cache.set(key, url);
  return url;
}

/**
 * Get (or build and cache) a rounded-square marker texture — a filled square that
 * reads as a server/rack/data-center glyph, used for the PeeringDB
 * internet-infrastructure layer so it stands apart from the disc (ports),
 * diamond (military bases) and triangle (nuclear facilities).
 *
 * @param color    - Fill/ring accent colour (CSS hex string).
 * @param selected - When true, a brighter, larger, thicker-ringed variant.
 * @returns PNG data URL suitable for a Cesium `Billboard.image`.
 */
export function getSquareIcon(color: string, selected = false): string {
  const key = `square|${color}|${selected ? 'sel' : 'def'}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const { canvas, ctx } = newCanvasCtx();
  const r = selected ? 13 : 10;
  const radius = 3; // corner radius

  paintGlow(ctx, color, r);

  const square = (size: number) => {
    const x = HALF - size;
    const y = HALF - size;
    const side = size * 2;
    ctx.beginPath();
    ctx.roundRect(x, y, side, side, radius);
  };

  // Dark core.
  square(r);
  ctx.fillStyle = 'rgba(9, 13, 18, 0.9)';
  ctx.fill();

  // Filled accent square.
  square(r - 3);
  ctx.fillStyle = color;
  ctx.fill();

  // Outer ring.
  square(r - (selected ? 1.5 : 1));
  ctx.lineWidth = selected ? 3 : 2;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = selected ? '#ffffff' : color;
  ctx.stroke();

  const url = canvas.toDataURL('image/png');
  cache.set(key, url);
  return url;
}
