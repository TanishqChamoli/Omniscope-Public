/**
 * Pure camera-height helpers for the unified-search fly-to wiring.
 *
 * Kept DOM-free and dependency-light so the bounding-box fitting math is unit
 * testable. The SearchBox uses these to turn a selected place / satellite into a
 * sensible `omniscope:flyToCoords` height.
 */
import type { PlaceResult } from './types';

/** Approximate metres per degree of latitude (mean Earth radius). */
const METERS_PER_DEGREE = 111_320;

/** Padding factor so a fitted bounding box sits comfortably inside the view. */
const FIT_PADDING = 1.6;

/** Lower clamp for any fitted height (metres) — avoids diving into the ground. */
const MIN_FIT_HEIGHT_M = 5_000;
/** Upper clamp for any fitted height (metres) — avoids zooming past the globe. */
const MAX_FIT_HEIGHT_M = 20_000_000;

/** Default fly-to height (metres) for a place with no bounding box (a point). */
export const DEFAULT_PLACE_HEIGHT_M = 120_000;

/**
 * Camera height (metres) that frames a Nominatim `[south, north, west, east]` box.
 *
 * Takes the larger of the latitude / longitude spans (≈111 km per degree) with
 * padding so the whole box is comfortably visible, then clamps to a sane range.
 * Longitude spans are scaled by cos(latitude) so high-latitude boxes — whose
 * degrees of longitude are physically narrower — aren't over-zoomed.
 *
 * @param bbox `[south, north, west, east]` in degrees.
 * @returns A clamped camera height in metres.
 */
export function heightForBbox(bbox: [number, number, number, number]): number {
  const [south, north, west, east] = bbox;
  const latSpan = Math.abs(north - south);
  const midLat = (north + south) / 2;
  const lonSpan = Math.abs(east - west) * Math.cos((midLat * Math.PI) / 180);
  const spanDeg = Math.max(latSpan, lonSpan);
  const height = spanDeg * METERS_PER_DEGREE * FIT_PADDING;
  return Math.min(MAX_FIT_HEIGHT_M, Math.max(MIN_FIT_HEIGHT_M, height));
}

/**
 * Fly-to height (metres) for a place: fits its bounding box when present,
 * otherwise a fixed default suitable for a point of interest.
 *
 * @param place        The selected place result.
 * @param defaultHeight Height for box-less point places (default {@link DEFAULT_PLACE_HEIGHT_M}).
 */
export function heightForPlace(
  place: PlaceResult,
  defaultHeight: number = DEFAULT_PLACE_HEIGHT_M,
): number {
  return place.bbox ? heightForBbox(place.bbox) : defaultHeight;
}

/**
 * Fly-to camera height (metres) for a satellite at a given orbital altitude.
 *
 * Mirrors the SatelliteInspector heuristic — roughly twice the orbital altitude
 * with a floor so very low passes (or a zero/garbage altitude) stay framed.
 *
 * @param altitudeKm Orbital altitude in km.
 */
export function satelliteFlyHeight(altitudeKm: number): number {
  return Math.max(altitudeKm * 2, 1500) * 1000;
}
