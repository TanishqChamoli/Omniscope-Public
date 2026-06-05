/**
 * Shared types for the playback engine.
 *
 * These mirror the response shapes emitted by the proxy's
 * `collapseFlightWindowRows` / `collapseShipWindowRows` helpers and the
 * `/api/flights/window` + `/api/ships/window` HTTP envelopes.
 *
 * Import from this module rather than duplicating inline — it is the single
 * source of truth for everything the engine touches.
 */

// ---------------------------------------------------------------------------
// Bounding box
// ---------------------------------------------------------------------------

/** Geographic bounding box for server-side window query filtering. */
export interface Bbox {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

// ---------------------------------------------------------------------------
// Window API response shapes
// ---------------------------------------------------------------------------

/**
 * A single downsampled flight snapshot from the `/api/flights/window` response.
 * Points within a track are always sorted **oldest → newest** by `ts`.
 */
export interface FlightWindowPoint {
  /** Unix epoch milliseconds. */
  ts: number;
  lat: number;
  lon: number;
  /** Altitude in feet (as recorded by ADS-B), or null if unknown. */
  alt: number | null;
  /** Ground speed in knots, or null. */
  gs: number | null;
  /** Magnetic track / heading in degrees [0, 360), or null. */
  track: number | null;
}

/**
 * A single downsampled vessel snapshot from the `/api/ships/window` response.
 * Points within a track are always sorted **oldest → newest** by `ts`.
 */
export interface ShipWindowPoint {
  /** Unix epoch milliseconds. */
  ts: number;
  lat: number;
  lon: number;
  /** Speed over ground in knots, or null. */
  sog: number | null;
  /** True heading in degrees [0, 360), or null. */
  heading: number | null;
}

/** All sampled positions for a single aircraft over a window chunk. */
export interface FlightTrack {
  /** ICAO 24-bit address (hex, lowercase). */
  hex: string;
  /**
   * Callsign / flight number, if returned by the window endpoint.
   * Currently optional — the proxy may or may not join the flights dimension.
   */
  callsign?: string | null;
  /**
   * ADS-B dbFlags bitmask from the flights dimension table (1=military, 2=interesting).
   * Defaults to 0 (normal) when absent.
   */
  dbFlags?: number;
  /**
   * Transponder squawk code (e.g. `"7700"`), if the window endpoint joins it.
   * Currently optional — the proxy does not yet project squawk into the window
   * query, so this is `undefined` in practice. Threaded through so the
   * emergency-squawks highlight works end-to-end the moment the data is wired.
   */
  squawk?: string | null;
  /** Points sorted ascending by `ts`. */
  points: FlightWindowPoint[];
}

/** All sampled positions for a single vessel over a window chunk. */
export interface ShipTrack {
  /** 9-digit Maritime Mobile Service Identity string. */
  mmsi: string;
  /**
   * Vessel name, if returned by the window endpoint.
   * Currently optional — the proxy may or may not join the ships dimension.
   */
  name?: string | null;
  /**
   * Raw AIS vessel type code (0–99) from the ships dimension table.
   * Used by the playback layer to classify the ship and apply `shipTypeFilters`.
   * Null when the vessel has no static data entry.
   */
  shipTypeCode?: number | null;
  /** Points sorted ascending by `ts`. */
  points: ShipWindowPoint[];
}

/** Full HTTP envelope returned by `GET /api/flights/window`. */
export interface FlightWindowResponse {
  /** ISO 8601 start of the queried window. */
  start: string;
  /** ISO 8601 end of the queried window. */
  end: string;
  bucketSec: number;
  bbox: Bbox | null;
  /** Total number of aircraft tracks returned. */
  total: number;
  tracks: FlightTrack[];
}

/** Full HTTP envelope returned by `GET /api/ships/window`. */
export interface ShipWindowResponse {
  /** ISO 8601 start of the queried window. */
  start: string;
  /** ISO 8601 end of the queried window. */
  end: string;
  bucketSec: number;
  bbox: Bbox | null;
  /** Total number of vessel tracks returned. */
  total: number;
  tracks: ShipTrack[];
}

// ---------------------------------------------------------------------------
// Interpolated positions (output of buildFlightPositionsAt / buildShipPositionsAt)
// ---------------------------------------------------------------------------

/** Linearly interpolated flight position at a specific epoch ms. */
export interface InterpolatedFlightPosition {
  /** ICAO 24-bit hex (lowercase) — matches {@link FlightTrack.hex}. */
  id: string;
  kind: 'flight';
  lat: number;
  lon: number;
  alt: number | null;
  gs: number | null;
  track: number | null;
  /** Callsign / flight number from the source track, if available. */
  callsign?: string | null;
  /** ADS-B dbFlags bitmask (1=military, 2=interesting). Defaults to 0. */
  dbFlags?: number;
  /**
   * Transponder squawk code threaded from {@link FlightTrack.squawk}, if
   * available. Used by the emergency-squawks highlight overlay in playback mode.
   */
  squawk?: string | null;
}

/** Linearly interpolated vessel position at a specific epoch ms. */
export interface InterpolatedShipPosition {
  /** MMSI string — matches {@link ShipTrack.mmsi}. */
  id: string;
  kind: 'ship';
  lat: number;
  lon: number;
  sog: number | null;
  heading: number | null;
  /** Vessel name from the source track, if available. */
  name?: string | null;
  /**
   * Raw AIS vessel type code (0–99) threaded from the source track.
   * Passed through from `ShipTrack.shipTypeCode`; used by `PlaybackLayer` to
   * classify the ship category and apply `shipTypeFilters`.
   */
  shipTypeCode?: number | null;
}

/** Union of all interpolated entity positions. */
export type InterpolatedPosition = InterpolatedFlightPosition | InterpolatedShipPosition;

// ---------------------------------------------------------------------------
// Interpolation worker message protocol
// Used by interpolation.worker.ts and createInterpolationWorker.ts
// ---------------------------------------------------------------------------

/** Load a new chunk of tracks into the worker's in-memory state. */
export interface LoadTracksMessage {
  type: 'load';
  /** Identifies the loaded chunk (ISO 8601 chunk start, used in responses). */
  chunkKey: string;
  flightTracks: FlightTrack[];
  shipTracks: ShipTrack[];
}

/** Request interpolated positions at epoch ms `t`. */
export interface TickMessage {
  type: 'tick';
  /** Target epoch milliseconds. */
  t: number;
}

/** Messages the main thread sends TO the worker. */
export type WorkerInMessage = LoadTracksMessage | TickMessage;

/** Interpolated positions response emitted BY the worker. */
export interface PositionsResultMessage {
  type: 'positions';
  /** Echo of the requested epoch ms. */
  t: number;
  /** Echo of the loaded chunk key (for correlation). */
  chunkKey: string;
  flights: InterpolatedFlightPosition[];
  ships: InterpolatedShipPosition[];
}

/** Messages the worker sends TO the main thread. */
export type WorkerOutMessage = PositionsResultMessage;
