/**
 * Shared types for unified search.
 *
 * This module is PURE (no DOM, no store, no Cesium runtime imports) so the
 * ranking, entity-index, and Nominatim normalizer built on top of it can be
 * unit-tested in a plain Node environment. Only `import type` is used for the
 * entity shapes, which is erased at compile time.
 */

/** The locally-indexed live entity kinds searchable from the in-memory stores. */
export type EntityKind = 'flight' | 'ship' | 'satellite' | 'port';

/** Every kind a unified-search result can have (entities + geocoded places). */
export type SearchResultKind = EntityKind | 'place';

/**
 * A searchable entity candidate built from the live stores.
 *
 * Candidates are plain data so {@link rankEntities} stays pure and testable.
 * `terms` holds every lowercased string the query is matched against (primary
 * label, identifier, and any aliases) — precomputed once when the index is
 * built so per-keystroke ranking only does cheap string comparisons.
 */
export interface EntityCandidate {
  kind: EntityKind;
  /** Stable id: `icao24` (flight), `mmsi` (ship), `String(noradId)` (satellite), port id (port). */
  id: string;
  /** Primary display label (callsign / vessel name / satellite name). */
  label: string;
  /** Secondary identifier shown dimmed (hex / MMSI / `NORAD <id>`). */
  sublabel: string;
  /** Lowercased searchable terms (label, identifier, aliases). Precomputed. */
  terms: string[];
  /**
   * Current latitude in degrees, or `null` when no live position is known
   * (e.g. a satellite whose TLE was filtered out of the current propagation).
   * Resolved lazily at select-time for satellites — see {@link getSatellitePosition}.
   */
  lat: number | null;
  /** Current longitude in degrees, or `null` (see {@link EntityCandidate.lat}). */
  lon: number | null;
  /** Satellite altitude in km, used to derive a fly-to height; absent for surface entities. */
  altitudeKm?: number;
}

/** An entity candidate plus the match score assigned by {@link rankEntities}. */
export interface RankedEntity extends EntityCandidate {
  /** Match tier (higher = better). See the `SCORE_*` constants in `ranking.ts`. */
  score: number;
}

/**
 * A geocoded place result, normalized from a Nominatim search response.
 *
 * `bbox` follows Nominatim's own ordering — `[south, north, west, east]` in
 * degrees — and is present only when the provider supplies a bounding box.
 */
export interface PlaceResult {
  kind: 'place';
  /** Stable id (Nominatim `place_id` as string, or a `lat,lon` fallback). */
  id: string;
  /** Human-readable display name. */
  label: string;
  /** Latitude in degrees (-90..90). */
  lat: number;
  /** Longitude in degrees (-180..180). */
  lon: number;
  /** `[south, north, west, east]` in degrees, when Nominatim supplies a box. */
  bbox?: [number, number, number, number];
}
