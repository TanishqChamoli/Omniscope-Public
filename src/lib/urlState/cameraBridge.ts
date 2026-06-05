/**
 * Camera-pose bridge — a tiny module-level singleton that lets the App-level
 * URL-state hook read the live Cesium camera without owning the viewer.
 *
 * `Globe.tsx` (which owns the Resium viewer) calls {@link publishCameraPose}
 * on every camera settle/change; the URL-state hook reads {@link getCameraPose}
 * synchronously when building a share link and subscribes via
 * {@link subscribeCameraPose} to schedule debounced URL writes.
 *
 * It also carries a one-shot "pending restore" flag so `Globe.tsx` can skip its
 * default fly-in when a shared link is being restored (the URL hook flies the
 * camera to the shared view instead, avoiding a double animation).
 */
import type { CameraPose } from './types';

let currentPose: CameraPose | null = null;
let pendingRestore = false;
const listeners = new Set<(pose: CameraPose) => void>();

/** Latest known camera pose, or `null` before the globe first reports one. */
export function getCameraPose(): CameraPose | null {
  return currentPose;
}

/** Publish a fresh pose and notify subscribers (called by `Globe.tsx`). */
export function publishCameraPose(pose: CameraPose): void {
  currentPose = pose;
  for (const fn of listeners) {
    try {
      fn(pose);
    } catch {
      // A misbehaving subscriber must never break camera publishing.
    }
  }
}

/**
 * Set the latest pose WITHOUT notifying subscribers. Used to seed the bridge
 * with a to-be-restored pose so the first captured share-state already carries
 * the shared camera (before the viewer has reported a live pose).
 */
export function seedCameraPose(pose: CameraPose): void {
  currentPose = pose;
}

/** Subscribe to pose updates. Returns an unsubscribe function. */
export function subscribeCameraPose(fn: (pose: CameraPose) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Mark that a shared camera view is pending restore (set by the URL hook). */
export function setPendingCameraRestore(pending: boolean): void {
  pendingRestore = pending;
}

/** True while a shared camera view is awaiting the globe becoming ready. */
export function hasPendingCameraRestore(): boolean {
  return pendingRestore;
}
