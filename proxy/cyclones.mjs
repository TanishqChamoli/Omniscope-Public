// proxy/cyclones.mjs
//
// Server-side fetch + normalize + cache for the "Tropical Cyclones" layer,
// backed by NOAA's National Hurricane Center (NHC) public GIS feeds (no auth,
// US-Government public domain — 17 U.S.C. § 105):
//
//   index: https://www.nhc.noaa.gov/CurrentStorms.json
//          → { "activeStorms": [ … ] }  (EMPTY `[]` is the NORMAL off-season /
//            no-active-storm state — NOT an error).
//
// Each active storm in the index carries its CURRENT position, category,
// intensity, movement and pressure inline, PLUS per-advisory GIS product URLs.
// The forecast CONE-of-uncertainty polygon and the forecast TRACK points are
// NOT inline JSON — NHC publishes them only as GIS files: a shapefile `.zip`
// (heavy to parse) and a `.kmz` (a ZIP containing a single `.kml`). We take the
// KMZ path: it is unzipped with `fflate` (ALREADY a proxy dependency — no new
// heavy shapefile library) and the cone Polygon / forecast Points are read out
// of the KML with lightweight string parsing. So the cone polygon ships in v1.
//
//   cone KMZ:  storm.trackCone.kmzFile    → <Polygon> ring → GeoJSON Polygon
//   track KMZ: storm.forecastTrack.kmzFile → <Point> Placemarks → forecast track
//
// Politeness / fail-safe (mirrors launches.mjs + vesselfinderSource.mjs):
//   • ONE shared module-level cache (route + collector read the same snapshot),
//   • an in-flight promise guard coalescing concurrent refreshers,
//   • an identifying User-Agent header on every upstream request,
//   • a slow ~15-minute poll cadence (storms update on a ~6-hour advisory cycle),
//   • NEVER throws: on a transport error, non-2xx, or bad shape it LOGS and keeps
//     the last good cache ("serve stale"). An EMPTY `activeStorms` is treated as
//     authoritative (→ `{ storms: [], fetchedAt }`), not as a failure.
//   • cone/track enrichment is BEST-EFFORT and PER-STORM: a failed or missing
//     GIS file leaves that storm's `cone:null` / `forecastTrack:[]` without
//     failing the storm or the whole refresh.

import https from 'node:https';

import { unzipSync } from 'fflate';

import { registerCollector } from './db/registry.mjs';

/** Registry name for the Tropical Cyclones collector (admin pause/resume/interval). */
export const CYCLONES_COLLECTOR_NAME = 'cyclones';

/** NHC live index of active storms (all basins). EMPTY `activeStorms` is normal. */
export const CURRENT_STORMS_URL = 'https://www.nhc.noaa.gov/CurrentStorms.json';

/**
 * Cache TTL / poll cadence — 15 minutes. NHC issues advisories on a ~6-hour
 * cycle (~3 h near landfall), so storms change slowly; a 15-minute poll keeps
 * the cache warm well within any reasonable freshness target while staying
 * extremely light on NHC (a public service with no published rate limit).
 * Exported so the collector and tests agree on one value.
 */
export const CYCLONES_CACHE_TTL_MS = 15 * 60 * 1000;

/** Upstream request timeout — mirrors the proxy's other upstream fetch helpers. */
const CYCLONES_TIMEOUT_MS = 30_000;

/** Identifying, honest User-Agent (polite client — identify ourselves to NHC). */
const CYCLONES_USER_AGENT = 'omniscope-proxy/1.0 (tropical-cyclones layer)';

/** Hard cap on a single KMZ download (cone/track GIS files are a few KB–~1 MB). */
const MAX_KMZ_BYTES = 8 * 1024 * 1024;

/**
 * @typedef {object} ForecastPoint
 * @property {number} lat - Forecast position latitude (degrees).
 * @property {number} lon - Forecast position longitude (degrees).
 * @property {string|null} ts - Forecast valid time as ISO 8601 (UTC), or null if unparseable.
 * @property {string|null} category - Saffir–Simpson / status label at this point (e.g. "Category 1 Hurricane", "Post-Tropical Cyclone").
 * @property {number|null} windKt - Maximum sustained wind at this point (knots), or null.
 * @property {number|null} forecastHour - Hours from the advisory time (0 = current position).
 */

/**
 * @typedef {object} Storm
 * @property {string} id - NHC storm id, e.g. "al092024" (basin+number+year). Stable per storm.
 * @property {string|null} binNumber - NHC bin/slot id, e.g. "AT4".
 * @property {string|null} name - Storm name, e.g. "Helene".
 * @property {string|null} basin - Human basin name derived from the id prefix ("Atlantic", "Eastern Pacific", "Central Pacific").
 * @property {string|null} classification - Raw NHC classification code (TD/TS/HU/STD/STS/PTC/…).
 * @property {string|null} category - Human category label (classification + Saffir–Simpson for hurricanes).
 * @property {number} lat - Current center latitude (degrees, signed).
 * @property {number} lon - Current center longitude (degrees, signed).
 * @property {number|null} intensityKt - Current max sustained wind (knots).
 * @property {number|null} pressureMb - Current minimum central pressure (millibars).
 * @property {{dir: number|null, cardinal: string|null, speedMph: number|null}} movement - Storm motion (NHC reports speed in mph).
 * @property {string|null} advisoryTime - Last advisory/update time as ISO 8601 (UTC).
 * @property {string|null} advisoryUrl - URL of the latest public advisory text.
 * @property {string|null} coneSource - URL of the forecast-cone KMZ this storm's cone was parsed from (transparency / follow-up).
 * @property {string|null} trackSource - URL of the forecast-track KMZ this storm's forecast track was parsed from.
 * @property {GeoJSONPolygon|null} cone - Forecast cone-of-uncertainty as a GeoJSON Polygon, or null if unavailable/unparsed.
 * @property {ForecastPoint[]} forecastTrack - Forecast track points (current + forecast positions), possibly empty.
 */

/**
 * @typedef {object} GeoJSONPolygon
 * @property {"Polygon"} type
 * @property {number[][][]} coordinates - One linear ring: `[[ [lon,lat], … ] ]` (closed: first == last).
 */

/**
 * @typedef {object} CyclonesResult
 * @property {Storm[]} storms - Normalized active storms (possibly empty — empty is normal).
 * @property {number|null} fetchedAt - Epoch ms of the last successful fetch, or null if none yet.
 */

// ---------------------------------------------------------------------------
// Pure scalar helpers (no network, no module state — unit-tested directly)
// ---------------------------------------------------------------------------

/**
 * Coerce a number OR numeric string (NHC serves intensity/pressure as STRINGS)
 * into a finite number, else null.
 *
 * @param {unknown} v
 * @returns {number|null}
 */
function toFiniteNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Trim a string to a non-empty value, else null.
 *
 * @param {unknown} v
 * @returns {string|null}
 */
function textOrNull(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length === 0 ? null : t;
}

/**
 * Parse a date-ish value into a canonical ISO 8601 string, else null.
 *
 * @param {unknown} v
 * @returns {string|null}
 */
function toIso(v) {
  if (typeof v !== 'string' || v.trim() === '') return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Map an NHC storm id prefix to a human basin name.
 *
 * @param {string|null} id - e.g. "al092024", "ep102024", "cp012024".
 * @returns {string|null}
 */
export function basinFromId(id) {
  if (typeof id !== 'string' || id.length < 2) return null;
  switch (id.slice(0, 2).toLowerCase()) {
    case 'al':
      return 'Atlantic';
    case 'ep':
      return 'Eastern Pacific';
    case 'cp':
      return 'Central Pacific';
    case 'wp':
      return 'Western Pacific';
    case 'io':
      return 'Indian Ocean';
    case 'sh':
      return 'Southern Hemisphere';
    default:
      return null;
  }
}

const COMPASS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/**
 * Convert a compass bearing in degrees (0/360 = N, clockwise) to an 8-point
 * cardinal label, or null when the input is not a finite bearing.
 *
 * @param {unknown} deg
 * @returns {string|null}
 */
export function cardinalFromDegrees(deg) {
  const n = toFiniteNumber(deg);
  if (n === null) return null;
  const idx = Math.round((((n % 360) + 360) % 360) / 45) % 8;
  return COMPASS_8[idx];
}

/**
 * Saffir–Simpson-equivalent status label from a max sustained wind in knots.
 * Thresholds per NHC: <34 TD, 34–63 TS, 64–82 Cat 1, 83–95 Cat 2, 96–112 Cat 3,
 * 113–136 Cat 4, ≥137 Cat 5.
 *
 * @param {number|null} windKt
 * @returns {string|null} A label, or null when wind is unknown.
 */
export function saffirSimpsonCategory(windKt) {
  const w = toFiniteNumber(windKt);
  if (w === null) return null;
  if (w < 34) return 'Tropical Depression';
  if (w < 64) return 'Tropical Storm';
  if (w < 83) return 'Category 1 Hurricane';
  if (w < 96) return 'Category 2 Hurricane';
  if (w < 113) return 'Category 3 Hurricane';
  if (w < 137) return 'Category 4 Hurricane';
  return 'Category 5 Hurricane';
}

/**
 * Human-readable category label from the raw NHC classification code, using the
 * Saffir–Simpson scale (from the wind) to refine a generic "HU" into a numbered
 * hurricane category.
 *
 * @param {string|null} code - Raw NHC `classification` (TD/TS/HU/STD/STS/PTC/…).
 * @param {number|null} windKt - Current intensity (knots), used for hurricane category.
 * @returns {string|null}
 */
export function classificationLabel(code, windKt) {
  const c = textOrNull(code);
  if (!c) return saffirSimpsonCategory(windKt);
  switch (c.toUpperCase()) {
    case 'TD':
      return 'Tropical Depression';
    case 'TS':
      return 'Tropical Storm';
    case 'HU':
    case 'MH': // major hurricane
    case 'TY': // typhoon (W. Pacific)
    case 'STY': // super typhoon
      return saffirSimpsonCategory(windKt) ?? 'Hurricane';
    case 'STD':
    case 'SD':
      return 'Subtropical Depression';
    case 'STS':
    case 'SS':
      return 'Subtropical Storm';
    case 'PTC':
      return 'Potential Tropical Cyclone';
    case 'PT':
    case 'EX':
      return 'Post-Tropical Cyclone';
    case 'LO':
      return 'Low';
    case 'DB':
    case 'WV':
      return 'Disturbance';
    case 'RL':
      return 'Remnant Low';
    default:
      return c.toUpperCase();
  }
}

// ---------------------------------------------------------------------------
// CurrentStorms.json normalizer (pure)
// ---------------------------------------------------------------------------

/**
 * Normalize ONE raw `activeStorms[]` entry into the compact {@link Storm} base
 * shape (WITHOUT the cone / forecast track — those are enriched from the GIS
 * KMZ files afterwards and start as `null` / `[]`). Returns null (so the caller
 * drops it) when the entry lacks an id or a usable current coordinate.
 *
 * Pure and defensive: tolerates missing nested objects and NHC's string-typed
 * intensity/pressure.
 *
 * @param {any} raw - One element of `CurrentStorms.json.activeStorms`.
 * @returns {Storm|null}
 */
export function normalizeStorm(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const id = textOrNull(raw.id);
  if (!id) return null;

  // Prefer the signed numeric fields; fall back to the string forms.
  const lat = toFiniteNumber(raw.latitudeNumeric);
  const lon = toFiniteNumber(raw.longitudeNumeric);
  if (lat === null || lon === null) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;

  const intensityKt = toFiniteNumber(raw.intensity);

  return {
    id,
    binNumber: textOrNull(raw.binNumber),
    name: textOrNull(raw.name),
    basin: basinFromId(id),
    classification: textOrNull(raw.classification),
    category: classificationLabel(raw.classification, intensityKt),
    lat,
    lon,
    intensityKt,
    pressureMb: toFiniteNumber(raw.pressure),
    movement: {
      dir: toFiniteNumber(raw.movementDir),
      cardinal: cardinalFromDegrees(raw.movementDir),
      speedMph: toFiniteNumber(raw.movementSpeed),
    },
    advisoryTime: toIso(raw.lastUpdate),
    advisoryUrl: textOrNull(raw.publicAdvisory?.url),
    coneSource: textOrNull(raw.trackCone?.kmzFile),
    trackSource: textOrNull(raw.forecastTrack?.kmzFile),
    cone: null,
    forecastTrack: [],
  };
}

/**
 * Normalize a full `CurrentStorms.json` payload (or a bare `activeStorms` array)
 * into the base {@link Storm}[] (no cone/track enrichment yet). Drops entries
 * without an id or coordinate. Pure — exercised directly by the unit tests.
 *
 * @param {any} payload - `{ activeStorms: [...] }`, a bare array, or null.
 * @returns {Storm[]}
 */
export function normalizeCurrentStorms(payload) {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.activeStorms)
      ? payload.activeStorms
      : [];
  /** @type {Storm[]} */
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const norm = normalizeStorm(raw);
    if (!norm) continue;
    if (seen.has(norm.id)) continue;
    seen.add(norm.id);
    out.push(norm);
  }
  return out;
}

// ---------------------------------------------------------------------------
// KMZ → KML → GeoJSON parsing (pure given a Buffer; uses fflate, already a dep)
// ---------------------------------------------------------------------------

/**
 * Extract the first `.kml` document from a KMZ (a ZIP archive) buffer.
 *
 * @param {Uint8Array|Buffer} buf - Raw KMZ bytes.
 * @returns {string|null} The KML document text, or null if none / on failure.
 */
export function extractKmlFromKmz(buf) {
  if (!buf || buf.length === 0) return null;
  let entries;
  try {
    entries = unzipSync(buf instanceof Uint8Array ? buf : new Uint8Array(buf));
  } catch {
    return null;
  }
  const kmlName = Object.keys(entries).find((n) => n.toLowerCase().endsWith('.kml'));
  if (!kmlName) return null;
  try {
    return new TextDecoder('utf-8').decode(entries[kmlName]);
  } catch {
    return null;
  }
}

/**
 * Parse a KML `<coordinates>` text block ("lon,lat[,alt] lon,lat[,alt] …") into
 * an array of `[lon, lat]` pairs (GeoJSON axis order), dropping out-of-range or
 * non-finite tuples.
 *
 * @param {string} text - The raw text content of a `<coordinates>` element.
 * @returns {number[][]} `[[lon, lat], …]`.
 */
export function parseKmlCoordinates(text) {
  if (typeof text !== 'string') return [];
  /** @type {number[][]} */
  const pts = [];
  for (const tok of text.trim().split(/\s+/)) {
    if (!tok) continue;
    const parts = tok.split(',');
    if (parts.length < 2) continue;
    const lon = Number(parts[0]);
    const lat = Number(parts[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    pts.push([lon, lat]);
  }
  return pts;
}

/**
 * Parse the forecast cone-of-uncertainty Polygon out of an NHC `*_CONE.kml`
 * document into a GeoJSON Polygon. Reads the first `<Polygon>`'s outer boundary
 * ring (the cone is the only polygon in NHC's CONE KMZ) and closes the ring.
 *
 * @param {string|null} kmlText
 * @returns {GeoJSONPolygon|null} A GeoJSON Polygon, or null if no usable ring.
 */
export function parseKmlConeToGeoJson(kmlText) {
  if (typeof kmlText !== 'string' || kmlText.length === 0) return null;
  const m = kmlText.match(
    /<Polygon>[\s\S]*?<outerBoundaryIs>\s*<LinearRing>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/i,
  );
  if (!m) return null;
  const ring = parseKmlCoordinates(m[1]);
  if (ring.length < 3) return null;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
  if (ring.length < 4) return null; // a valid GeoJSON ring needs ≥4 positions
  return { type: 'Polygon', coordinates: [ring] };
}

const KML_MONTHS = {
  january: '01', february: '02', march: '03', april: '04', may: '05', june: '06',
  july: '07', august: '08', september: '09', october: '10', november: '11', december: '12',
};

// US/Pacific timezone abbreviations NHC uses in its "Valid at:" advisory strings.
const KML_TZ_OFFSETS = {
  GMT: '+00:00', UTC: '+00:00', Z: '+00:00',
  AST: '-04:00', ADT: '-03:00',
  EST: '-05:00', EDT: '-04:00',
  CST: '-06:00', CDT: '-05:00',
  MST: '-07:00', MDT: '-06:00',
  PST: '-08:00', PDT: '-07:00',
  AKST: '-09:00', AKDT: '-08:00',
  HST: '-10:00', HDT: '-09:00',
  SST: '-11:00', ChST: '+10:00',
};

/**
 * Parse an NHC "Valid at:" local-time advisory string, e.g.
 * "8:00 AM EDT September 27, 2024", into a canonical ISO 8601 UTC string.
 * Builds an explicit ISO timestamp with the mapped UTC offset (robust across
 * engines). Returns null when the string or timezone abbreviation is unknown.
 *
 * @param {string|null} s
 * @returns {string|null}
 */
export function parseValidAtToIso(s) {
  if (typeof s !== 'string' || s.trim() === '') return null;
  const m = s
    .trim()
    .match(/(\d{1,2}):(\d{2})\s*(AM|PM)?\s+([A-Za-z]{1,4})\s+([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/i);
  if (!m) return null;
  let [, hh, mm, ampm, tz, monthName, day, year] = m;
  const month = KML_MONTHS[monthName.toLowerCase()];
  const offset = KML_TZ_OFFSETS[tz] ?? KML_TZ_OFFSETS[tz.toUpperCase()];
  if (!month || !offset) return null;

  let hour = Number(hh);
  if (ampm) {
    const ap = ampm.toUpperCase();
    if (ap === 'PM' && hour !== 12) hour += 12;
    if (ap === 'AM' && hour === 12) hour = 0;
  }
  const iso = `${year}-${month}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${mm}:00${offset}`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Derive a forecast-point category label from the KML point style id (e.g.
 * "initial_point", "m_point", "xs_point") plus the point's max wind. NHC point
 * styles: d=depression, s=storm, h=hurricane, m=major hurricane, l=low, an `x`
 * prefix marks a post-/extra-tropical stage.
 *
 * @param {string|null} styleId - The `<styleUrl>` value (with or without leading '#').
 * @param {number|null} windKt - Max sustained wind at the point (knots).
 * @returns {string|null}
 */
function categoryFromPointStyle(styleId, windKt) {
  const key = textOrNull(styleId);
  if (!key) return saffirSimpsonCategory(windKt);
  const id = key.replace(/^#/, '').replace(/_point$/i, '').toLowerCase();
  if (id === 'initial') return saffirSimpsonCategory(windKt);
  if (id.startsWith('x')) return 'Post-Tropical Cyclone';
  if (id === 'l') return 'Remnant Low';
  return saffirSimpsonCategory(windKt);
}

/**
 * Parse forecast track points out of an NHC `*_TRACK.kml` document. Each
 * forecast position is a `<Placemark>` with a single `<Point>`, a `<styleUrl>`
 * (category) and a description table carrying the valid time, max wind and the
 * forecast hour. Skips the LineString placemarks (the connecting track line).
 * Returns the points ordered by forecast hour (0 = current position first).
 *
 * @param {string|null} kmlText
 * @returns {ForecastPoint[]}
 */
export function parseKmlTrackPoints(kmlText) {
  if (typeof kmlText !== 'string' || kmlText.length === 0) return [];
  /** @type {ForecastPoint[]} */
  const pts = [];
  const placemarkRe = /<Placemark>([\s\S]*?)<\/Placemark>/gi;
  let pm;
  while ((pm = placemarkRe.exec(kmlText)) !== null) {
    const block = pm[1];
    const pointMatch = block.match(/<Point>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/i);
    if (!pointMatch) continue; // not a forecast point (e.g. the track LineString)
    const coords = parseKmlCoordinates(pointMatch[1]);
    if (coords.length === 0) continue;
    const [lon, lat] = coords[0];

    const styleMatch = block.match(/<styleUrl>\s*([^<]+?)\s*<\/styleUrl>/i);
    const descMatch = block.match(/<description>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/description>/i);
    const desc = descMatch ? descMatch[1] : block;

    const windMatch = desc.match(/Maximum Wind:\s*(\d+)\s*knots/i);
    const windKt = windMatch ? Number(windMatch[1]) : null;
    const validMatch = desc.match(/Valid at:\s*([^<]+?)\s*</i);
    const ts = validMatch ? parseValidAtToIso(validMatch[1]) : null;
    const hourMatch = desc.match(/(\d+)\s*hr\s*Forecast/i);
    const forecastHour = hourMatch ? Number(hourMatch[1]) : /Advisory Information/i.test(desc) ? 0 : null;

    pts.push({
      lat,
      lon,
      ts,
      category: categoryFromPointStyle(styleMatch ? styleMatch[1] : null, windKt),
      windKt: Number.isFinite(windKt) ? windKt : null,
      forecastHour,
    });
  }
  pts.sort((a, b) => (a.forecastHour ?? 1e9) - (b.forecastHour ?? 1e9));
  return pts;
}

// ---------------------------------------------------------------------------
// Pure fail-safe decision layer for the CurrentStorms.json index
// ---------------------------------------------------------------------------

/**
 * @typedef {object} HttpJsonResponse
 * @property {number} statusCode - HTTP status code.
 * @property {object} headers - Response headers (Node style).
 * @property {any} json - Parsed JSON body (only for 2xx; null otherwise).
 */

/**
 * Pure decision function: given the current cached result and the
 * CurrentStorms.json response (or null on transport failure), decide the next
 * BASE result (storms WITHOUT cone/track enrichment). NEVER throws.
 *
 * Behaviour (fail-safe — preserves the last good cache):
 *   • missing / non-2xx              → keep `current` (serve stale).
 *   • 2xx but no `activeStorms` array → keep `current` (shape regression, serve stale).
 *   • 2xx with `activeStorms: []`     → fresh EMPTY result (authoritative — normal).
 *   • 2xx with storms                 → fresh normalized base result.
 *
 * @param {CyclonesResult} current - The current cached result (served on failure).
 * @param {HttpJsonResponse|null} resp - The CurrentStorms.json response.
 * @param {number} [nowMs] - Timestamp stamped onto a successful result's `fetchedAt`.
 * @returns {{result: CyclonesResult, reason: string}}
 */
export function reduceCurrentStormsIndex(current, resp, nowMs = Date.now()) {
  if (!resp || resp.statusCode < 200 || resp.statusCode >= 300) {
    return { result: current, reason: `http-${resp?.statusCode ?? 'none'}` };
  }
  // Distinguish a genuine empty feed (`activeStorms: []`) from a shape
  // regression (no activeStorms array): the latter must NOT zero a good cache.
  if (!resp.json || !Array.isArray(resp.json.activeStorms)) {
    return { result: current, reason: 'bad-shape' };
  }
  const storms = normalizeCurrentStorms(resp.json);
  return { result: { storms, fetchedAt: nowMs }, reason: 'ok' };
}

// ---------------------------------------------------------------------------
// Module state + HTTP (the impure layer; transport is injectable for tests)
// ---------------------------------------------------------------------------

/** Last GOOD result. Only successful fetches overwrite it; failures keep it. */
let cyclonesCache = { storms: [], fetchedAt: null };
/** Epoch ms the cache was last successfully refreshed (0 until first success). */
let cyclonesCacheTime = 0;
/** In-flight refresh promise — coalesces concurrent callers (route + collector). */
let cyclonesFetchPromise = null;

/**
 * HTTPS GET returning `{ statusCode, headers, json }`. IPv4-forced and
 * timeout-guarded. JSON is parsed only for 2xx; a 2xx body that fails to parse
 * rejects.
 *
 * @param {string} url
 * @returns {Promise<HttpJsonResponse>}
 */
function httpsGetJson(url) {
  return new Promise((resolve, reject) => {
    const headers = { 'User-Agent': CYCLONES_USER_AGENT, Accept: 'application/json' };
    const req = https.get(url, { headers, timeout: CYCLONES_TIMEOUT_MS, family: 4 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const statusCode = res.statusCode ?? 0;
        let json = null;
        if (statusCode >= 200 && statusCode < 300) {
          try {
            json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch (err) {
            reject(new Error(`NHC JSON parse failed (${url}): ${err.message}`));
            return;
          }
        }
        resolve({ statusCode, headers: res.headers, json });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error(`NHC GET timeout after ${CYCLONES_TIMEOUT_MS}ms: ${url}`)));
  });
}

/**
 * @typedef {object} HttpBufferResponse
 * @property {number} statusCode - HTTP status code.
 * @property {object} headers - Response headers (Node style).
 * @property {Buffer|null} buffer - Raw body bytes (only for 2xx; null otherwise).
 */

/**
 * HTTPS GET returning `{ statusCode, headers, buffer }` for binary GIS files
 * (KMZ). IPv4-forced, timeout-guarded, and size-capped at {@link MAX_KMZ_BYTES}.
 *
 * @param {string} url
 * @returns {Promise<HttpBufferResponse>}
 */
function httpsGetBuffer(url) {
  return new Promise((resolve, reject) => {
    const headers = { 'User-Agent': CYCLONES_USER_AGENT };
    const req = https.get(url, { headers, timeout: CYCLONES_TIMEOUT_MS, family: 4 }, (res) => {
      const statusCode = res.statusCode ?? 0;
      const chunks = [];
      let total = 0;
      let aborted = false;
      res.on('data', (c) => {
        total += c.length;
        if (total > MAX_KMZ_BYTES) {
          aborted = true;
          req.destroy(new Error(`KMZ exceeds ${MAX_KMZ_BYTES} bytes: ${url}`));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => {
        if (aborted) return;
        const buffer = statusCode >= 200 && statusCode < 300 ? Buffer.concat(chunks) : null;
        resolve({ statusCode, headers: res.headers, buffer });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error(`NHC GET timeout after ${CYCLONES_TIMEOUT_MS}ms: ${url}`)));
  });
}

/** Active fetchers (swappable in tests via {@link __setCyclonesFetchersForTest}). */
let jsonFetcher = httpsGetJson;
let bufferFetcher = httpsGetBuffer;

/**
 * Enrich one base storm with its forecast cone (GeoJSON Polygon) and forecast
 * track points by fetching + unzipping its NHC KMZ GIS files. BEST-EFFORT and
 * NEVER throws: a missing/failed/oversized file leaves `cone:null` /
 * `forecastTrack:[]` for that storm without affecting the others.
 *
 * @param {Storm} storm
 * @returns {Promise<Storm>}
 */
async function enrichStorm(storm) {
  let cone = null;
  let forecastTrack = [];

  if (storm.coneSource) {
    try {
      const r = await bufferFetcher(storm.coneSource);
      if (r && r.statusCode >= 200 && r.statusCode < 300 && r.buffer) {
        cone = parseKmlConeToGeoJson(extractKmlFromKmz(r.buffer));
      }
    } catch (err) {
      console.warn(`[cyclones] cone fetch failed for ${storm.id}: ${err.message}`);
    }
  }

  if (storm.trackSource) {
    try {
      const r = await bufferFetcher(storm.trackSource);
      if (r && r.statusCode >= 200 && r.statusCode < 300 && r.buffer) {
        forecastTrack = parseKmlTrackPoints(extractKmlFromKmz(r.buffer));
      }
    } catch (err) {
      console.warn(`[cyclones] track fetch failed for ${storm.id}: ${err.message}`);
    }
  }

  return { ...storm, cone, forecastTrack };
}

/**
 * Fetch the CurrentStorms.json index, reduce against the current cache, then
 * enrich each active storm with its cone + forecast track. NEVER throws — on any
 * failure it logs and returns the last good cache.
 *
 * @returns {Promise<CyclonesResult>}
 */
async function doFetch() {
  let resp = null;
  try {
    resp = await jsonFetcher(CURRENT_STORMS_URL);
  } catch (err) {
    console.warn(
      `[cyclones] index fetch error — serving last good cache ` +
        `(${cyclonesCache.storms.length} storms): ${err.message}`,
    );
    return cyclonesCache;
  }

  const { result, reason } = reduceCurrentStormsIndex(cyclonesCache, resp, Date.now());
  if (reason !== 'ok') {
    console.warn(`[cyclones] ${reason} — serving last good cache (${cyclonesCache.storms.length} storms)`);
    return cyclonesCache;
  }

  // Enrich cones + forecast tracks (best-effort, per storm, never throws).
  const storms = await Promise.all(result.storms.map((s) => enrichStorm(s)));

  cyclonesCache = { storms, fetchedAt: result.fetchedAt };
  cyclonesCacheTime = result.fetchedAt;
  const withCone = storms.filter((s) => s.cone).length;
  console.info(
    `[cyclones] cached ${storms.length} active storm(s) (${withCone} with cone) ` +
      `at ${new Date(result.fetchedAt).toISOString()}`,
  );
  return cyclonesCache;
}

/**
 * Start (or join) the shared in-flight refresh. The promise is cleared when it
 * settles so the next refresh after the cache expires fetches fresh.
 *
 * @returns {Promise<CyclonesResult>}
 */
function fetchOnce() {
  if (cyclonesFetchPromise) return cyclonesFetchPromise;
  cyclonesFetchPromise = doFetch().finally(() => {
    cyclonesFetchPromise = null;
  });
  return cyclonesFetchPromise;
}

/**
 * Pure, synchronous, non-blocking cache read for the `GET /api/cyclones` route.
 * Returns the last good snapshot, or `{ storms: [], fetchedAt: null }` before
 * the first successful fetch. NEVER triggers an upstream fetch (the collector
 * owns refresh).
 *
 * @returns {CyclonesResult}
 */
export function getCyclonesData() {
  return cyclonesCache;
}

/**
 * Force a refresh and prime the shared cache. Used by the collector each cycle.
 * Coalesces onto any in-flight fetch. Never throws (returns the last good cache
 * on failure).
 *
 * @returns {Promise<CyclonesResult>}
 */
export async function refreshCyclonesData() {
  return fetchOnce();
}

/**
 * Whether the cache is older than {@link CYCLONES_CACHE_TTL_MS}. Exposed for the
 * collector/diagnostics; the route does not gate on it (it is a pure read).
 *
 * @returns {boolean}
 */
export function isCyclonesCacheStale() {
  return cyclonesCache.fetchedAt === null || Date.now() - cyclonesCacheTime >= CYCLONES_CACHE_TTL_MS;
}

// ---------------------------------------------------------------------------
// Collector
// ---------------------------------------------------------------------------

/**
 * Create and register the Tropical Cyclones collector.
 *
 * Registration hands the poll lifecycle (interval, overlap guard, stats, admin
 * pause/resume) to the collector registry — identical to the launches/GDELT
 * collectors. No DB/pool required: it refreshes the shared in-memory cache the
 * `/api/cyclones` route serves. The 15-minute interval = CYCLONES_CACHE_TTL_MS
 * keeps the cache warm against NHC's ~6-hour advisory cycle.
 *
 * @returns {{stop: () => void}} No-op stop handle (the registry owns the timer).
 */
export function createCyclonesCollector() {
  async function poll() {
    // refreshCyclonesData never throws — it returns the last good cache on error.
    const data = await refreshCyclonesData();
    return { newSnapshots: Array.isArray(data?.storms) ? data.storms.length : 0 };
  }

  registerCollector({
    name: CYCLONES_COLLECTOR_NAME,
    intervalMs: CYCLONES_CACHE_TTL_MS,
    enabled: true,
    poll,
  });

  return { stop() { /* registry owns the interval; nothing extra to tear down */ } };
}

// ---------------------------------------------------------------------------
// Test-only seams (no production caller)
// ---------------------------------------------------------------------------

/**
 * Swap the upstream fetchers so tests can drive doFetch() with synthetic
 * responses (real-shaped fixtures) without touching the network. Pass null (or
 * omit a field) to restore the real HTTPS fetcher for that channel.
 *
 * @param {{json?: ((url: string) => Promise<HttpJsonResponse>)|null, buffer?: ((url: string) => Promise<HttpBufferResponse>)|null}|null} fns
 */
export function __setCyclonesFetchersForTest(fns) {
  jsonFetcher = fns?.json ?? httpsGetJson;
  bufferFetcher = fns?.buffer ?? httpsGetBuffer;
}

/** Reset all module cache state so tests start from a clean slate. */
export function __resetCyclonesCacheForTest() {
  cyclonesCache = { storms: [], fetchedAt: null };
  cyclonesCacheTime = 0;
  cyclonesFetchPromise = null;
}
