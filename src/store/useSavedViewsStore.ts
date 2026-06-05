import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { applyView, captureScene } from '@/lib/savedViews/scene';
import { buildSavedView, normalizeViewName } from '@/lib/savedViews/diff';
import type { SavedView } from '@/lib/savedViews/types';

/**
 * Generate a stable unique id for a saved view. Prefers the platform
 * `crypto.randomUUID()` (available in all modern browsers in secure contexts
 * and in Node ≥ 16); falls back to a time + random string for insecure
 * contexts / older runtimes so saving never throws.
 */
function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

interface SavedViewsState {
  /** All saved views, newest first. */
  views: SavedView[];

  /**
   * Capture the current camera + enabled layers + playback into a new named
   * view, prepended to the list. Returns the new view's id.
   */
  saveCurrent: (name: string) => string;
  /** Restore a saved view by id (flies the camera, toggles layers, sets playback). */
  apply: (id: string) => void;
  /** Delete a saved view by id. */
  remove: (id: string) => void;
  /** Rename a saved view; a blank name is ignored (keeps the existing name). */
  rename: (id: string, name: string) => void;
}

/**
 * Saved Views store — named camera/layers/time bookmarks, persisted to
 * localStorage under `omniscope-saved-views`. The whole `views` array is
 * persisted (these ARE the user's data, not ephemeral runtime state).
 *
 * Capture/restore side effects live in `@/lib/savedViews/scene`; this store
 * owns only the list + CRUD so the impure glue stays out of the state layer.
 */
export const useSavedViewsStore = create<SavedViewsState>()(
  persist(
    (set, get) => ({
      views: [],

      saveCurrent: (name) => {
        const view = buildSavedView(makeId(), Date.now(), name, captureScene());
        set((s) => ({ views: [view, ...s.views] }));
        return view.id;
      },

      apply: (id) => {
        const view = get().views.find((v) => v.id === id);
        if (view) applyView(view);
      },

      remove: (id) => set((s) => ({ views: s.views.filter((v) => v.id !== id) })),

      rename: (id, name) => {
        const trimmed = name.trim();
        if (!trimmed) return;
        set((s) => ({
          views: s.views.map((v) =>
            v.id === id ? { ...v, name: normalizeViewName(trimmed, v.name) } : v,
          ),
        }));
      },
    }),
    {
      name: 'omniscope-saved-views',
      // The views array IS the persisted payload — nothing here is ephemeral.
      partialize: (s) => ({ views: s.views }),
    },
  ),
);
