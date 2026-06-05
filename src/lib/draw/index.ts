export type { LatLon, PathSegment, CrossingSide } from './geometry';
export {
  haversineKm,
  distanceKm,
  kmToNm,
  bearingDeg,
  bearingBetween,
  cardinal8,
  pathDistanceKm,
  pathSegments,
  greatCircleKm,
  unwrapLon,
  segmentsIntersect,
  classifyCrossingSide,
  crossingHeadingDeg,
  pointInPolygon,
  pointInRing,
  ringCentroid,
} from './geometry';

export type {
  GeofenceEntityKind,
  InsideEntity,
  GeofenceMember,
  ReconcileResult,
  DwellMember,
} from './geofence';
export { reconcileMembers, countByType, longestDwell } from './geofence';

export type { ChokepointPreset } from './chokepoints';
export { CHOKEPOINT_PRESETS, getChokepointPreset } from './chokepoints';

export type {
  WireSegment,
  TripwireEntityType,
  TripwireSample,
  DetectedCrossing,
  DetectResult,
} from './tripwire';
export { lineToSegments, detectCrossings } from './tripwire';
