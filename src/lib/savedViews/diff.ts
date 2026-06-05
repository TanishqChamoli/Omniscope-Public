/**
 * Saved Views — PURE save/restore-diff logic.
 *
 * No DOM, no Zustand, no Cesium: every function here is a pure transform over
 * plain data, so the serialize step ({@link buildSavedView}) and the
 * restore-diff step ({@link computeLayerToggles}) are fully unit-testable in a
 * plain Node environment. The impure glue that reads the live camera / stores
 * and dispatches the camera fly lives in `./scene`.
 */
import type { SavedView, SavedViewScene } from './types';

/** A single layer enable/disable instruction produced by the restore diff. */
export interface LayerToggle {
  id: string;
  /** Desired enabled state after applying the saved view. */
  enabled: boolean;
}

/**
 * Compute the minimal set of layer toggles needed to bring the *current*
 * enabled-layer set to a saved view's `enabledLayers`.
 *
 * Iterates the canonical universe of toggleable layer ids and emits a toggle
 * only where the desired state differs from the current state:
 *   - a layer in `savedEnabled` but not currently on  → `{ enabled: true }`
 *   - a layer currently on but not in `savedEnabled`  → `{ enabled: false }`
 *   - layers already in the desired state             → omitted (no-op)
 *
 * Ids present in `savedEnabled`/`currentEnabled` but NOT in `allLayerIds` are
 * ignored — the universe is authoritative, so a stale/unknown id in a persisted
 * view can never produce a toggle against a layer this build doesn't know how
 * to drive. Toggle order follows `allLayerIds` for deterministic, testable output.
 *
 * @param allLayerIds   The authoritative universe of toggleable layer ids.
 * @param savedEnabled  Layer ids that should be ON (from the saved view).
 * @param currentEnabled Layer ids that are ON right now.
 * @returns The diff as an ordered list of {@link LayerToggle}s.
 */
export function computeLayerToggles(
  allLayerIds: readonly string[],
  savedEnabled: readonly string[],
  currentEnabled: readonly string[],
): LayerToggle[] {
  const saved = new Set(savedEnabled);
  const current = new Set(currentEnabled);
  const toggles: LayerToggle[] = [];
  for (const id of allLayerIds) {
    const want = saved.has(id);
    const have = current.has(id);
    if (want !== have) toggles.push({ id, enabled: want });
  }
  return toggles;
}

/**
 * Normalize a user-supplied saved-view name. Trims surrounding whitespace and
 * falls back to a sensible default when the result is empty, so a saved view is
 * never nameless.
 *
 * @param name     Raw input (may be empty / whitespace).
 * @param fallback Default to use when `name` is blank.
 */
export function normalizeViewName(name: string, fallback = 'Untitled view'): string {
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

/**
 * Assemble a complete {@link SavedView} from a captured {@link SavedViewScene}
 * plus the identity fields. Pure & deterministic — `id` and `createdAt` are
 * passed in (the store supplies a generated id + `Date.now()`), so this is
 * trivially testable. The scene's `enabledLayers` array is copied defensively
 * so later mutations of the source can't leak into the stored view.
 *
 * @param id        Stable unique id for the view.
 * @param createdAt Creation timestamp, epoch ms.
 * @param name      User-supplied (raw) name — normalized via {@link normalizeViewName}.
 * @param scene     The captured live-scene snapshot.
 */
export function buildSavedView(
  id: string,
  createdAt: number,
  name: string,
  scene: SavedViewScene,
): SavedView {
  return {
    id,
    name: normalizeViewName(name),
    createdAt,
    camera: { ...scene.camera },
    enabledLayers: [...scene.enabledLayers],
    playback: { ...scene.playback },
  };
}
