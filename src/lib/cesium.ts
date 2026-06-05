import {
  Ion,
  createWorldTerrainAsync,
  IonImageryProvider,
  ImageryLayer,
  Cesium3DTileset,
  type Viewer as CesiumViewer,
} from 'cesium';

const token = import.meta.env.VITE_CESIUM_ION_TOKEN;

export const hasCesiumToken = Boolean(token && token !== 'your_cesium_ion_token_here');

if (hasCesiumToken) {
  Ion.defaultAccessToken = token;

  if (import.meta.env.DEV) {
    const masked = `${token.slice(0, 4)}...${'*'.repeat(8)}...${token.slice(-4)}`;
    console.info(`[Omniscope] Cesium Ion token loaded: ${masked}`);
  }
}

/**
 * Distance threshold (metres) below which depth testing is **disabled** for
 * surface markers (billboards, points, labels placed on or near the Earth's
 * surface).
 *
 * Cesium semantics for `disableDepthTestDistance`:
 *  - `Number.POSITIVE_INFINITY` → depth test NEVER runs → marker always draws
 *    on top, even through the Earth from the far side. **NEVER use this for
 *    surface markers** — it is the root cause of the "see-through-earth" bug.
 *  - `0` → depth test ALWAYS runs → correct occlusion but near-camera markers
 *    can clip into terrain/3D-tile geometry and disappear.
 *  - This value (1 500 km) → depth test disabled when camera is < 1 500 km
 *    from the marker (marker floats above terrain), re-enabled when camera is
 *    farther (marker is correctly occluded by the globe's bulk).
 *
 * Why 1 500 km works:
 *  - Camera zoomed into a city/port: typically < 200 km → depth test off,
 *    marker visible through terrain micro-geometry. ✓
 *  - Marker on the far side of the globe: camera distance > 7 000 km →
 *    depth test on, globe occludes the marker. ✓
 *  - Earth radius ≈ 6 371 km; far-side objects are always > 6 000 km from the
 *    camera regardless of viewpoint, well above this threshold.
 *
 * Applies to: quakes, volcanoes, wildfires, ships, events, flights, playback
 * flight/ship billboards and labels.
 * Does NOT apply to orbital objects (satellites) — use `0` for those so the
 * globe always occludes them when they pass behind the Earth.
 */
export const SURFACE_DEPTH_TEST_DISTANCE_M = 1_500_000;

/** Default imagery asset ID — Bing Maps Aerial with Labels */
const DEFAULT_IMAGERY_ASSET_ID = 3;

/** Bing Maps Aerial WITHOUT place-name labels (Ion asset 2) */
export const IMAGERY_ASSET_ID_NO_LABELS = 2;

/** Configured imagery asset ID from env, defaulting to Bing Aerial */
export const imageryAssetId: number = (() => {
  const envId = import.meta.env.VITE_DEFAULT_IMAGERY_ASSET_ID;
  if (envId) {
    const parsed = Number(envId);
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
    console.warn(
      `[Omniscope] Invalid VITE_DEFAULT_IMAGERY_ASSET_ID="${envId}". Falling back to ${DEFAULT_IMAGERY_ASSET_ID}.`
    );
  }
  return DEFAULT_IMAGERY_ASSET_ID;
})();

/** Google Photorealistic 3D Tiles asset ID on Cesium Ion */
export const PHOTOREAL_3D_TILES_ASSET_ID = 2275207;

/**
 * Create the Cesium World Terrain provider (real elevation mesh).
 *
 * By default this returns a plain elevation provider — mountains have height
 * but the surface is shaded uniformly (no dramatic terminator shadows).
 *
 * @param dramatic - When `true`, requests vertex normals + a water mask so the
 *   terrain casts day/night shadows and oceans render reflectively. This is the
 *   "dramatic" look and is only meaningful when scene lighting is also enabled.
 *   Defaults to `false` (plain elevation).
 * @returns The terrain provider, or `undefined` if no Ion token / load failed.
 */
export async function getTerrainProvider(dramatic = false) {
  if (!hasCesiumToken) return undefined;

  try {
    return await createWorldTerrainAsync(
      dramatic ? { requestVertexNormals: true, requestWaterMask: true } : undefined
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('401') || msg.includes('unauthorized')) {
      console.error(
        '[Omniscope] Cesium Ion token is invalid or expired. Get a new one at https://ion.cesium.com/tokens'
      );
    } else {
      console.warn('[Omniscope] Failed to load Cesium World Terrain. Using ellipsoid.');
    }
    return undefined;
  }
}

/**
 * Create the premium imagery provider.
 *
 * @param withLabels - When `true`, loads the labeled basemap (Bing Aerial with
 *   Labels, Ion asset 3). When `false` (default), loads the label-free aerial
 *   (Bing Aerial, Ion asset 2) — city/country names are omitted.
 */
export async function getImageryProvider(withLabels = false) {
  if (!hasCesiumToken) return undefined;

  const assetId = withLabels ? imageryAssetId : IMAGERY_ASSET_ID_NO_LABELS;

  try {
    return await IonImageryProvider.fromAssetId(assetId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('401') || msg.includes('unauthorized')) {
      console.error('[Omniscope] Imagery load failed — token may be invalid.');
    } else {
      console.warn('[Omniscope] Failed to load Ion imagery. Using default.');
    }
    return undefined;
  }
}

/**
 * Load or unload Google Photorealistic 3D Tiles on the viewer.
 * Returns the tileset primitive (or null if unloading/failed).
 */
export async function togglePhotoreal3DTiles(
  viewer: CesiumViewer,
  enable: boolean,
  currentTileset: Cesium3DTileset | null
): Promise<Cesium3DTileset | null> {
  if (!enable) {
    if (currentTileset) {
      viewer.scene.primitives.remove(currentTileset);
      if (!currentTileset.isDestroyed()) {
        currentTileset.destroy();
      }
    }
    return null;
  }

  try {
    const tileset = await Cesium3DTileset.fromIonAssetId(PHOTOREAL_3D_TILES_ASSET_ID);
    if (viewer.isDestroyed()) {
      tileset.destroy();
      return null;
    }
    viewer.scene.primitives.add(tileset);
    return tileset;
  } catch (err) {
    console.warn('[Omniscope] Failed to load Photorealistic 3D Tiles:', err);
    return null;
  }
}

/**
 * Null-safe wrapper: mark the Cesium scene dirty so it redraws on the next
 * animation frame when `requestRenderMode` is enabled.
 *
 * Call this after any imperative mutation of Cesium primitives, billboards,
 * labels, or entities that occurs **outside** a `clock.onTick` listener —
 * e.g. in a Zustand store subscription callback, a React `useEffect`, or an
 * async/worker callback.  Without this call the stale frame persists until
 * something else (camera move, clock tick) incidentally triggers a re-render.
 */
export function requestRender(viewer: CesiumViewer | null | undefined): void {
  if (viewer && !viewer.isDestroyed()) {
    viewer.scene.requestRender();
  }
}

/**
 * Imagery grading intensity applied to the basemap layer.
 * - `'off'`      → Cesium native defaults (all multipliers = 1)
 * - `'subtle'`   → Mild darkening and desaturation
 * - `'strong'`   → Full dark-ops grading (moody intelligence-console aesthetic)
 * - `'midnight'` → Ultra-dark / high-contrast basemap so bright amber/cyan
 *                  markers pop. Driven exclusively by the `'midnight'` globe
 *                  mode — NOT user-selectable via the Display panel (whose
 *                  `useDisplaySettingsStore.imageryGrading` only spans
 *                  `'off' | 'subtle' | 'strong'`).
 */
export type ImageryGrading = 'off' | 'subtle' | 'strong' | 'midnight';

/**
 * Apply (or clear) imagery colour grading on a basemap layer.
 *
 * All multipliers are kept at/near 1 to avoid the HDR/ACES hue-shift bug:
 * contrast and gamma must NOT be pushed below 1 — doing so nonlinearly
 * crushes dark ocean through the ACES tonemap and shifts hue.  Only
 * brightness and saturation are safe to reduce linearly.
 *
 * @param layer   - The `ImageryLayer` to grade (typically `imageryLayers.get(0)`).
 * @param grading - Which preset to apply.
 */
export function applyImageryGrading(layer: ImageryLayer, grading: ImageryGrading): void {
  switch (grading) {
    case 'subtle':
      layer.brightness = 0.90;
      layer.contrast   = 1.0;
      layer.gamma      = 1.0;
      layer.saturation = 0.92;
      break;
    case 'strong':
      layer.brightness = 0.80;
      layer.contrast   = 1.0;
      layer.gamma      = 1.0;
      layer.saturation = 0.85;
      break;
    case 'midnight':
      // Ultra-dark, heavily desaturated basemap. Contrast/gamma stay at 1.0
      // (the ACES tonemap crushes dark ocean + shifts hue if pushed below 1);
      // the "high-contrast" pop comes from a very dark, near-monochrome earth
      // behind the bright amber/cyan markers (billboards are unaffected by
      // imagery grading, so they stand out sharply).
      layer.brightness = 0.55;
      layer.contrast   = 1.0;
      layer.gamma      = 1.0;
      layer.saturation = 0.68;
      break;
    default: // 'off' — Cesium native
      layer.brightness = 1.0;
      layer.contrast   = 1.0;
      layer.gamma      = 1.0;
      layer.saturation = 1.0;
      break;
  }
}

/**
 * User-selectable globe appearance preset. Each mode is a coordinated
 * combination of imagery grading, terrain elevation, and scene lighting that
 * the `Globe` component applies reactively (see the basemap effects there).
 *
 * - `'dark'`     → Dark / Tactical (DEFAULT). Dark-ops graded basemap — the
 *                  signature Palantir look.
 * - `'satellite'`→ Satellite Imagery. True-colour Bing/Ion aerial (no grade).
 * - `'dayNight'` → Day / Night. Real-time sun lighting renders the terminator.
 * - `'terrain'`  → Terrain. Cesium World Terrain elevation (dramatic mesh).
 * - `'midnight'` → Midnight / High-contrast. Ultra-dark basemap so markers pop.
 */
export type GlobeMode = 'dark' | 'satellite' | 'dayNight' | 'terrain' | 'midnight';

/** Display metadata for each globe mode — single source of truth for the picker UI. */
export interface GlobeModeMeta {
  id: GlobeMode;
  /** Short mono label rendered under the icon. */
  label: string;
  /** Full human name shown in the tooltip header. */
  title: string;
  /** One-line description of what the mode does. */
  description: string;
}

/** Ordered list of globe modes for the picker (left → right). */
export const GLOBE_MODES: readonly GlobeModeMeta[] = [
  {
    id: 'dark',
    label: 'DARK',
    title: 'Dark / Tactical',
    description: 'Dark-ops graded basemap — the default Palantir aesthetic.',
  },
  {
    id: 'satellite',
    label: 'SAT',
    title: 'Satellite Imagery',
    description: 'True-colour aerial imagery — a realistic earth.',
  },
  {
    id: 'dayNight',
    label: 'DAY',
    title: 'Day / Night',
    description: 'Real-time sun lighting renders the day/night terminator.',
  },
  {
    id: 'terrain',
    label: 'TERR',
    title: 'Terrain',
    description: 'Cesium World Terrain elevation with dramatic relief mesh.',
  },
  {
    id: 'midnight',
    label: 'MIDN',
    title: 'Midnight / High-contrast',
    description: 'Ultra-dark, desaturated basemap so amber/cyan markers pop.',
  },
] as const;

/** Default globe mode applied on first load / after a reset. */
export const DEFAULT_GLOBE_MODE: GlobeMode = 'dark';

const GRADING_RANK: Record<ImageryGrading, number> = {
  off: 0,
  subtle: 1,
  strong: 2,
  midnight: 3,
};

/**
 * Resolve the effective imagery grading for a globe mode, composing the mode's
 * intrinsic grade floor with the user's Display-panel grading preference.
 *
 * The returned grade is the *darker* of the two (higher rank), so:
 *  - `'satellite' | 'dayNight' | 'terrain'` (floor `'off'`) → fully honour the
 *    user's `imageryGrading` (true-colour by default, but the user may dim it).
 *  - `'dark'` (floor `'strong'`) → always at least the dark-ops grade.
 *  - `'midnight'` (floor `'midnight'`) → always the ultra-dark grade.
 *
 * @param mode        - The active globe mode.
 * @param userGrading - The user's Display-panel imagery grading preference.
 */
export function resolveGlobeModeGrading(
  mode: GlobeMode,
  userGrading: ImageryGrading,
): ImageryGrading {
  const floor: ImageryGrading =
    mode === 'midnight' ? 'midnight' : mode === 'dark' ? 'strong' : 'off';
  return GRADING_RANK[userGrading] >= GRADING_RANK[floor] ? userGrading : floor;
}

/**
 * Whether a globe mode forces real-time scene lighting (day/night terminator)
 * on, independent of the user's lighting toggle. Only `'dayNight'` does.
 * Kept separate from terrain so ELEVATION and LIGHTING compose cleanly.
 */
export function globeModeForcesLighting(mode: GlobeMode): boolean {
  return mode === 'dayNight';
}

/**
 * Whether a globe mode forces Cesium World Terrain elevation on, independent of
 * the user's terrain toggle. Only `'terrain'` does. Kept separate from lighting
 * so the two compose (e.g. terrain mode + user lighting = full hillshade).
 */
export function globeModeForcesTerrain(mode: GlobeMode): boolean {
  return mode === 'terrain';
}

/**
 * GPU render-quality preset. Trades per-frame fill-rate (MSAA sample count +
 * internal resolution scale) against image crispness — the dominant cost while
 * panning/zooming a full-globe scene with HDR + atmosphere + thousands of
 * translucent billboards.
 *
 * This drives the "settled" quality only; while the camera is actively moving
 * the scene is temporarily forced to the cheapest tier regardless of preset
 * (see {@link applyRenderQuality}) so interaction stays smooth, then restored
 * when the view settles.
 *
 * - `'performance'` → weak GPUs / laptops. MSAA off + FXAA, native resolution.
 * - `'balanced'`    → DEFAULT. 2× MSAA, resolutionScale capped at 1.5×.
 * - `'quality'`     → crispest stills. 4× MSAA, full HiDPI up to 2×.
 */
export type RenderQuality = 'performance' | 'balanced' | 'quality';

/** Default render-quality preset applied on first load / after a reset. */
export const DEFAULT_RENDER_QUALITY: RenderQuality = 'balanced';

/** Resolved GPU-cost parameters for a render-quality preset (settled camera). */
export interface RenderQualityProfile {
  /**
   * MSAA sample count when the camera is settled. `1` disables multisampling
   * (Cesium treats `msaaSamples = 1` as "off"); higher values smooth edges at
   * a higher resolve cost. Only applied when `scene.msaaSupported` is true.
   */
  msaaSamples: number;
  /**
   * Hard cap on `viewer.resolutionScale` when the camera is settled. The
   * effective scale is `min(devicePixelRatio, maxResolutionScale)`, so HiDPI
   * panels never render more than this multiple of CSS pixels.
   */
  maxResolutionScale: number;
  /**
   * Enable the cheap FXAA post-process pass when settled. Used as the sole
   * anti-aliasing in `'performance'` (where MSAA is off); disabled for the MSAA
   * tiers where it would only add blur on top of true multisampling.
   */
  fxaa: boolean;
}

/** Canonical GPU profile per preset — single source of truth for the values. */
export const RENDER_QUALITY_PROFILES: Record<RenderQuality, RenderQualityProfile> = {
  performance: { msaaSamples: 1, maxResolutionScale: 1.0, fxaa: true },
  balanced: { msaaSamples: 2, maxResolutionScale: 1.5, fxaa: false },
  quality: { msaaSamples: 4, maxResolutionScale: 2.0, fxaa: false },
};

/** Display metadata for a render-quality preset — drives the Display-panel picker. */
export interface RenderQualityMeta {
  id: RenderQuality;
  /** Short label rendered in the segmented picker. */
  label: string;
  /** One-line description shown in the tooltip / title. */
  description: string;
}

/** Ordered presets for the picker (cheap → crisp). */
export const RENDER_QUALITY_PRESETS: readonly RenderQualityMeta[] = [
  {
    id: 'performance',
    label: 'Performance',
    description: 'Lowest GPU cost — MSAA off, native resolution. Best for weak GPUs / laptops.',
  },
  {
    id: 'balanced',
    label: 'Balanced',
    description: 'Default — 2× MSAA, resolution capped at 1.5×. Smooth panning, crisp stills.',
  },
  {
    id: 'quality',
    label: 'Quality',
    description: 'Crispest stills — 4× MSAA, full HiDPI up to 2×. Heaviest on the GPU.',
  },
] as const;

/**
 * Apply a render-quality preset to the viewer's scene — adjusts MSAA sample
 * count, the FXAA post-process pass, and the HiDPI resolution scale, then marks
 * the scene dirty so the change takes effect under `requestRenderMode`.
 *
 * When `moving` is `true` the scene is forced to the cheapest settings (MSAA
 * off, `resolutionScale` 1.0, FXAA on) regardless of preset — this is the
 * "dynamic resolution" downgrade that keeps pan/zoom smooth. Call again with
 * `moving: false` once the camera settles to restore the preset's full quality.
 *
 * Safe to call with a null/destroyed viewer (no-op). MSAA is only touched when
 * the WebGL context supports it (`scene.msaaSupported`); WebGL1 has none.
 *
 * @param viewer  - The Cesium viewer (or null/undefined — no-op).
 * @param quality - The render-quality preset to apply when settled.
 * @param moving  - When true, force the cheap in-motion settings. Default false.
 */
export function applyRenderQuality(
  viewer: CesiumViewer | null | undefined,
  quality: RenderQuality,
  moving = false,
): void {
  if (!viewer || viewer.isDestroyed()) return;

  const profile = RENDER_QUALITY_PROFILES[quality] ?? RENDER_QUALITY_PROFILES[DEFAULT_RENDER_QUALITY];
  const scene = viewer.scene;

  // MSAA off (1 sample) while moving to skip the per-pixel resolve; the preset's
  // sample count is restored on settle. Guarded — WebGL1 contexts have no MSAA.
  if (scene.msaaSupported) {
    scene.msaaSamples = moving ? 1 : profile.msaaSamples;
  }

  // FXAA is the cheap fallback AA: forced on while moving (covers the disabled
  // MSAA at low cost); otherwise follows the preset (on only for 'performance').
  scene.postProcessStages.fxaa.enabled = moving ? true : profile.fxaa;

  // resolutionScale dominates fill-rate: drop to native (1.0) while moving,
  // restore to the preset cap on settle. Never exceed the device pixel ratio.
  const dpr = window.devicePixelRatio ?? 1;
  const cap = moving ? 1.0 : profile.maxResolutionScale;
  viewer.resolutionScale = Math.min(dpr, cap);

  scene.requestRender();
}

/** Default viewer configuration for clean Palantir aesthetic */
export const viewerConfig = {
  timeline: false,
  animation: false,
  baseLayerPicker: false,
  geocoder: false,
  homeButton: false,
  sceneModePicker: false,
  navigationHelpButton: false,
  fullscreenButton: false,
  infoBox: false,
  selectionIndicator: false,
  // Render on-demand: only re-render when a mutation marks the scene dirty
  // (billboard/polyline position updates, camera moves, etc.).  Eliminates
  // idle 60fps CPU burn when nothing is changing.  Any code that mutates
  // Cesium primitives OUTSIDE a clock.onTick must call scene.requestRender().
  requestRenderMode: true,
  // Don't auto-render on simulated time advance alone.  Our onTick listeners
  // already mutate primitives (triggering a render); this prevents a second
  // redundant render from the internal time-step logic.
  maximumRenderTimeChange: Infinity,
} as const;
