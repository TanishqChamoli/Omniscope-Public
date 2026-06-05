/**
 * Cesium-aware glue between the live camera and the pure viewport geometry
 * helpers in {@link ./bbox}.
 *
 * This is the ONLY viewport module that imports Cesium. It reads the camera's
 * current view rectangle and converts it into a {@link ViewportGeometry} that
 * the flights/ships polling hooks and render layers consume via
 * `useViewportStore`.
 */

import { Math as CesiumMath, type Viewer as CesiumViewer } from 'cesium';
import { deriveViewportGeometry, type Bbox, type ViewportGeometry } from './bbox';

/** Full-globe bounding box, used when the camera can't resolve a finite rect. */
const WHOLE_GLOBE_BBOX: Bbox = { minLat: -90, maxLat: 90, minLon: -180, maxLon: 180 };

/**
 * Compute the current viewport geometry from a Cesium viewer's camera.
 *
 * Uses `camera.computeViewRectangle(globe.ellipsoid)` to get the visible
 * lat/lon rectangle. When the camera is looking at the limb or off into space
 * (no finite intersection) the method returns `undefined`; in that case we fall
 * back to a whole-globe geometry so callers can degrade to a capped global
 * fetch rather than fetching nothing.
 *
 * The returned geometry is always non-null and carries:
 *  - `bbox`: the unexpanded visible rectangle (render cull)
 *  - `fetchBbox`: the margin-expanded rectangle (fetch bounds)
 *  - `center` + `radiusNm`: a point-query approximation of the view
 *  - `wholeGlobe`: true when zoomed far enough out to treat as global
 *
 * @param viewer - The Cesium viewer whose camera to inspect
 * @returns Derived viewport geometry (whole-globe fallback when unresolvable)
 */
export function computeViewportGeometry(viewer: CesiumViewer): ViewportGeometry {
  const ellipsoid = viewer.scene.globe.ellipsoid;
  const rect = viewer.camera.computeViewRectangle(ellipsoid);

  if (!rect) {
    return deriveViewportGeometry(WHOLE_GLOBE_BBOX);
  }

  const bbox: Bbox = {
    minLat: CesiumMath.toDegrees(rect.south),
    maxLat: CesiumMath.toDegrees(rect.north),
    // Cesium Rectangle west/east are in [-pi, pi]; a rect crossing the
    // antimeridian has west > east, which maps directly onto our Bbox
    // convention (minLon > maxLon).
    minLon: CesiumMath.toDegrees(rect.west),
    maxLon: CesiumMath.toDegrees(rect.east),
  };

  // Guard against a degenerate/inverted-latitude rect (can occur at extreme
  // pitch): fall back to whole-globe rather than emitting a nonsensical bbox.
  if (!(bbox.maxLat > bbox.minLat)) {
    return deriveViewportGeometry(WHOLE_GLOBE_BBOX);
  }

  return deriveViewportGeometry(bbox);
}
