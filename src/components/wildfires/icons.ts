/**
 * Emoji billboard textures + FRP-intensity tiering for wildfire markers.
 *
 * Wildfires are rendered as the 🔥 emoji rasterized onto a canvas and used as a
 * Cesium billboard `image`. Fire Radiative Power (FRP, kW) maps to one of four
 * severity tiers; each tier has a distinct emoji size and billboard alpha, and
 * the most severe tier adds a subtle red glow baked into its texture:
 *
 * - `low`      FRP < 10      → 18px, alpha 0.70
 * - `moderate` 10 ≤ FRP <100 → 24px, alpha 0.85
 * - `high`     100 ≤ FRP<500 → 30px, alpha 1.00
 * - `extreme`  FRP ≥ 500     → 36px, alpha 1.00 + red glow halo
 *
 * The pure {@link selectFireTier} mapping is kept free of Cesium so it can be
 * unit-tested in isolation. The canvas rasterization ({@link getWildfireIcons})
 * is browser-only and lazily cached at first use — there can be thousands of
 * fires, so all billboards in a tier share one cached texture.
 */

const FIRE_EMOJI = '🔥';

/** Severity tier derived from a fire's FRP (Fire Radiative Power, kW). */
export type FireTier = 'low' | 'moderate' | 'high' | 'extreme';

/** Visual parameters for a fire severity tier. */
export interface FireTierStyle {
  /** Tier identifier (also the key into {@link WildfireIconCache}). */
  tier: FireTier;
  /** Emoji canvas pixel size for this tier. */
  size: number;
  /** Billboard alpha applied via Cesium `color`, 0–1. */
  alpha: number;
  /** Whether this tier renders a red glow halo behind the emoji. */
  glow: boolean;
}

const TIER_LOW: Readonly<FireTierStyle> = { tier: 'low', size: 18, alpha: 0.7, glow: false };
const TIER_MODERATE: Readonly<FireTierStyle> = { tier: 'moderate', size: 24, alpha: 0.85, glow: false };
const TIER_HIGH: Readonly<FireTierStyle> = { tier: 'high', size: 30, alpha: 1.0, glow: false };
const TIER_EXTREME: Readonly<FireTierStyle> = { tier: 'extreme', size: 36, alpha: 1.0, glow: true };

/** FRP (kW) thresholds separating the severity tiers. */
export const FRP_MODERATE_MIN = 10;
export const FRP_HIGH_MIN = 100;
export const FRP_EXTREME_MIN = 500;

/**
 * Map a fire's FRP (kW) to its severity tier style.
 *
 * Pure and deterministic (no Cesium, no canvas) so it is unit-testable. Values
 * below {@link FRP_MODERATE_MIN} (including 0 / negatives / NaN) fall back to the
 * `low` tier.
 *
 * @param frp - Fire Radiative Power in kilowatts.
 * @returns The tier style (emoji size + billboard alpha + glow flag).
 */
export function selectFireTier(frp: number): FireTierStyle {
  if (frp >= FRP_EXTREME_MIN) return TIER_EXTREME;
  if (frp >= FRP_HIGH_MIN) return TIER_HIGH;
  if (frp >= FRP_MODERATE_MIN) return TIER_MODERATE;
  return TIER_LOW;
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

/**
 * Render an emoji over a soft radial red glow halo.
 *
 * Used for the `extreme` tier. The emoji is drawn slightly smaller (~78% of
 * `size`) than {@link emojiToCanvas} so the glow remains visible around its edges.
 *
 * @param emoji - The emoji character to draw.
 * @param size - Canvas width/height in pixels.
 * @param glow - CSS color for the halo's center (fades to transparent).
 */
function emojiToCanvasWithGlow(emoji: string, size: number, glow: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const center = size / 2;
  const gradient = ctx.createRadialGradient(center, center, size * 0.12, center, center, center);
  gradient.addColorStop(0, glow);
  gradient.addColorStop(1, 'rgba(255, 80, 0, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);

  ctx.font = `${size * 0.78}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(emoji, center, center);
  return canvas;
}

/** Cached PNG data-URL billboard images, one per severity tier. */
export interface WildfireIconCache {
  low: string;
  moderate: string;
  high: string;
  extreme: string;
}

let cachedIcons: WildfireIconCache | null = null;

/**
 * Get or lazily build the wildfire emoji billboard images (PNG data URLs).
 *
 * Generated once and cached; reused across every fire billboard so Cesium dedupes
 * them into a single texture per tier — essential when rendering thousands of
 * fires. Browser-only — calls into the canvas 2D API.
 */
export function getWildfireIcons(): WildfireIconCache {
  if (cachedIcons) return cachedIcons;

  cachedIcons = {
    low: emojiToCanvas(FIRE_EMOJI, TIER_LOW.size).toDataURL('image/png'),
    moderate: emojiToCanvas(FIRE_EMOJI, TIER_MODERATE.size).toDataURL('image/png'),
    high: emojiToCanvas(FIRE_EMOJI, TIER_HIGH.size).toDataURL('image/png'),
    extreme: emojiToCanvasWithGlow(FIRE_EMOJI, TIER_EXTREME.size, 'rgba(255, 80, 0, 0.55)').toDataURL(
      'image/png',
    ),
  };
  return cachedIcons;
}

/**
 * Select the billboard image (data URL) for a severity tier.
 *
 * @param icons - The icon cache from {@link getWildfireIcons}.
 * @param tier - The severity tier identifier.
 */
export function fireImageForTier(icons: WildfireIconCache, tier: FireTier): string {
  return icons[tier];
}
