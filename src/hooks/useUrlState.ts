import { useEffect, useRef } from 'react';
import { useAppStore } from '@/store/useAppStore';
import {
  applyShareState,
  captureShareState,
  decodeShareState,
  encodeShareState,
  readLocationHash,
  restoreCamera,
  seedCameraPose,
  setPendingCameraRestore,
  subscribeCameraPose,
  subscribeToShareSources,
  writeLocationHash,
} from '@/lib/urlState';

/** Debounce window for on-change URL writes. */
const WRITE_DEBOUNCE_MS = 500;

/**
 * Wires shareable URL state into the app lifecycle. Mount once (in `App`).
 *
 * Lifecycle:
 *  1. **Restore (on mount, synchronous)** — parse the URL hash; if a valid
 *     {@link ShareState} is present, apply it over the (already-hydrated)
 *     persisted store values. Precedence is therefore **URL > persisted**. When
 *     no hash is present, persisted prefs are left untouched.
 *  2. **Camera restore** — if the link carried a camera, seed the bridge and fly
 *     to it once the globe is ready (`Globe.tsx` skips its default fly-in while a
 *     restore is pending, avoiding a double animation).
 *  3. **Write (on change, debounced ~500ms)** — observe every serialized store
 *     slice plus the live camera; when the encoded signature actually changes,
 *     debounce a `history.replaceState` write (no history spam). Irrelevant
 *     churn (e.g. incoming flight data) is ignored via signature comparison, so
 *     continuous data polling never starves the debounce.
 */
export function useUrlState(): void {
  const startedRef = useRef(false);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    // ── Phase 1: restore from the URL hash ────────────────────────────────
    const parsed = decodeShareState(readLocationHash());
    let cancelGlobeReadySub: (() => void) | null = null;

    if (parsed) {
      applyShareState(parsed);

      // ── Phase 2: camera restore (deferred until the globe is ready) ──────
      if (parsed.camera) {
        const camera = parsed.camera;
        seedCameraPose(camera);
        setPendingCameraRestore(true);

        const fly = () => {
          // rAF so we run just after the globe's own ready handler, letting our
          // flight cleanly supersede any in-progress default fly-in.
          requestAnimationFrame(() => restoreCamera(camera));
        };

        if (useAppStore.getState().globeReady) {
          fly();
        } else {
          cancelGlobeReadySub = useAppStore.subscribe((s) => {
            if (s.globeReady) {
              cancelGlobeReadySub?.();
              cancelGlobeReadySub = null;
              fly();
            }
          });
        }
      }
    }

    // ── Phase 3: debounced on-change writer ───────────────────────────────
    // Seed with the post-restore signature so we don't redundantly re-write the
    // exact state we just restored; only genuine subsequent changes write.
    let lastSignature = encodeShareState(captureShareState());
    let timer: ReturnType<typeof setTimeout> | null = null;

    const onChange = () => {
      const signature = encodeShareState(captureShareState());
      if (signature === lastSignature) return; // no serialized change → ignore
      lastSignature = signature;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        writeLocationHash(captureShareState());
      }, WRITE_DEBOUNCE_MS);
    };

    const unsubStores = subscribeToShareSources(onChange);
    const unsubCamera = subscribeCameraPose(onChange);

    return () => {
      cancelGlobeReadySub?.();
      if (timer) clearTimeout(timer);
      unsubStores();
      unsubCamera();
      setPendingCameraRestore(false);
    };
  }, []);
}
