import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * A saved camera vantage point — geographic position + orientation.
 * Persisted to localStorage so users get it back after page reload.
 */
export interface CameraBookmark {
  longitude: number;
  latitude: number;
  height: number;
  heading: number;
  pitch: number;
  roll: number;
  /** Human-readable timestamp of when this was saved */
  savedAt: number;
}

/**
 * Target for follow mode — coordinates the camera continuously tracks.
 * Updated by the `omniscope:cameraFollowCoords` event.
 */
export interface CameraFollowTarget {
  lat: number;
  lon: number;
  /** Height offset above the target in metres (default 5000) */
  height?: number;
  /** Camera pitch in degrees (default -45) */
  pitch?: number;
}

interface CameraState {
  /** When true the CameraController runs a continuous orbit RAF loop */
  orbitEnabled: boolean;
  /** When true the CameraController locks onto followTarget coordinates */
  followEnabled: boolean;
  /** Current follow target — set by omniscope:cameraFollowCoords */
  followTarget: CameraFollowTarget | null;
  /** User-saved bookmark — persisted across reloads */
  bookmark: CameraBookmark | null;

  // ── Actions ────────────────────────────────────────────────────────────────
  setOrbitEnabled: (v: boolean) => void;
  toggleOrbit: () => void;
  setFollowEnabled: (v: boolean) => void;
  toggleFollow: () => void;
  setFollowTarget: (target: CameraFollowTarget | null) => void;
  saveBookmark: (bm: CameraBookmark) => void;
  clearBookmark: () => void;
}

export const useCameraStore = create<CameraState>()(
  persist(
    (set, get) => ({
      orbitEnabled: false,
      followEnabled: false,
      followTarget: null,
      bookmark: null,

      setOrbitEnabled: (v) => set({ orbitEnabled: v }),
      toggleOrbit: () => {
        const next = !get().orbitEnabled;
        set({ orbitEnabled: next });
        // Starting orbit always stops follow
        if (next) set({ followEnabled: false });
      },
      setFollowEnabled: (v) => set({ followEnabled: v }),
      toggleFollow: () => {
        const next = !get().followEnabled;
        set({ followEnabled: next });
        // Starting follow always stops orbit
        if (next) set({ orbitEnabled: false });
      },
      setFollowTarget: (target) => set({ followTarget: target }),
      saveBookmark: (bm) => set({ bookmark: bm }),
      clearBookmark: () => set({ bookmark: null }),
    }),
    {
      name: 'omniscope-camera-prefs',
      // Only bookmark needs to survive page reloads; mode flags always reset to off
      partialize: (s) => ({ bookmark: s.bookmark }),
    }
  )
);
