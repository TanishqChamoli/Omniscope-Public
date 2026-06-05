/**
 * Ship metadata helpers: AIS navigational-status labels, MID→country flag
 * resolution, course cardinal directions, activity heuristics, and track-
 * distance math.
 *
 * All functions here are pure so they can be unit-tested without a DOM.
 */

import type { ShipType } from './types';
import type { TrackPoint } from '@/store/useShipsStore';

/**
 * Human-readable labels for AIS navigational status codes (0-15).
 *
 * @see ITU-R M.1371 message 1/2/3 "Navigational status" field.
 */
export const NAV_STATUS_LABELS: Record<number, string> = {
  0: 'Under way using engine',
  1: 'At anchor',
  2: 'Not under command',
  3: 'Restricted manoeuvrability',
  4: 'Constrained by draught',
  5: 'Moored',
  6: 'Aground',
  7: 'Engaged in fishing',
  8: 'Under way sailing',
  9: 'Reserved (HSC)',
  10: 'Reserved (WIG)',
  11: 'Towing astern',
  12: 'Pushing ahead / towing alongside',
  13: 'Reserved',
  14: 'AIS-SART / MOB / EPIRB',
  15: 'Undefined / default',
};

/** Resolve an AIS navigational status code to a label (falls back gracefully). */
export function navStatusLabel(code: number): string {
  return NAV_STATUS_LABELS[code] ?? `Unknown (${code})`;
}

/** Country resolved from a vessel's Maritime Identification Digits (MID). */
export interface MidCountry {
  /** ISO 3166-1 alpha-2 code used to derive the flag emoji. */
  code: string;
  /** Display name. */
  name: string;
}

/**
 * Maritime Identification Digits (first 3 digits of an MMSI) → country.
 *
 * Covers the largest flag states and maritime nations. Not exhaustive — many
 * MIDs share a country, so multiple keys map to the same {@link MidCountry}.
 *
 * @see https://www.itu.int/en/ITU-R/terrestrial/fmd/Pages/mid.aspx
 */
export const MID_COUNTRIES: Record<number, MidCountry> = {
  // North America
  338: { code: 'US', name: 'United States' },
  366: { code: 'US', name: 'United States' },
  367: { code: 'US', name: 'United States' },
  368: { code: 'US', name: 'United States' },
  369: { code: 'US', name: 'United States' },
  303: { code: 'US', name: 'United States (Alaska)' },
  316: { code: 'CA', name: 'Canada' },
  345: { code: 'MX', name: 'Mexico' },
  // Flag-of-convenience states
  351: { code: 'PA', name: 'Panama' },
  352: { code: 'PA', name: 'Panama' },
  353: { code: 'PA', name: 'Panama' },
  354: { code: 'PA', name: 'Panama' },
  355: { code: 'PA', name: 'Panama' },
  356: { code: 'PA', name: 'Panama' },
  357: { code: 'PA', name: 'Panama' },
  370: { code: 'PA', name: 'Panama' },
  371: { code: 'PA', name: 'Panama' },
  372: { code: 'PA', name: 'Panama' },
  373: { code: 'PA', name: 'Panama' },
  374: { code: 'PA', name: 'Panama' },
  636: { code: 'LR', name: 'Liberia' },
  637: { code: 'LR', name: 'Liberia' },
  538: { code: 'MH', name: 'Marshall Islands' },
  308: { code: 'BS', name: 'Bahamas' },
  309: { code: 'BS', name: 'Bahamas' },
  311: { code: 'BS', name: 'Bahamas' },
  304: { code: 'AG', name: 'Antigua & Barbuda' },
  305: { code: 'AG', name: 'Antigua & Barbuda' },
  310: { code: 'BM', name: 'Bermuda' },
  319: { code: 'KY', name: 'Cayman Islands' },
  215: { code: 'MT', name: 'Malta' },
  229: { code: 'MT', name: 'Malta' },
  248: { code: 'MT', name: 'Malta' },
  249: { code: 'MT', name: 'Malta' },
  256: { code: 'MT', name: 'Malta' },
  209: { code: 'CY', name: 'Cyprus' },
  210: { code: 'CY', name: 'Cyprus' },
  212: { code: 'CY', name: 'Cyprus' },
  // Europe
  232: { code: 'GB', name: 'United Kingdom' },
  233: { code: 'GB', name: 'United Kingdom' },
  234: { code: 'GB', name: 'United Kingdom' },
  235: { code: 'GB', name: 'United Kingdom' },
  236: { code: 'GI', name: 'Gibraltar' },
  211: { code: 'DE', name: 'Germany' },
  218: { code: 'DE', name: 'Germany' },
  226: { code: 'FR', name: 'France' },
  227: { code: 'FR', name: 'France' },
  228: { code: 'FR', name: 'France' },
  244: { code: 'NL', name: 'Netherlands' },
  245: { code: 'NL', name: 'Netherlands' },
  246: { code: 'NL', name: 'Netherlands' },
  205: { code: 'BE', name: 'Belgium' },
  224: { code: 'ES', name: 'Spain' },
  225: { code: 'ES', name: 'Spain' },
  263: { code: 'PT', name: 'Portugal' },
  255: { code: 'PT', name: 'Portugal (Madeira)' },
  204: { code: 'PT', name: 'Portugal (Azores)' },
  247: { code: 'IT', name: 'Italy' },
  237: { code: 'GR', name: 'Greece' },
  239: { code: 'GR', name: 'Greece' },
  240: { code: 'GR', name: 'Greece' },
  241: { code: 'GR', name: 'Greece' },
  257: { code: 'NO', name: 'Norway' },
  258: { code: 'NO', name: 'Norway' },
  259: { code: 'NO', name: 'Norway' },
  265: { code: 'SE', name: 'Sweden' },
  266: { code: 'SE', name: 'Sweden' },
  219: { code: 'DK', name: 'Denmark' },
  220: { code: 'DK', name: 'Denmark' },
  230: { code: 'FI', name: 'Finland' },
  261: { code: 'PL', name: 'Poland' },
  271: { code: 'TR', name: 'Turkey' },
  272: { code: 'UA', name: 'Ukraine' },
  273: { code: 'RU', name: 'Russia' },
  250: { code: 'IE', name: 'Ireland' },
  251: { code: 'IS', name: 'Iceland' },
  // Asia-Pacific
  412: { code: 'CN', name: 'China' },
  413: { code: 'CN', name: 'China' },
  414: { code: 'CN', name: 'China' },
  477: { code: 'HK', name: 'Hong Kong' },
  416: { code: 'TW', name: 'Taiwan' },
  431: { code: 'JP', name: 'Japan' },
  432: { code: 'JP', name: 'Japan' },
  440: { code: 'KR', name: 'South Korea' },
  441: { code: 'KR', name: 'South Korea' },
  563: { code: 'SG', name: 'Singapore' },
  564: { code: 'SG', name: 'Singapore' },
  565: { code: 'SG', name: 'Singapore' },
  566: { code: 'SG', name: 'Singapore' },
  567: { code: 'TH', name: 'Thailand' },
  574: { code: 'VN', name: 'Vietnam' },
  533: { code: 'MY', name: 'Malaysia' },
  525: { code: 'ID', name: 'Indonesia' },
  548: { code: 'PH', name: 'Philippines' },
  419: { code: 'IN', name: 'India' },
  503: { code: 'AU', name: 'Australia' },
  512: { code: 'NZ', name: 'New Zealand' },
  // Middle East / Africa
  470: { code: 'AE', name: 'United Arab Emirates' },
  403: { code: 'SA', name: 'Saudi Arabia' },
  422: { code: 'IR', name: 'Iran' },
  622: { code: 'EG', name: 'Egypt' },
  601: { code: 'ZA', name: 'South Africa' },
  // South America
  710: { code: 'BR', name: 'Brazil' },
  701: { code: 'AR', name: 'Argentina' },
  725: { code: 'CL', name: 'Chile' },
};

/**
 * Resolve the registered country for an MMSI via its first three digits (MID).
 *
 * @param mmsi - 9-digit MMSI string
 * @returns the {@link MidCountry} or `null` if the MID is unknown
 */
export function midCountry(mmsi: string): MidCountry | null {
  if (mmsi.length < 3) return null;
  const mid = Number.parseInt(mmsi.slice(0, 3), 10);
  if (Number.isNaN(mid)) return null;
  return MID_COUNTRIES[mid] ?? null;
}

/**
 * Convert an ISO 3166-1 alpha-2 country code into its flag emoji.
 * Uses Unicode regional indicator symbols.
 */
export function flagEmoji(code: string): string {
  if (code.length !== 2) return '🏳️';
  const A = 0x1f1e6;
  const chars = [...code.toUpperCase()].map((c) => A + (c.charCodeAt(0) - 65));
  return String.fromCodePoint(...chars);
}

const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

/** Convert a compass bearing in degrees to an 8-point cardinal direction. */
export function cardinalDirection(deg: number): string {
  const normalized = ((deg % 360) + 360) % 360;
  return CARDINALS[Math.round(normalized / 45) % 8]!;
}

/** Emoji + label for a ship type; `other` collapses to "Unknown". */
export function shipTypeDisplay(type: ShipType): { emoji: string; label: string } {
  switch (type) {
    case 'cargo': return { emoji: '📦', label: 'Cargo' };
    case 'tanker': return { emoji: '🛢️', label: 'Tanker' };
    case 'passenger': return { emoji: '🛳️', label: 'Passenger' };
    case 'fishing': return { emoji: '🎣', label: 'Fishing' };
    case 'tug': return { emoji: '🚢', label: 'Tug' };
    case 'military': return { emoji: '🪖', label: 'Military' };
    case 'sailing': return { emoji: '⛵', label: 'Sailing' };
    case 'pleasure': return { emoji: '🛥️', label: 'Pleasure craft' };
    case 'hsc': return { emoji: '🚤', label: 'High-speed craft' };
    default: return { emoji: '❓', label: 'Unknown' };
  }
}

/** Activity descriptor derived purely from speed over ground (knots). */
export function activityFromSpeed(sog: number): { label: string; emoji: string } {
  if (sog < 0.5) return { label: 'Anchored', emoji: '⚓' };
  if (sog < 3) return { label: 'Maneuvering', emoji: '🔄' };
  if (sog < 15) return { label: 'Cruising', emoji: '➡️' };
  return { label: 'Fast transit', emoji: '⚡' };
}

const EARTH_RADIUS_KM = 6371;

/** Great-circle distance between two lat/lon points in kilometres (haversine). */
export function haversineKm(
  aLat: number,
  aLon: number,
  bLat: number,
  bLon: number,
): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const lat1 = toRad(aLat);
  const lat2 = toRad(bLat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Total distance travelled along a sequence of track points, in kilometres. */
export function trackDistanceKm(points: TrackPoint[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    total += haversineKm(a.lat, a.lon, b.lat, b.lon);
  }
  return total;
}

/**
 * Maximum physically plausible ship speed in knots.
 *
 * Used by {@link trackDistanceKmSane} to reject GPS-spoofed or erroneous
 * position jumps. The fastest conventional ships (navy vessels, some HSC
 * ferries) top out around 50 kn; 60 kn gives a comfortable safety margin
 * while still catching blatant spoofing (e.g. 102 kn, 846 kn artefacts).
 */
export const MAX_SHIP_SPEED_KN = 60;

/** Return value of {@link trackDistanceKmSane}. */
export interface SaneTrackResult {
  /** Accumulated haversine distance over valid (non-outlier) segments, in km. */
  distanceKm: number;
  /** Number of consecutive-point segments that passed the speed gate. */
  validSegments: number;
  /**
   * Number of segments rejected because their implied speed exceeded
   * `maxSpeedKn` or had a non-positive time delta (duplicate / reordered fixes).
   */
  rejectedSegments: number;
}

/**
 * Total track distance with outlier-segment rejection.
 *
 * Any segment whose implied speed (haversine distance ÷ elapsed time) exceeds
 * `maxSpeedKn` is treated as a GPS-spoofed or erroneous position jump and
 * excluded from both the cumulative distance and the valid-segment count.
 * Segments with a non-positive time delta (duplicate or out-of-order
 * timestamps) are also skipped.
 *
 * @param points    Ordered track points, oldest first. Must carry `t` (ms epoch).
 * @param maxSpeedKn  Maximum plausible speed in knots (default: {@link MAX_SHIP_SPEED_KN}).
 * @returns Distance in kilometres (sane segments only) plus segment counts.
 *
 * @example
 * // Normal cruise — all segments pass
 * trackDistanceKmSane(track);
 *
 * @example
 * // With spoofing artifact — impossible jump excluded
 * const { distanceKm, rejectedSegments } = trackDistanceKmSane(track);
 * if (rejectedSegments > 0) console.warn(`${rejectedSegments} jump(s) excluded`);
 */
export function trackDistanceKmSane(
  points: TrackPoint[],
  maxSpeedKn: number = MAX_SHIP_SPEED_KN,
): SaneTrackResult {
  let distanceKm = 0;
  let validSegments = 0;
  let rejectedSegments = 0;

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const segKm = haversineKm(a.lat, a.lon, b.lat, b.lon);
    const dtH = (b.t - a.t) / 3_600_000;
    // Reject zero/negative dt and physically impossible implied speeds.
    if (dtH <= 0 || segKm / (dtH * 1.852) > maxSpeedKn) {
      rejectedSegments++;
      continue;
    }
    distanceKm += segKm;
    validSegments++;
  }

  return { distanceKm, validSegments, rejectedSegments };
}

/** Knots → kilometres per hour. */
export function knotsToKmh(knots: number): number {
  return knots * 1.852;
}
