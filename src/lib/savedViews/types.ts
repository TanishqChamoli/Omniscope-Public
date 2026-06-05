/**
 * Saved Views (bookmarks) — types & schema.
 *
 * This module is PURE (no DOM, no store, no Cesium runtime imports) so the
 * save/restore-diff logic built on top of it can be unit-tested in a plain Node
 * environment. Only `import type` is used for the playback mode union, which is
 * erased at compile time.
 *
 * A *saved view* captures three independent slices of the current scene so a
 * user can return to it with one click:
 *   1. the camera vantage point ({@link SavedViewCamera})
 *   2. which data layers are enabled ({@link SavedView.enabledLayers})
 *   3. the playback mode + cursor ({@link SavedViewPlayback})
 */

/**
 * Geographic camera vantage point captured for a saved view.
 *
 * Uses the short `lon`/`lat` field names (rather than the URL-state codec's
 * `longitude`/`latitude`) per the Saved Views schema; {@link applyView} maps
 * these onto the camera event-bus payload at restore time.
 */
export interface SavedViewCamera {
  /** Degrees, [-180, 180]. */
  lon: number;
  /** Degrees, [-90, 90]. */
  lat: number;
  /** Metres above the WGS-84 ellipsoid (> 0). */
  height: number;
  /** Degrees clockwise from north, [0, 360). */
  heading: number;
  /** Degrees, [-90, 90] (negative looks down). */
  pitch: number;
}

/**
 * Playback slice of a saved view.
 *
 * When `mode` is `'live'` the `currentTime` is not meaningful on restore (live
 * mode always tracks real time); it is still captured so the snapshot is
 * lossless. When `mode` is `'playback'` the cursor is restored exactly.
 */
export interface SavedViewPlayback {
  mode: 'live' | 'playback';
  /** Playback cursor, epoch ms. Meaningful only when `mode === 'playback'`. */
  currentTime: number;
}

/**
 * A single named, persisted saved view.
 *
 * `enabledLayers` holds the ids of the data layers that were ON when the view
 * was captured (drawn from the canonical shareable-layer set — see
 * `SHAREABLE_LAYER_IDS`). Layers absent from this array are turned OFF on
 * restore, so a saved view represents an *exact* layer configuration.
 */
export interface SavedView {
  /** Stable unique id (UUID when available, else a time+random fallback). */
  id: string;
  /** User-supplied label. */
  name: string;
  /** Creation timestamp, epoch ms. */
  createdAt: number;
  camera: SavedViewCamera;
  /** Ids of the layers that are enabled in this view. */
  enabledLayers: string[];
  /** Optional playback mode + cursor. */
  playback?: SavedViewPlayback;
}

/**
 * The live-scene snapshot produced by `captureScene()` — everything a saved
 * view needs *except* the identity fields (`id`, `name`, `createdAt`), which
 * are assigned by {@link buildSavedView} when the snapshot is named & stored.
 */
export interface SavedViewScene {
  camera: SavedViewCamera;
  enabledLayers: string[];
  playback: SavedViewPlayback;
}
