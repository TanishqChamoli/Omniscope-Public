// proxy/tfrGeometry.mjs
//
// Pure helpers for enriching FAA TFR records with geometry by fetching the
// per-TFR detail XML. The list endpoint (`exportTfrList`) carries no
// coordinates AT ALL — only `{ notam_id, type, facility, state, description,
// creation_date }` — so any TFR rendered as a polygon needs a follow-up read
// of `https://tfr.faa.gov/download/detail_<notamId>.xml`. That XML carries:
//
//   • a pre-merged polygon ring under `<abdMergedArea>` (one or many `<Avx>`
//     GRC-typed vertices) — the canonical shape, used for both polygon TFRs
//     AND circular TFRs (the FAA pre-computes a polygon approximation of the
//     circle there); and
//   • a separate circle definition under an `<Avx><codeType>CIR</codeType>`
//     with center (`<geoLat>`/`<geoLong>`) + radius (`<valRadiusArc>`+
//     `<uomRadiusArc>`) — the fallback when no merged area is present.
//
// All functions here are network-free (transport lives in tfr.mjs) and have no
// module state, so the parser is unit-tested directly with REAL fixtures.

const NM_TO_METERS = 1852;
const EARTH_RADIUS_METERS = 6371008.8;
const DEFAULT_CIRCLE_SEGMENTS = 64;

/**
 * Build the FAA TFR detail XML URL for a notam_id like `"6/5042"`. The detail
 * endpoint encodes `/` as `_` in the file name:
 * `https://tfr.faa.gov/download/detail_6_5042.xml`.
 *
 * @param {string} notamId - FAA NOTAM id (e.g. `"6/5042"`).
 * @returns {string} The fully-formed detail XML URL.
 */
export function tfrDetailUrl(notamId) {
  const safe = String(notamId).replace(/\//g, '_');
  return `https://tfr.faa.gov/download/detail_${safe}.xml`;
}

/**
 * Convert nautical miles to metres (1 NM = 1852 m, exact).
 *
 * @param {number} nm
 * @returns {number}
 */
export function nmToMeters(nm) {
  return nm * NM_TO_METERS;
}

/**
 * Parse one FAA-encoded geographic coordinate string into a signed decimal-
 * degree value. Tolerant of two real-world shapes seen in TFR detail XMLs:
 *
 *   • DECIMAL with hemisphere suffix:  `"46.1805401N"` / `"122.98416667W"`
 *   • PACKED DMS with hemisphere suffix: `"460750N"` (= 46°07'50"N) /
 *     `"1225903W"` (= 122°59'03"W). Discriminated by absolute value > 180:
 *     decimal-degree latitudes/longitudes are always ≤ 180, so a numeric part
 *     larger than that must be the packed DDDMMSS form.
 *
 * The hemisphere letter (N/S/E/W) is required and supplies the sign (S/W →
 * negative). Returns null for any malformed input — the caller drops the vertex.
 *
 * @param {string} raw - Raw `<geoLat>` or `<geoLong>` text.
 * @returns {number|null} Signed decimal degrees, or null on parse failure.
 */
export function parseGeoCoord(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (s === '') return null;

  const m = /^([+-]?\d+(?:\.\d+)?)([NSEW])$/i.exec(s);
  if (!m) return null;
  const numStr = m[1];
  const num = parseFloat(numStr);
  const hemi = m[2].toUpperCase();
  if (!Number.isFinite(num)) return null;

  let deg;
  if (Math.abs(num) <= 180) {
    deg = num;
  } else {
    // Packed DMS — last 2 digits before any decimal = seconds, next 2 =
    // minutes, rest = degrees. Optional fractional seconds.
    const parts = /^(\d+)(\d{2})(\d{2}(?:\.\d+)?)$/.exec(numStr);
    if (!parts) return null;
    const dd = parseInt(parts[1], 10);
    const mm = parseInt(parts[2], 10);
    const ss = parseFloat(parts[3]);
    if (!Number.isFinite(dd) || !Number.isFinite(mm) || !Number.isFinite(ss)) return null;
    if (mm >= 60 || ss >= 60) return null;
    deg = dd + mm / 60 + ss / 3600;
  }

  if (hemi === 'S' || hemi === 'W') deg = -deg;
  const limit = (hemi === 'N' || hemi === 'S') ? 90 : 180;
  if (Math.abs(deg) > limit + 1e-6) return null;
  return deg;
}

/**
 * Build a closed GeoJSON-ring approximation of a geodesic circle on a sphere,
 * sampling `segments` evenly-spaced bearings from the center. The output ring
 * has `segments + 1` vertices (last vertex repeats the first per GeoJSON
 * convention). Spherical great-circle math is accurate to a few metres at the
 * radii FAA TFRs use (typically 3 NM..200 NM).
 *
 * Longitude is wrapped into [-180, 180] so a ring straddling the antimeridian
 * still emits valid lon values (a downstream renderer that doesn't honour
 * antimeridian-crossing rings will draw the polygon with one wrap glitch — the
 * tradeoff vs. silently dropping the polygon entirely).
 *
 * @param {number} lon - Center longitude (decimal degrees).
 * @param {number} lat - Center latitude (decimal degrees).
 * @param {number} radiusMeters - Circle radius, metres.
 * @param {number} [segments=64] - Number of polygon edges (clamped to >= 3).
 * @returns {number[][]} Closed ring `[[lon,lat], …, [lon,lat]]` (length = segments + 1).
 */
export function circlePolygon(lon, lat, radiusMeters, segments = DEFAULT_CIRCLE_SEGMENTS) {
  const n = Math.max(3, Math.floor(segments));
  const lat1 = (lat * Math.PI) / 180;
  const lon1 = (lon * Math.PI) / 180;
  const angDist = radiusMeters / EARTH_RADIUS_METERS;
  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinAng = Math.sin(angDist);
  const cosAng = Math.cos(angDist);

  const ring = [];
  for (let i = 0; i < n; i++) {
    const bearing = (i * 2 * Math.PI) / n;
    const sinLat2 = sinLat1 * cosAng + cosLat1 * sinAng * Math.cos(bearing);
    const lat2 = Math.asin(sinLat2);
    const lon2 =
      lon1 +
      Math.atan2(
        Math.sin(bearing) * sinAng * cosLat1,
        cosAng - sinLat1 * sinLat2,
      );
    let lonDeg = (lon2 * 180) / Math.PI;
    while (lonDeg > 180) lonDeg -= 360;
    while (lonDeg < -180) lonDeg += 360;
    ring.push([lonDeg, (lat2 * 180) / Math.PI]);
  }
  ring.push([ring[0][0], ring[0][1]]);
  return ring;
}

/**
 * Extract a renderable GeoJSON Polygon from a FAA TFR detail XML body.
 *
 * Strategy (first match wins):
 *   1. **Primary** — `<abdMergedArea>` Avx GRC vertices → single polygon ring.
 *      For circular TFRs this block already carries the polygon-approximation
 *      of the circle (the FAA pre-computes it); for polygonal TFRs it is the
 *      union of the sub-areas.
 *   2. **Fallback** — the first `<Avx>` whose `<codeType>CIR</codeType>` carries
 *      a center + radius. NM and KM units are recognised; unknown units default
 *      to NM (the FAA's documented unit).
 *
 * Pure regex parsing keeps the parser dependency-free against the FAA's
 * regular schema (the only fields read are simple text leaves; no nested CDATA
 * is consulted). Returns null when neither path yields a usable polygon.
 *
 * @param {string} xml - The detail XML body.
 * @returns {{ geometry: { type: 'Polygon', coordinates: number[][][] }, source: 'polygon'|'circle' }|null}
 */
export function parseTfrDetailXml(xml) {
  if (typeof xml !== 'string' || xml.length === 0) return null;

  const merged = /<abdMergedArea\b[\s\S]*?<\/abdMergedArea>/i.exec(xml);
  if (merged) {
    const ring = extractAvxRing(merged[0]);
    if (ring && ring.length >= 3) {
      const closed = closeRing(ring);
      return { geometry: { type: 'Polygon', coordinates: [closed] }, source: 'polygon' };
    }
    const circ = extractFirstCircle(merged[0]);
    if (circ) {
      return {
        geometry: {
          type: 'Polygon',
          coordinates: [circlePolygon(circ.lon, circ.lat, circ.radiusMeters)],
        },
        source: 'circle',
      };
    }
  }

  const circ = extractFirstCircle(xml);
  if (circ) {
    return {
      geometry: {
        type: 'Polygon',
        coordinates: [circlePolygon(circ.lon, circ.lat, circ.radiusMeters)],
      },
      source: 'circle',
    };
  }

  return null;
}

/**
 * Walk `<Avx>` blocks inside an XML fragment and return the ring of GRC-typed
 * (boundary-vertex) coordinates. Skips any Avx whose codeType is CIR (a circle
 * marker, not a vertex). Returns null when fewer than three usable vertices are
 * found — caller falls back to circle interpretation.
 */
function extractAvxRing(fragment) {
  const vertices = [];
  const avxRe = /<Avx\b[\s\S]*?<\/Avx>/gi;
  let m;
  while ((m = avxRe.exec(fragment)) !== null) {
    const block = m[0];
    const codeTypeMatch = /<codeType>\s*([^<\s]+)\s*<\/codeType>/i.exec(block);
    const codeType = codeTypeMatch ? codeTypeMatch[1] : null;
    if (codeType && codeType.toUpperCase() === 'CIR') continue;
    const latMatch = /<geoLat>\s*([^<\s]+)\s*<\/geoLat>/i.exec(block);
    const lonMatch = /<geoLong>\s*([^<\s]+)\s*<\/geoLong>/i.exec(block);
    if (!latMatch || !lonMatch) continue;
    const latDeg = parseGeoCoord(latMatch[1]);
    const lonDeg = parseGeoCoord(lonMatch[1]);
    if (latDeg == null || lonDeg == null) continue;
    vertices.push([lonDeg, latDeg]);
  }
  return vertices.length >= 3 ? vertices : null;
}

/**
 * Find the first `<Avx>` block whose `<codeType>CIR</codeType>` carries a
 * center + radius. Unknown radius units default to NM (FAA's documented unit
 * for these). Returns null when none qualifies.
 */
function extractFirstCircle(fragment) {
  const avxRe = /<Avx\b[\s\S]*?<\/Avx>/gi;
  let m;
  while ((m = avxRe.exec(fragment)) !== null) {
    const block = m[0];
    const codeTypeMatch = /<codeType>\s*([^<\s]+)\s*<\/codeType>/i.exec(block);
    if (!codeTypeMatch || codeTypeMatch[1].toUpperCase() !== 'CIR') continue;
    const latMatch = /<geoLat>\s*([^<\s]+)\s*<\/geoLat>/i.exec(block);
    const lonMatch = /<geoLong>\s*([^<\s]+)\s*<\/geoLong>/i.exec(block);
    const valMatch = /<valRadiusArc>\s*([^<\s]+)\s*<\/valRadiusArc>/i.exec(block);
    const uomMatch = /<uomRadiusArc>\s*([^<\s]+)\s*<\/uomRadiusArc>/i.exec(block);
    if (!latMatch || !lonMatch || !valMatch) continue;
    const lat = parseGeoCoord(latMatch[1]);
    const lon = parseGeoCoord(lonMatch[1]);
    const val = parseFloat(valMatch[1]);
    if (lat == null || lon == null || !Number.isFinite(val) || val <= 0) continue;
    const uom = (uomMatch ? uomMatch[1] : 'NM').toUpperCase();
    const radiusMeters = uom === 'KM' ? val * 1000 : nmToMeters(val);
    return { lat, lon, radiusMeters };
  }
  return null;
}

/** Append the first vertex if the ring isn't already closed (GeoJSON ring closure). */
function closeRing(ring) {
  if (ring.length === 0) return ring;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] === last[0] && first[1] === last[1]) return ring;
  return [...ring, [first[0], first[1]]];
}
