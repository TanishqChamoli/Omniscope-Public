import type { SatRec } from 'satellite.js';

export type SatelliteCategory = 'active' | 'stations' | 'starlink' | 'visual';

export interface SatelliteRecord {
  noradId: number;
  name: string;
  category?: SatelliteCategory;
  satrec: SatRec;
}

export interface PropagatedPosition {
  noradId: number;
  longitude: number;
  latitude: number;
  altitude: number;
  velocityKmS: number;
}

/**
 * Packed Float32Array layout for efficient worker → main-thread transfer.
 * Each satellite occupies 5 consecutive floats:
 * [noradId, longitude, latitude, altitude, velocityKmS]
 */
export const FLOATS_PER_SATELLITE = 5;

export interface PropagationResult {
  positions: Float32Array;
  count: number;
  propagatedAt: number;
}

export interface WorkerRequest {
  type: 'propagate';
  tleJsonRecords: TLEJsonRecord[];
  currentTime: number;
}

export interface WorkerResponse {
  type: 'propagation-result';
  positions: Float32Array;
  count: number;
  propagatedAt: number;
}

/**
 * Request the worker to compute a full orbital path for one satellite.
 */
export interface ComputeOrbitRequest {
  type: 'computeOrbit';
  tleRecord: TLEJsonRecord;
  periodMs: number;
  sampleStepMs: number;
  startTime: number;
}

/**
 * Worker response containing the computed orbit path positions.
 * Packed Float64Array of [lon, lat, altKm, lon, lat, altKm, ...].
 */
export interface ComputeOrbitResponse {
  type: 'orbit-result';
  noradId: number;
  positions: Float64Array;
  pointCount: number;
}

/**
 * Raw CelesTrak OMM JSON record as returned by the GP API.
 * This is the shape used for serialization to/from the worker and IndexedDB.
 */
export interface TLEJsonRecord {
  OBJECT_NAME: string;
  OBJECT_ID: string;
  EPOCH: string;
  MEAN_MOTION: number;
  ECCENTRICITY: number;
  INCLINATION: number;
  RA_OF_ASC_NODE: number;
  ARG_OF_PERICENTER: number;
  MEAN_ANOMALY: number;
  EPHEMERIS_TYPE: number;
  CLASSIFICATION_TYPE: string;
  NORAD_CAT_ID: number;
  ELEMENT_SET_NO: number;
  REV_AT_EPOCH: number;
  BSTAR: number;
  MEAN_MOTION_DOT: number;
  MEAN_MOTION_DDOT: number;
}

/**
 * Request the worker to compute a full orbital path for one satellite.
 */
export interface ComputeOrbitRequest {
  type: 'computeOrbit';
  tleRecord: TLEJsonRecord;
  periodMs: number;
  sampleStepMs: number;
  startTime: number;
}

/**
 * Worker response containing the computed orbit path positions.
 * Packed Float64Array of [lon, lat, altKm, lon, lat, altKm, ...].
 */
export interface ComputeOrbitResponse {
  type: 'orbit-result';
  noradId: number;
  positions: Float64Array;
  pointCount: number;
}
