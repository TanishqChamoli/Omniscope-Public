/**
 * Preset choke-point polygons for the GEOFENCE zone-watch tool.
 *
 * A choke-point monitor is *just a geofence with a fixed polygon and a fixed
 * name* — toggling one ON adds a {@link import('@/store/useGeofenceStore').Geofence}
 * with `source: 'chokepoint'`, and the same {@link import('@/components/draw/GeofenceWatcher')}
 * counts throughput through it. No bespoke logic.
 *
 * Each polygon is an **approximate bounding box** around the navigable strait /
 * canal — generous enough to catch transiting traffic, not a precise maritime
 * boundary. Vertices are ordered counter-clockwise; winding is irrelevant to the
 * ray-cast {@link import('./geometry').pointInPolygon} test that consumes them.
 */

import type { LatLon } from './geometry';

/** A named, fixed choke-point polygon that can be toggled on as a geofence. */
export interface ChokepointPreset {
  /** Stable id (used to derive the zone id `cp-<id>` and dedupe toggles). */
  id: string;
  /** Display name shown on the globe label and in the panel. */
  name: string;
  /** Short descriptor of what the zone covers. */
  blurb: string;
  /** Bounding polygon vertices (decimal degrees), implicitly closed. */
  ring: LatLon[];
}

/**
 * The bundled choke-point presets — five of the world's busiest maritime /
 * air-corridor pinch points. Coordinates are hand-tuned approximate bounds.
 */
export const CHOKEPOINT_PRESETS: readonly ChokepointPreset[] = [
  {
    id: 'hormuz',
    name: 'Strait of Hormuz',
    blurb: 'Persian Gulf ↔ Gulf of Oman',
    ring: [
      { lat: 25.8, lon: 55.9 },
      { lat: 27.1, lon: 56.3 },
      { lat: 26.8, lon: 57.1 },
      { lat: 25.6, lon: 56.7 },
    ],
  },
  {
    id: 'malacca',
    name: 'Strait of Malacca',
    blurb: 'Andaman Sea ↔ South China Sea',
    ring: [
      { lat: 5.9, lon: 97.9 },
      { lat: 6.2, lon: 100.1 },
      { lat: 1.0, lon: 103.9 },
      { lat: 0.6, lon: 102.9 },
      { lat: 4.6, lon: 98.0 },
    ],
  },
  {
    id: 'suez',
    name: 'Suez Canal',
    blurb: 'Mediterranean ↔ Red Sea approaches',
    ring: [
      { lat: 31.5, lon: 32.20 },
      { lat: 31.5, lon: 32.46 },
      { lat: 29.8, lon: 32.66 },
      { lat: 29.8, lon: 32.46 },
    ],
  },
  {
    id: 'bosphorus',
    name: 'Bosphorus Strait',
    blurb: 'Black Sea ↔ Sea of Marmara',
    ring: [
      { lat: 41.28, lon: 28.94 },
      { lat: 41.28, lon: 29.18 },
      { lat: 40.96, lon: 29.12 },
      { lat: 40.96, lon: 28.96 },
    ],
  },
  {
    id: 'panama',
    name: 'Panama Canal',
    blurb: 'Atlantic ↔ Pacific transit',
    ring: [
      { lat: 9.47, lon: -80.02 },
      { lat: 9.47, lon: -79.48 },
      { lat: 8.84, lon: -79.42 },
      { lat: 8.84, lon: -79.98 },
    ],
  },
] as const;

/** Look up a preset by id. */
export function getChokepointPreset(id: string): ChokepointPreset | undefined {
  return CHOKEPOINT_PRESETS.find((p) => p.id === id);
}
