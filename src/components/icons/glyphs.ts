/**
 * Shared canvas glyph primitives for Cesium billboard textures.
 *
 * Both the flight and ship icon caches draw from this module so that live
 * layers (FlightLayer, ShipLayer) and PlaybackLayer always render the same
 * shapes — changing a glyph here updates everywhere simultaneously.
 *
 * Shape design rationale:
 *  - Airplane: narrow fuselage + wide swept-back wings → instantly reads as a
 *    cross / plus shape; the horizontal wing span is the key identifier.
 *  - Ship: elongated teardrop hull, pointed bow at top, flat stern at bottom →
 *    tall and narrow with NO horizontal wingspan; clearly not an airplane.
 *  Both icons point "up" (north); billboard rotation handles heading/course.
 *
 * Resolution: all glyphs render at 64×64 px (up from 32×32) for crisp
 * display on HiDPI/Retina screens and when viewed through MSAA at
 * scene.msaaSamples > 1. All draw coordinates are the 32-px originals × 2.
 */

export const ICON_SIZE = 64;
export const HALF = ICON_SIZE / 2;

export function createCanvas(): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = ICON_SIZE;
  canvas.height = ICON_SIZE;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

/**
 * Top-down airplane silhouette for aircraft billboards.
 *
 * Renders a recognisable top-down aircraft shape:
 *  - Narrow fuselage running nose (top) to tail (bottom)
 *  - Wide swept-back main wings spanning nearly the full canvas width
 *  - Small delta tail fins
 *
 * The wide wingspan gives the icon a distinctive cross/T footprint that is
 * immediately distinguishable from the ship's narrow elongated hull.
 *
 * @param ctx   - 2D context of a 64×64 canvas
 * @param color - CSS colour string for the fill
 */
export function drawAirplane(ctx: CanvasRenderingContext2D, color: string): void {
  ctx.clearRect(0, 0, ICON_SIZE, ICON_SIZE);
  ctx.fillStyle = color;
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 1.6;

  // Fuselage — narrow vertical body, nose at top, tail at bottom
  ctx.beginPath();
  ctx.moveTo(32, 6);      // nose tip
  ctx.lineTo(36, 16);     // right nose shoulder
  ctx.lineTo(37, 48);     // right tail join
  ctx.lineTo(32, 58);     // tail tip
  ctx.lineTo(27, 48);     // left tail join
  ctx.lineTo(28, 16);     // left nose shoulder
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Main wings — wide, sweep back from ~1/3 height; span almost full width
  ctx.beginPath();
  ctx.moveTo(34, 22);     // right wing root leading edge
  ctx.lineTo(60, 38);     // right wingtip leading
  ctx.lineTo(56, 44);     // right wingtip trailing
  ctx.lineTo(37, 34);     // right wing root trailing
  ctx.lineTo(27, 34);     // left wing root trailing
  ctx.lineTo(8, 44);      // left wingtip trailing
  ctx.lineTo(4, 38);      // left wingtip leading
  ctx.lineTo(30, 22);     // left wing root leading edge
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Tail fins — small delta fins near the tail
  ctx.beginPath();
  ctx.moveTo(32, 44);     // center root
  ctx.lineTo(42, 52);     // right fin tip
  ctx.lineTo(39, 56);     // right fin trailing
  ctx.lineTo(32, 51);     // center notch
  ctx.lineTo(25, 56);     // left fin trailing
  ctx.lineTo(22, 52);     // left fin tip
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
}

/**
 * Top-down ship/vessel hull silhouette for ship billboards.
 *
 * Renders a recognisable top-down vessel shape:
 *  - Pointed bow at the top
 *  - Widest beam at roughly mid-ship
 *  - Slightly squared-off stern at the bottom
 *  - Small superstructure block near the centre to reinforce the "vessel" read
 *
 * The narrow, elongated teardrop profile has NO horizontal protrusions, making
 * it immediately distinguishable from the airplane's wide wingspan cross.
 *
 * @param ctx   - 2D context of a 64×64 canvas
 * @param color - CSS colour string for the fill
 */
export function drawShip(ctx: CanvasRenderingContext2D, color: string): void {
  ctx.clearRect(0, 0, ICON_SIZE, ICON_SIZE);
  ctx.fillStyle = color;
  ctx.strokeStyle = 'rgba(0,0,0,0.4)';
  ctx.lineWidth = 1.6;

  // Hull — elongated teardrop: pointed bow (top), max beam at mid-ship, flat stern
  ctx.beginPath();
  ctx.moveTo(32, 4);    // bow tip
  ctx.lineTo(40, 14);   // right bow shoulder
  ctx.lineTo(44, 28);   // right max beam
  ctx.lineTo(42, 42);   // right amidships aft
  ctx.lineTo(38, 54);   // right stern quarter
  ctx.lineTo(36, 60);   // right stern corner
  ctx.lineTo(28, 60);   // left stern corner
  ctx.lineTo(26, 54);   // left stern quarter
  ctx.lineTo(22, 42);   // left amidships aft
  ctx.lineTo(20, 28);   // left max beam
  ctx.lineTo(24, 14);   // left bow shoulder
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Superstructure/bridge — small block slightly forward of centre
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.fillRect(29, 26, 6, 10);
}

/**
 * Small filled-circle icon for on-ground aircraft (no meaningful heading).
 *
 * @param ctx   - 2D context of a 64×64 canvas
 * @param color - CSS colour string for the fill
 */
export function drawGroundDot(ctx: CanvasRenderingContext2D, color: string): void {
  ctx.clearRect(0, 0, ICON_SIZE, ICON_SIZE);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(HALF, HALF, 10, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(0, 0, 0, 0.4)';
  ctx.lineWidth = 2;
  ctx.stroke();
}

// ---------------------------------------------------------------------------
// Selection halo — lazy singleton

let haloIconCache: string | null = null;

/**
 * Render a soft radial glow ring for the selection halo billboard.
 *
 * The ring is drawn as a radial gradient on a 64×64 canvas: transparent
 * center fading out to a cyan peak ring at ~85% of the canvas radius, then
 * fading back to transparent at the edge. When placed in a separate
 * BillboardCollection that renders behind the main markers, and scaled ~1.2×,
 * this creates a clean selection indicator that clearly encircles the marker
 * without obscuring it.
 *
 * @returns PNG data URL of the halo texture.
 */
export function createSelectionHaloIcon(): string {
  const canvas = document.createElement('canvas');
  canvas.width = ICON_SIZE;
  canvas.height = ICON_SIZE;
  const ctx = canvas.getContext('2d')!;

  const cx = HALF;
  const cy = HALF;
  const r = HALF - 2;

  // Radial gradient: transparent center → cyan ring peak at ~85% → transparent edge
  const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  gradient.addColorStop(0.00, 'rgba(34, 211, 238, 0.00)');
  gradient.addColorStop(0.55, 'rgba(34, 211, 238, 0.00)');
  gradient.addColorStop(0.72, 'rgba(34, 211, 238, 0.18)');
  gradient.addColorStop(0.85, 'rgba(34, 211, 238, 0.42)');
  gradient.addColorStop(0.93, 'rgba(34, 211, 238, 0.28)');
  gradient.addColorStop(1.00, 'rgba(34, 211, 238, 0.00)');

  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();

  return canvas.toDataURL('image/png');
}

/**
 * Get or create the cached selection halo texture (lazy singleton).
 *
 * Both FlightLayer and ShipLayer share the same halo icon since they both use
 * cyan (#22d3ee) as the selection accent color.
 */
export function getHaloIcon(): string {
  if (!haloIconCache) haloIconCache = createSelectionHaloIcon();
  return haloIconCache;
}

// ---------------------------------------------------------------------------
// Colored emphasis halo — used by the intelligence highlight overlays
// (emergency-squawks, surveillance-aircraft).

const glowHaloCache = new Map<string, string>();

/**
 * Render a soft radial glow ring in an arbitrary RGB colour for the
 * intelligence highlight overlays (emergency / surveillance).
 *
 * Visually identical in construction to {@link createSelectionHaloIcon} (a
 * transparent-centre ring peaking near the edge) but parameterised by colour
 * and with a brighter peak so the highlight reads clearly against bright
 * aircraft billboards. The transparent centre is intentional: it keeps the
 * underlying flight billboard pickable through the ring so the existing flight
 * inspector still opens on click.
 *
 * Results are cached per colour so repeated calls for the same accent reuse a
 * single PNG data URL.
 *
 * @param r - Red channel, 0–255
 * @param g - Green channel, 0–255
 * @param b - Blue channel, 0–255
 * @returns PNG data URL of the coloured halo texture.
 */
export function getGlowHaloIcon(r: number, g: number, b: number): string {
  const key = `${r},${g},${b}`;
  const cached = glowHaloCache.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = ICON_SIZE;
  canvas.height = ICON_SIZE;
  const ctx = canvas.getContext('2d')!;

  const cx = HALF;
  const cy = HALF;
  const radius = HALF - 2;
  const rgb = `${r}, ${g}, ${b}`;

  const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
  gradient.addColorStop(0.0, `rgba(${rgb}, 0.0)`);
  gradient.addColorStop(0.5, `rgba(${rgb}, 0.0)`);
  gradient.addColorStop(0.68, `rgba(${rgb}, 0.35)`);
  gradient.addColorStop(0.85, `rgba(${rgb}, 0.6)`);
  gradient.addColorStop(0.93, `rgba(${rgb}, 0.4)`);
  gradient.addColorStop(1.0, `rgba(${rgb}, 0.0)`);

  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();

  const url = canvas.toDataURL('image/png');
  glowHaloCache.set(key, url);
  return url;
}
