/**
 * Shareable URL state — types & schema constants.
 *
 * This module is PURE (no DOM, no store, no Cesium runtime imports) so the
 * codec built on top of it can be unit-tested in a plain Node environment.
 * Only `import type` is used for the store/Cesium enums, which is erased at
 * compile time.
 */
import type { GlobeMode, RenderQuality } from '@/lib/cesium';
import type { SceneMode } from '@/store/useAppStore';

/** Bump when the encoding changes in a non-backward-compatible way. */
export const SCHEMA_VERSION = 1;

/**
 * Data / infrastructure / intelligence layers whose enabled flag is shared via
 * the URL. Order is the canonical encode order (kept stable for tidy links).
 *
 * Deliberately excludes appearance toggles (terrain, imagery, lighting, bloom,
 * …) — those are captured via {@link GlobeMode}/{@link RenderQuality} — and the
 * interactive `area-scan` mode, whose meaningful state (the scan centre point)
 * is not itself serializable.
 */
export const SHAREABLE_LAYER_IDS = [
  'flights',
  'earthquakes',
  'satellites',
  'ships',
  'wildfires',
  'volcanoes',
  'events',
  'eonet',
  'nws-alerts',
  'launches',
  'lightning',
  'traffic-heatmap',
  'submarine-cables',
  'no-fly-zones',
  'gps-jamming',
] as const;

export type ShareableLayerId = (typeof SHAREABLE_LAYER_IDS)[number];

/** The three independently-toggleable event sub-sources. */
export const EVENT_SUBSOURCES = ['acled', 'gdacs', 'gdelt'] as const;
export type EventSubsource = (typeof EVENT_SUBSOURCES)[number];

/** Valid globe-appearance presets (mirrors the `GlobeMode` union). */
export const GLOBE_MODES = [
  'dark',
  'satellite',
  'dayNight',
  'terrain',
  'midnight',
] as const satisfies readonly GlobeMode[];

/** Valid GPU render-quality presets (mirrors the `RenderQuality` union). */
export const RENDER_QUALITIES = [
  'performance',
  'balanced',
  'quality',
] as const satisfies readonly RenderQuality[];

/** Valid Cesium scene modes (mirrors the `SceneMode` union). */
export const SCENE_MODES = ['3D', '2.5D', '2D'] as const satisfies readonly SceneMode[];

/** Geographic camera vantage point captured for restore. */
export interface CameraPose {
  /** Degrees, [-180, 180]. */
  longitude: number;
  /** Degrees, [-90, 90]. */
  latitude: number;
  /** Metres above the WGS-84 ellipsoid (> 0). */
  height: number;
  /** Degrees clockwise from north, [0, 360). */
  heading: number;
  /** Degrees, [-90, 90] (negative looks down). */
  pitch: number;
}

/** Per-sub-source enabled flags for the unified Events layer. */
export interface ShareEvents {
  acled: boolean;
  gdacs: boolean;
  gdelt: boolean;
}

/**
 * The full shareable scene snapshot. Every field is optional except `layers`
 * (which is always an explicit enabled-set — an empty array means "no data
 * layers on"). A decoded, non-null `ShareState` represents an *exact view*:
 * applying it overrides the recipient's persisted preferences.
 */
export interface ShareState {
  camera?: CameraPose;
  layers: ShareableLayerId[];
  globeMode?: GlobeMode;
  renderQuality?: RenderQuality;
  sceneMode?: SceneMode;
  /** Load every flight/ship globally (bypass viewport culling). */
  loadAll?: boolean;
  /** Flight minimum ground-speed filter, knots (0 = show all). */
  flightMinKts?: number;
  /** Ship minimum speed-over-ground filter, knots (0 = show all). */
  shipMinKts?: number;
  /** Event sub-source flags — only present when the Events layer is enabled. */
  events?: ShareEvents;
}
