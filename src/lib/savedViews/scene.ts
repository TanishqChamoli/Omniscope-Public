/**
 * Saved Views — impure scene glue.
 *
 * Bridges the pure save/restore logic (`./diff`) to the live world: reads the
 * current Cesium camera (via the URL-state camera bridge — no direct viewer
 * access needed), the enabled-layer set, and the playback cursor; and on
 * restore flies the camera, toggles layers, and restores the playback mode/time.
 *
 * The layer get/set is centralized in `@/lib/urlState` ({@link getEnabledLayerIds}
 * / {@link setLayerEnabled}), which owns the single canonical layer-id → store
 * accessor map shared with the share-link feature — so Saved Views never
 * duplicates that mapping.
 */
import {
  getCameraPose,
  getEnabledLayerIds,
  restoreCamera,
  setLayerEnabled,
  TOGGLEABLE_LAYER_IDS,
} from '@/lib/urlState';
import { dayStartMs, usePlaybackStore } from '@/store/usePlaybackStore';
import { computeLayerToggles } from './diff';
import type { SavedView, SavedViewCamera, SavedViewScene } from './types';

/**
 * Fallback camera used only if a save is somehow triggered before the globe has
 * reported its first pose (the UI gates "Save view" on `globeReady`, so this is
 * a defensive last resort). Matches the default globe-overview vantage point.
 */
const DEFAULT_CAMERA: SavedViewCamera = {
  lon: 10,
  lat: 45,
  height: 20_000_000,
  heading: 0,
  pitch: -90,
};

/**
 * Capture the current scene (camera + enabled layers + playback) into a
 * {@link SavedViewScene}. Pure-ish: it only READS live state and returns a
 * fresh plain object — no side effects.
 */
export function captureScene(): SavedViewScene {
  const pose = getCameraPose();
  const camera: SavedViewCamera = pose
    ? {
        lon: pose.longitude,
        lat: pose.latitude,
        height: pose.height,
        heading: pose.heading,
        pitch: pose.pitch,
      }
    : { ...DEFAULT_CAMERA };

  const pb = usePlaybackStore.getState();

  return {
    camera,
    enabledLayers: [...getEnabledLayerIds()],
    playback: { mode: pb.mode, currentTime: pb.currentTime },
  };
}

/**
 * Apply a saved view to the live scene:
 *   1. fly the camera to the saved vantage point (reuses the share-link camera
 *      restore, which also cancels any active orbit/follow),
 *   2. toggle layers so exactly the saved set is enabled (minimal diff), and
 *   3. restore the playback mode + cursor.
 *
 * Playback ordering matters: `setMode('playback')` resets the cursor to the
 * day's start, so the day must be selected first and the precise cursor set
 * last (`setSelectedDay` → `setMode` → `setCurrentTime`). Switching to live
 * just sets the mode.
 */
export function applyView(view: SavedView): void {
  // 1. Camera — dispatches `omniscope:flyToCoords` (CameraController flies it).
  restoreCamera({
    longitude: view.camera.lon,
    latitude: view.camera.lat,
    height: view.camera.height,
    heading: view.camera.heading,
    pitch: view.camera.pitch,
  });

  // 2. Layers — minimal enable/disable diff against the current set.
  const current = getEnabledLayerIds();
  const toggles = computeLayerToggles(TOGGLEABLE_LAYER_IDS, view.enabledLayers, current);
  for (const t of toggles) setLayerEnabled(t.id, t.enabled);

  // 3. Playback mode + cursor.
  if (view.playback) {
    const pb = usePlaybackStore.getState();
    if (view.playback.mode === 'playback') {
      pb.setSelectedDay(dayStartMs(view.playback.currentTime));
      pb.setMode('playback');
      pb.setCurrentTime(view.playback.currentTime);
    } else {
      pb.setMode('live');
    }
  }
}
