import { useCallback } from 'react';

/**
 * Explicit fly-to coordinates — decoupled from the `CameraPreset` shape so
 * that callers don't need to supply `icon`, `group`, or other preset-only fields.
 */
export type FlyToCoords = {
  longitude: number;
  latitude: number;
  height: number;
  heading?: number;
  pitch?: number;
  durationSeconds?: number;
};

type FlyToTarget = FlyToCoords | { presetId: string };

/**
 * Hook that returns a function to trigger camera fly-to animations.
 *
 * Can fly to either a named preset (by ID) or arbitrary coordinates.
 *
 * @example
 * ```tsx
 * const flyTo = useFlyTo();
 * flyTo({ presetId: 'nyc' });
 * flyTo({ longitude: -73.9, latitude: 40.7, height: 5000 });
 * ```
 */
export function useFlyTo() {
  return useCallback((target: FlyToTarget) => {
    if ('presetId' in target) {
      window.dispatchEvent(
        new CustomEvent('omniscope:flyToPreset', { detail: target }),
      );
    } else {
      window.dispatchEvent(
        new CustomEvent('omniscope:flyToCoords', { detail: target }),
      );
    }
  }, []);
}
