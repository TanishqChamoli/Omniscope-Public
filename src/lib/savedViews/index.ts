/**
 * Saved Views — public surface (barrel).
 *
 * Captures the current camera + enabled layers + playback cursor as a named,
 * one-click-restorable "saved view", persisted to localStorage by
 * {@link useSavedViewsStore}.
 */
export * from './types';
export { computeLayerToggles, normalizeViewName, buildSavedView } from './diff';
export type { LayerToggle } from './diff';
export { captureScene, applyView } from './scene';
