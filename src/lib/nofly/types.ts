/**
 * Represents a no-fly zone (restricted airspace) displayed on the globe.
 *
 * @property id - Unique identifier for the zone
 * @property name - Human-readable name (e.g. "Area 51", "P-56A Washington DC")
 * @property type - Category of restriction
 * @property description - Brief explanation of the restriction
 * @property polygon - Array of [longitude, latitude] coordinate pairs forming the zone boundary
 * @property source - Whether this is a hard-coded static zone or a live TFR
 * @property severity - How critical the restriction is (1 = advisory, 5 = shoot-down)
 */
export interface NoFlyZone {
  id: string;
  name: string;
  type: 'military' | 'political' | 'civilian' | 'temporary';
  description: string;
  polygon: [number, number][]; // [lon, lat][]
  source: 'static' | 'tfr';
  severity: 1 | 2 | 3 | 4 | 5;
}

/**
 * Raw TFR entry from the FAA TFR list endpoint.
 * Only the fields we use for rendering.
 */
export interface RawTfrEntry {
  NOTAM_ID: string;
  NAME?: string;
  TYPE?: string;
  FACILITYNAME?: string;
  STATE?: string;
  EFFECTIVEDATE?: string;
  EXPIREDATE?: string;
  COORDINATES?: string; // "lat,lon" center point
  RADIUS?: string;      // nautical miles
}

/**
 * Shape of the static-zones.json file.
 */
export type StaticZonesFile = NoFlyZone[];
