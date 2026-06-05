import type { NoFlyZone, RawTfrEntry, StaticZonesFile } from './types';
import staticZonesData from './static-zones.json';

/**
 * Load the hard-coded static no-fly zones from the bundled JSON.
 * Always available — no network needed.
 */
export function loadStaticZones(): NoFlyZone[] {
  return staticZonesData as StaticZonesFile;
}

/**
 * Approximate radius in nautical miles to a polygon (circle approximation).
 * FAA TFRs specify a center + radius; we convert to a polygon for rendering.
 */
function circleToPolygon(
  centerLon: number,
  centerLat: number,
  radiusNm: number,
  segments = 32,
): [number, number][] {
  const radiusDeg = radiusNm / 60; // 1 NM ≈ 1 arc-minute = 1/60 degree
  const points: [number, number][] = [];
  for (let i = 0; i < segments; i++) {
    const angle = (2 * Math.PI * i) / segments;
    const lon = centerLon + radiusDeg * Math.cos(angle) / Math.cos(centerLat * Math.PI / 180);
    const lat = centerLat + radiusDeg * Math.sin(angle);
    points.push([lon, lat]);
  }
  return points;
}

/**
 * Parse raw FAA TFR entries into NoFlyZone objects.
 * TFRs are typically specified with a center coordinate and radius.
 */
function parseTfrEntry(entry: RawTfrEntry): NoFlyZone | null {
  if (!entry.COORDINATES || !entry.NOTAM_ID) return null;

  const parts = entry.COORDINATES.split(',');
  if (parts.length < 2) return null;

  const lat = parseFloat(parts[0]!.trim());
  const lon = parseFloat(parts[1]!.trim());
  if (isNaN(lat) || isNaN(lon)) return null;

  const radiusNm = entry.RADIUS ? parseFloat(entry.RADIUS) : 3;
  const polygon = circleToPolygon(lon, lat, isNaN(radiusNm) ? 3 : radiusNm);

  return {
    id: `tfr-${entry.NOTAM_ID}`,
    name: entry.NAME || entry.FACILITYNAME || `TFR ${entry.NOTAM_ID}`,
    type: 'temporary',
    description: `FAA TFR ${entry.NOTAM_ID}${entry.STATE ? ` (${entry.STATE})` : ''}. Effective: ${entry.EFFECTIVEDATE ?? 'N/A'} – ${entry.EXPIREDATE ?? 'N/A'}`,
    polygon,
    source: 'tfr',
    severity: 3,
  };
}

/**
 * Fetch active TFRs from the FAA via our proxy.
 * The proxy must be running with `/api/faa/` route mapped.
 *
 * @param signal - Optional AbortSignal for cancellation
 * @returns Array of NoFlyZone entries parsed from live TFR data
 * @throws On network error or if proxy is unavailable
 */
export async function fetchTfrs(signal?: AbortSignal): Promise<NoFlyZone[]> {
  const response = await fetch('/api/faa/exportTfrList', { signal });

  if (!response.ok) {
    throw new Error(`FAA TFR proxy error: ${response.status} ${response.statusText}`);
  }

  const data: unknown = await response.json();

  if (!Array.isArray(data)) {
    throw new Error('FAA TFR response is not an array');
  }

  const zones: NoFlyZone[] = [];
  for (const entry of data as RawTfrEntry[]) {
    const zone = parseTfrEntry(entry);
    if (zone) zones.push(zone);
  }

  return zones;
}
