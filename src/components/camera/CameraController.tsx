import { useEffect, useRef } from 'react';
import { useCesium } from 'resium';
import {
  BoundingSphere,
  Cartesian3,
  EasingFunction,
  HeadingPitchRange,
  Matrix4,
  Math as CesiumMath,
  type Viewer as CesiumViewer,
} from 'cesium';
import { PRESETS } from './presets';
import { useCameraStore, type CameraFollowTarget } from '@/store/useCameraStore';

/** Radians per animation frame — roughly one revolution every ~105 s at 60 fps */
const ORBIT_RATE_RAD = 0.001;

/**
 * Headless camera controller — must be mounted inside a Resium `<Viewer>` tree.
 *
 * ## Window events consumed
 * | Event | Detail |
 * |---|---|
 * | `omniscope:flyToPreset` | `{ presetId: string }` |
 * | `omniscope:flyToCoords` | `{ longitude, latitude, height, heading?, pitch?, durationSeconds? }` |
 * | `omniscope:cameraOrbit` | `{ enabled?: boolean }` — omit to toggle |
 * | `omniscope:cameraTilt` | `{ delta: number }` — degrees, +up/−down |
 * | `omniscope:cameraHeading` | `{ delta: number }` — degrees, clockwise |
 * | `omniscope:cameraZoom` | `{ delta: number }` — +1 = zoom in, −1 = zoom out |
 * | `omniscope:cameraLookDown` | — snap pitch to −90° |
 * | `omniscope:cameraHorizon` | — snap pitch to −15° (oblique) |
 * | `omniscope:cameraBookmarkSave` | — save current view to store |
 * | `omniscope:cameraBookmarkRestore` | — fly to saved bookmark |
 * | `omniscope:cameraFollowCoords` | `{ lat, lon, height?, pitch? }` |
 * | `omniscope:cameraFollowStop` | — stop follow mode |
 *
 * ## requestRenderMode
 * All animation loops (`orbit`, `follow`) call `scene.requestRender()` every
 * frame.  One-shot mutations (tilt, zoom, etc.) also call it after the change.
 */
export function CameraController() {
  const { viewer } = useCesium();
  const viewerRef = useRef<CesiumViewer | null>(null);

  // Orbit + follow animation frame handles
  const orbitRafRef = useRef<number | null>(null);
  const followRafRef = useRef<number | null>(null);

  // Follow target — written by event, read by RAF loop (no re-render needed)
  const followTargetRef = useRef<CameraFollowTarget | null>(null);

  // Store selectors — CameraController subscribes reactively
  const orbitEnabled = useCameraStore((s) => s.orbitEnabled);
  const followEnabled = useCameraStore((s) => s.followEnabled);

  // ── Viewer ref sync ────────────────────────────────────────────────────────
  useEffect(() => {
    viewerRef.current = viewer ?? null;
  }, [viewer]);

  // ── Core fly helper ────────────────────────────────────────────────────────
  function flyCamera(opts: {
    longitude: number;
    latitude: number;
    height: number;
    heading?: number;
    pitch?: number;
    durationSeconds?: number;
  }) {
    const v = viewerRef.current;
    if (!v || v.isDestroyed()) return;

    const targetCart = Cartesian3.fromDegrees(opts.longitude, opts.latitude, 0);
    v.camera.flyToBoundingSphere(new BoundingSphere(targetCart, 0), {
      duration: opts.durationSeconds ?? 2.5,
      offset: new HeadingPitchRange(
        CesiumMath.toRadians(opts.heading ?? 0),
        CesiumMath.toRadians(opts.pitch ?? -45),
        opts.height,
      ),
      easingFunction: EasingFunction.CUBIC_IN_OUT,
    });
  }

  // ── Orbit RAF loop ─────────────────────────────────────────────────────────
  useEffect(() => {
    function cancelOrbit() {
      if (orbitRafRef.current !== null) {
        cancelAnimationFrame(orbitRafRef.current);
        orbitRafRef.current = null;
      }
    }

    if (!orbitEnabled) {
      cancelOrbit();
      return;
    }

    function frame() {
      const v = viewerRef.current;
      if (!v || v.isDestroyed()) return;
      v.camera.rotate(Cartesian3.UNIT_Z, ORBIT_RATE_RAD);
      v.scene.requestRender();
      orbitRafRef.current = requestAnimationFrame(frame);
    }
    orbitRafRef.current = requestAnimationFrame(frame);

    return cancelOrbit;
  }, [orbitEnabled]);

  // ── Follow RAF loop ────────────────────────────────────────────────────────
  useEffect(() => {
    function cancelFollow() {
      if (followRafRef.current !== null) {
        cancelAnimationFrame(followRafRef.current);
        followRafRef.current = null;
      }
    }

    if (!followEnabled) {
      cancelFollow();
      return;
    }

    function frame() {
      const v = viewerRef.current;
      const target = followTargetRef.current;
      if (!v || v.isDestroyed() || !target) return;

      v.camera.lookAt(
        Cartesian3.fromDegrees(target.lon, target.lat, 0),
        new HeadingPitchRange(
          0,
          CesiumMath.toRadians(target.pitch ?? -45),
          target.height ?? 5_000,
        ),
      );
      v.scene.requestRender();
      followRafRef.current = requestAnimationFrame(frame);
    }
    followRafRef.current = requestAnimationFrame(frame);

    return cancelFollow;
  }, [followEnabled]);

  // ── Window event bus ───────────────────────────────────────────────────────
  useEffect(() => {
    // ── flyToPreset ──────────────────────────────────────────────────────────
    function handleFlyToPreset(e: Event) {
      const detail = (e as CustomEvent<OmniscopeFlyToPresetDetail>).detail;
      const preset = PRESETS.find((p) => p.id === detail.presetId);
      if (!preset) {
        console.warn(`[CameraController] Unknown preset: "${detail.presetId}"`);
        return;
      }
      // Flying to a preset stops any active modes
      useCameraStore.getState().setOrbitEnabled(false);
      useCameraStore.getState().setFollowEnabled(false);
      flyCamera(preset);
    }

    // ── flyToCoords ──────────────────────────────────────────────────────────
    function handleFlyToCoords(e: Event) {
      const detail = (e as CustomEvent<OmniscopeFlyToCoordsDetail>).detail;
      useCameraStore.getState().setOrbitEnabled(false);
      useCameraStore.getState().setFollowEnabled(false);
      flyCamera(detail);
    }

    // ── cameraOrbit ──────────────────────────────────────────────────────────
    function handleCameraOrbit(e: Event) {
      const detail = (e as CustomEvent<{ enabled?: boolean }>).detail;
      const store = useCameraStore.getState();
      const next = detail.enabled ?? !store.orbitEnabled;
      if (next) {
        store.setFollowEnabled(false);
        store.setOrbitEnabled(true);
      } else {
        store.setOrbitEnabled(false);
      }
    }

    // ── cameraTilt ───────────────────────────────────────────────────────────
    function handleCameraTilt(e: Event) {
      const v = viewerRef.current;
      if (!v || v.isDestroyed()) return;
      const detail = (e as CustomEvent<{ delta: number }>).detail;
      const deltaRad = CesiumMath.toRadians(detail.delta);
      // Clamp pitch between -π/2 (nadir) and 0 (horizontal)
      const newPitch = Math.max(-Math.PI / 2, Math.min(0, v.camera.pitch + deltaRad));
      v.camera.setView({
        orientation: { heading: v.camera.heading, pitch: newPitch, roll: v.camera.roll },
      });
      v.scene.requestRender();
    }

    // ── cameraHeading ────────────────────────────────────────────────────────
    function handleCameraHeading(e: Event) {
      const v = viewerRef.current;
      if (!v || v.isDestroyed()) return;
      const detail = (e as CustomEvent<{ delta: number }>).detail;
      const deltaRad = CesiumMath.toRadians(detail.delta);
      v.camera.setView({
        orientation: {
          heading: v.camera.heading + deltaRad,
          pitch: v.camera.pitch,
          roll: v.camera.roll,
        },
      });
      v.scene.requestRender();
    }

    // ── cameraZoom ───────────────────────────────────────────────────────────
    function handleCameraZoom(e: Event) {
      const v = viewerRef.current;
      if (!v || v.isDestroyed()) return;
      const detail = (e as CustomEvent<{ delta: number }>).detail;
      // Use 15% of current height as step so zoom feels proportional at any altitude
      const step = Math.abs(v.camera.positionCartographic.height) * 0.15;
      if (detail.delta > 0) {
        v.camera.zoomIn(step);
      } else {
        v.camera.zoomOut(step);
      }
      v.scene.requestRender();
    }

    // ── cameraLookDown ───────────────────────────────────────────────────────
    function handleCameraLookDown() {
      const v = viewerRef.current;
      if (!v || v.isDestroyed()) return;
      v.camera.setView({
        orientation: { heading: v.camera.heading, pitch: -Math.PI / 2, roll: 0 },
      });
      v.scene.requestRender();
    }

    // ── cameraHorizon ────────────────────────────────────────────────────────
    function handleCameraHorizon() {
      const v = viewerRef.current;
      if (!v || v.isDestroyed()) return;
      v.camera.setView({
        orientation: {
          heading: v.camera.heading,
          pitch: CesiumMath.toRadians(-15),
          roll: 0,
        },
      });
      v.scene.requestRender();
    }

    // ── cameraBookmarkSave ───────────────────────────────────────────────────
    function handleBookmarkSave() {
      const v = viewerRef.current;
      if (!v || v.isDestroyed()) return;
      const pos = v.camera.positionCartographic;
      useCameraStore.getState().saveBookmark({
        longitude: CesiumMath.toDegrees(pos.longitude),
        latitude:  CesiumMath.toDegrees(pos.latitude),
        height:    pos.height,
        heading:   CesiumMath.toDegrees(v.camera.heading),
        pitch:     CesiumMath.toDegrees(v.camera.pitch),
        roll:      CesiumMath.toDegrees(v.camera.roll),
        savedAt:   Date.now(),
      });
    }

    // ── cameraBookmarkRestore ─────────────────────────────────────────────────
    function handleBookmarkRestore() {
      const bookmark = useCameraStore.getState().bookmark;
      if (!bookmark) return;
      useCameraStore.getState().setOrbitEnabled(false);
      useCameraStore.getState().setFollowEnabled(false);
      flyCamera({ ...bookmark, durationSeconds: 2.5 });
    }

    // ── cameraFollowCoords ────────────────────────────────────────────────────
    function handleFollowCoords(e: Event) {
      const detail = (e as CustomEvent<OmniscopeCameraFollowCoordsDetail>).detail;
      followTargetRef.current = detail;
      const store = useCameraStore.getState();
      store.setOrbitEnabled(false);
      store.setFollowTarget(detail);
      store.setFollowEnabled(true);
    }

    // ── cameraFollowStop ──────────────────────────────────────────────────────
    function handleFollowStop() {
      followTargetRef.current = null;
      useCameraStore.getState().setFollowEnabled(false);
      // Release the lookAt constraint so the user can freely navigate again
      const v = viewerRef.current;
      if (v && !v.isDestroyed()) {
        v.camera.lookAtTransform(Matrix4.IDENTITY);
      }
    }

    window.addEventListener('omniscope:flyToPreset',         handleFlyToPreset);
    window.addEventListener('omniscope:flyToCoords',         handleFlyToCoords);
    window.addEventListener('omniscope:cameraOrbit',         handleCameraOrbit);
    window.addEventListener('omniscope:cameraTilt',          handleCameraTilt);
    window.addEventListener('omniscope:cameraHeading',       handleCameraHeading);
    window.addEventListener('omniscope:cameraZoom',          handleCameraZoom);
    window.addEventListener('omniscope:cameraLookDown',      handleCameraLookDown);
    window.addEventListener('omniscope:cameraHorizon',       handleCameraHorizon);
    window.addEventListener('omniscope:cameraBookmarkSave',  handleBookmarkSave);
    window.addEventListener('omniscope:cameraBookmarkRestore', handleBookmarkRestore);
    window.addEventListener('omniscope:cameraFollowCoords',  handleFollowCoords);
    window.addEventListener('omniscope:cameraFollowStop',    handleFollowStop);

    return () => {
      window.removeEventListener('omniscope:flyToPreset',         handleFlyToPreset);
      window.removeEventListener('omniscope:flyToCoords',         handleFlyToCoords);
      window.removeEventListener('omniscope:cameraOrbit',         handleCameraOrbit);
      window.removeEventListener('omniscope:cameraTilt',          handleCameraTilt);
      window.removeEventListener('omniscope:cameraHeading',       handleCameraHeading);
      window.removeEventListener('omniscope:cameraZoom',          handleCameraZoom);
      window.removeEventListener('omniscope:cameraLookDown',      handleCameraLookDown);
      window.removeEventListener('omniscope:cameraHorizon',       handleCameraHorizon);
      window.removeEventListener('omniscope:cameraBookmarkSave',  handleBookmarkSave);
      window.removeEventListener('omniscope:cameraBookmarkRestore', handleBookmarkRestore);
      window.removeEventListener('omniscope:cameraFollowCoords',  handleFollowCoords);
      window.removeEventListener('omniscope:cameraFollowStop',    handleFollowStop);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return null;
}
