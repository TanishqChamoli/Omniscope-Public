/**
 * Shareable URL state — public surface.
 *
 * Encodes the current globe view + active layers + key settings into the URL
 * hash so a link restores the same scene ("send someone this exact view").
 */
export * from './types';
export { decodeShareState, encodeShareState } from './codec';
export {
  getCameraPose,
  hasPendingCameraRestore,
  publishCameraPose,
  seedCameraPose,
  setPendingCameraRestore,
  subscribeCameraPose,
} from './cameraBridge';
export {
  SHARE_RESTORE_FLY_SECONDS,
  TOGGLEABLE_LAYER_IDS,
  applyShareState,
  buildShareUrl,
  captureShareState,
  copyToClipboard,
  getEnabledLayerIds,
  readLocationHash,
  restoreCamera,
  setLayerEnabled,
  subscribeToShareSources,
  writeLocationHash,
} from './stateSync';
