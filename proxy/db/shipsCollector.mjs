// proxy/db/shipsCollector.mjs
// Ship AIS backend: maintains ONE persistent upstream WebSocket connection to
// AISStream.io, populates an in-memory shipCache, and flushes to Postgres.
//
// Architecture:
//   1. AISStream WS → message handler → shipCache (rolling union, SHIP_UNION_WINDOW_MS)
//   2. Registry-managed DB-write poll (default 30 s) → ship_snapshots + ships dimension
//   3. Hourly TTL cleanup: raw ship_snapshots on a 5-day retention (matches
//      flights RETENTION_DAYS); the ship_snapshots_1m rollup on the much shorter
//      ROLLUP_RETENTION_HOURS (24h) playback horizon (see rollupConfig.mjs).
//
// The shipCache is the source of truth for /api/ships/global — no DB query
// required for the live endpoint. This means ship counts survive browser reloads.
//
// ShipStaticData messages (name, type, destination) enrich cache entries.
// A pendingStatic map captures static data that arrives before a PositionReport
// so the first position is already annotated with vessel metadata.

import { WebSocket as WS } from 'ws';
import { registerCollector } from './registry.mjs';
import { ROLLUP_RETENTION_HOURS } from './rollupConfig.mjs';
import { HISTORY_RETENTION_DAYS } from '../config.mjs';

/** Registry name for the ship DB-write collector. */
export const SHIPS_COLLECTOR_NAME = 'ships';

const AIS_UPSTREAM_URL = 'wss://stream.aisstream.io/v0/stream';

// Rolling-union window — vessels absent longer than this are evicted.
// Ships report infrequently (every 2–10 min) so the default is much longer than
// the 90 s flight window. Override via SHIP_UNION_WINDOW_MS env var.
//
// Default is 3 hours (up from 1 h). Rationale:
//   • Class B transponders (leisure/fishing) report every 30 s–3 min, but many
//     anchored or slow-moving vessels beacon only every 3–6 min. A 1 h window
//     is fine for fast ships but prunes slower/intermittent ones early.
//   • 3 h roughly triples live-view density vs 1 h with no meaningful payload
//     penalty: the /api/ships/global JSON for ~20 k ships is ≈3.3 MB — well
//     within browser limits. Cesium BillboardCollection handles 20 k+ entries
//     in a single GPU batch, so FPS impact is negligible.
//   • "Ghost" risk (ship that stopped transmitting shows for up to 3 h) is the
//     accepted trade-off in all major maritime tracking tools (MarineTraffic
//     similarly keeps ships visible for several hours after last report).
const _envUnionMs = Number(process.env.SHIP_UNION_WINDOW_MS);
export const UNION_WINDOW_MS =
  Number.isFinite(_envUnionMs) && _envUnionMs > 0 ? _envUnionMs : 10_800_000; // 3 hours

const DEFAULT_DB_WRITE_INTERVAL_MS = 30_000;
const TTL_CLEANUP_INTERVAL_MS = 60 * 60 * 1_000; // hourly
const TTL_INITIAL_DELAY_MS = 15_000;
// Raw ship_snapshots + ships-dimension retention. Sourced from the central
// HISTORY_RETENTION_DAYS knob (default 1 day) — matches the flight collector.
const RETENTION_DAYS = HISTORY_RETENTION_DAYS;

// Reconnect backoff for the persistent AIS WebSocket.
const MIN_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 60_000;
const BACKOFF_FACTOR = 2;

// Snapshot dedup thresholds (ships move slowly — looser than aircraft).
const MIN_INTERVAL_MS = 60_000;  // ≥60 s since last stored snapshot
const MIN_DISTANCE_M = 30;       // moved ≥30 m
const MIN_HEADING_DEG = 10;      // heading changed ≥10°

// AIS sentinel value for TrueHeading meaning "not available".
const HEADING_UNAVAILABLE = 511;

// ---------------------------------------------------------------------------
// Anomaly-detection tuning (impossible-speed + dark-ship)
// ---------------------------------------------------------------------------

/**
 * Multiplier applied to a vessel's own reported speed when judging whether a new
 * AIS position fix is reachable. A fix implying more than
 * `max(reportedSOG, IMPLAUSIBLE_SPEED_FLOOR_KN) × IMPLAUSIBLE_SPEED_FACTOR`
 * knots is treated as out-of-character for that vessel.
 */
export const IMPLAUSIBLE_SPEED_FACTOR = 3;

/**
 * Floor (knots) for the relative-speed baseline. Stops slow/anchored vessels
 * (reported SOG ≈ 0) being flagged on ordinary GPS jitter: the relative gate
 * never trips below `IMPLAUSIBLE_SPEED_FLOOR_KN × IMPLAUSIBLE_SPEED_FACTOR`
 * (= 45 kn by default), which is already faster than any normal surface vessel.
 */
export const IMPLAUSIBLE_SPEED_FLOOR_KN = 15;

/**
 * Absolute hard ceiling (knots). No non-aircraft surface vessel sustains this,
 * so any implied speed above it is flagged regardless of the reported SOG — this
 * is the classic AIS "teleport"/spoofing signature (a fix hundreds–thousands of
 * knots away from the previous one).
 */
export const IMPLAUSIBLE_SPEED_CEILING_KN = 120;

/**
 * Minimum elapsed time (ms) between two fixes before the implied-speed check is
 * trusted. Near-simultaneous or out-of-order fixes (tiny/zero Δt) would divide a
 * real position delta by ~0 and blow up the implied speed, so they are skipped
 * (treated as no-flag) rather than producing false positives.
 */
export const IMPLAUSIBLE_SPEED_MIN_ELAPSED_MS = 2_000;

/** m/s → knots (1 knot = 0.514444 m/s). */
const MPS_TO_KN = 1.943_844;

/**
 * Dark-ship timeout (ms): an AIS vessel that was transmitting and then stops
 * updating for longer than this — while still inside the rolling-union window —
 * is flagged `wentDark`. Default 15 min; override via DARK_SHIP_TIMEOUT_MIN env.
 *
 * Must stay well below {@link UNION_WINDOW_MS} (3 h) so a dark vessel remains in
 * the cache (and visibly flagged) for a meaningful span before eviction.
 */
const _envDarkMin = Number(process.env.DARK_SHIP_TIMEOUT_MIN);
export const DARK_SHIP_TIMEOUT_MS =
  (Number.isFinite(_envDarkMin) && _envDarkMin > 0 ? _envDarkMin : 15) * 60_000;

const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const intOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : null);

// ---------------------------------------------------------------------------
// AIS ship type code (0-99) → ShipType string
// Mirrors the classification in src/lib/ships/types.ts for parity.
// ---------------------------------------------------------------------------

/**
 * Classify an AIS vessel type code (0-99) into a human-readable category.
 * Used when building the /api/ships/global response so the frontend's
 * {@link Ship.shipType} field is populated from static data, not just navStatus.
 *
 * @param {number|null} code - Raw AIS type code from ShipStaticData
 * @returns {string} ShipType value ('cargo'|'tanker'|...|'other')
 */
export function classifyShipTypeFromCode(code) {
  if (code == null || !Number.isFinite(code)) return 'other';
  if (code >= 70 && code <= 79) return 'cargo';
  if (code >= 80 && code <= 89) return 'tanker';
  if (code >= 60 && code <= 69) return 'passenger';
  if (code === 30) return 'fishing';
  if (code === 52 || code === 31 || code === 32) return 'tug';
  if (code === 35 || code === 55) return 'military';
  if (code === 36) return 'sailing';
  if (code === 37) return 'pleasure';
  if (code >= 40 && code <= 49) return 'hsc';
  return 'other';
}

/**
 * Classify ship type from AIS navigational status (fallback when no type code).
 * Mirrors classifyShipType in src/lib/ships/types.ts.
 *
 * @param {number} navStatus - AIS navigational status (0-15)
 * @returns {string} ShipType value
 */
function classifyByNavStatus(navStatus) {
  if (navStatus === 7) return 'fishing';
  if (navStatus === 8) return 'sailing';
  return 'other';
}

/**
 * Compute the best available ship type for a cache entry.
 * Prefers the AIS type code (from static data) over navigational status.
 *
 * @param {{shipTypeCode:number|null, navStatus:number}} vessel
 * @returns {string} ShipType value
 */
export function computeShipType(vessel) {
  if (vessel.shipTypeCode != null && vessel.shipTypeCode > 0) {
    return classifyShipTypeFromCode(vessel.shipTypeCode);
  }
  return classifyByNavStatus(vessel.navStatus ?? 15);
}

// ---------------------------------------------------------------------------
// MID (Maritime Identification Digits) → ISO 3166-1 alpha-2 country code
// First 3 digits of an MMSI identify the vessel's flag state.
// ---------------------------------------------------------------------------

/** @type {Record<number, string>} */
const MID_FLAG_MAP = {
  // North America
  338: 'US', 366: 'US', 367: 'US', 368: 'US', 369: 'US', 303: 'US',
  316: 'CA', 345: 'MX',
  // Flag-of-convenience / small island registries
  351: 'PA', 352: 'PA', 353: 'PA', 354: 'PA', 355: 'PA',
  356: 'PA', 357: 'PA', 370: 'PA', 371: 'PA', 372: 'PA', 373: 'PA', 374: 'PA',
  636: 'LR', 637: 'LR', 538: 'MH',
  308: 'BS', 309: 'BS', 311: 'BS', 304: 'AG', 305: 'AG',
  310: 'BM', 319: 'KY',
  215: 'MT', 229: 'MT', 248: 'MT', 249: 'MT', 256: 'MT',
  209: 'CY', 210: 'CY', 212: 'CY',
  // Europe
  232: 'GB', 233: 'GB', 234: 'GB', 235: 'GB', 236: 'GI',
  211: 'DE', 218: 'DE',
  226: 'FR', 227: 'FR', 228: 'FR',
  244: 'NL', 245: 'NL', 246: 'NL', 205: 'BE',
  224: 'ES', 225: 'ES', 263: 'PT', 255: 'PT', 204: 'PT',
  247: 'IT',
  237: 'GR', 239: 'GR', 240: 'GR', 241: 'GR',
  257: 'NO', 258: 'NO', 259: 'NO',
  265: 'SE', 266: 'SE', 219: 'DK', 220: 'DK', 230: 'FI', 261: 'PL',
  271: 'TR', 272: 'UA', 273: 'RU', 250: 'IE', 251: 'IS',
  // Asia-Pacific
  412: 'CN', 413: 'CN', 414: 'CN', 477: 'HK', 416: 'TW',
  431: 'JP', 432: 'JP', 440: 'KR', 441: 'KR',
  563: 'SG', 564: 'SG', 565: 'SG', 566: 'SG',
  567: 'TH', 574: 'VN', 533: 'MY', 525: 'ID', 548: 'PH',
  419: 'IN', 503: 'AU', 512: 'NZ',
  // Middle East / Africa
  470: 'AE', 403: 'SA', 422: 'IR', 622: 'EG', 601: 'ZA',
  // South America
  710: 'BR', 701: 'AR', 725: 'CL',
};

/**
 * Derive ISO 3166-1 alpha-2 flag code from the first three MMSI digits.
 *
 * @param {string} mmsi
 * @returns {string|null}
 */
export function mmsiToFlag(mmsi) {
  if (typeof mmsi !== 'string' || mmsi.length < 3) return null;
  const mid = parseInt(mmsi.slice(0, 3), 10);
  return MID_FLAG_MAP[mid] ?? null;
}

/**
 * True when `mmsi` is a real 9-digit AIS MMSI — NOT a VesselFinder SFL
 * position-hash key (e.g. "vfsfl:1234:-5678"). Only MMSI-bearing vessels have an
 * identity to key position history on; position-only SFL gap-fills do not and so
 * are never persisted to ship_snapshots/ships.
 *
 * @param {string} mmsi
 * @returns {boolean}
 */
export function isRealMmsi(mmsi) {
  return typeof mmsi === 'string' && /^\d{9}$/.test(mmsi);
}

/**
 * Decide whether a rolling-union cache entry should be persisted to
 * `ship_snapshots`/`ships` this DB-write cycle, and under which source tag.
 *
 * Policy (the VesselFinder-history fix):
 *   • Stale entries — `lastSeen < freshCutoffMs` — are skipped so they never get
 *     a misleading "now" timestamp (prevents ghost rows for cached-but-silent vessels).
 *   • AIS entries always persist, tagged `'ais'`.
 *   • VesselFinder entries persist ONLY when they carry a real 9-digit MMSI
 *     (tagged `'vesselfinder'`); SFL position-hash gap-fills (e.g. "vfsfl:..")
 *     have no trackable identity and are skipped.
 *
 * A vessel seen by BOTH sources lives as ONE AIS-tagged entry (the VF merge keeps
 * AIS authoritative for position), so this per-entry decision over an MMSI-keyed
 * cache already yields exactly one AIS-preferred row per MMSI per cycle.
 *
 * Pure and exported for unit testing without a live DB/WebSocket.
 *
 * @param {{source?:string, mmsi:string, lastSeen:number}} vessel
 * @param {number} freshCutoffMs - Entries with `lastSeen` below this are skipped
 * @returns {{ persist: boolean, source: 'ais'|'vesselfinder' }}
 */
export function classifyPersistence(vessel, freshCutoffMs) {
  const source = vessel.source === 'vesselfinder' ? 'vesselfinder' : 'ais';
  if (vessel.lastSeen < freshCutoffMs) return { persist: false, source };
  if (source === 'vesselfinder' && !isRealMmsi(vessel.mmsi)) return { persist: false, source };
  return { persist: true, source };
}

// ---------------------------------------------------------------------------
// Haversine + heading math for snapshot dedup
// ---------------------------------------------------------------------------

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6_371_000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) *
    Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function headingDeltaDeg(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

// ---------------------------------------------------------------------------
// Anomaly detection — pure, side-effect-free (exported for unit testing)
// ---------------------------------------------------------------------------

/**
 * Implied speed (knots) between two AIS fixes: great-circle distance ÷ elapsed
 * time. Used to validate fix reachability — a new fix requiring an implausible
 * speed given the time since the prior fix is a spoofing/GPS-jump signature.
 *
 * @param {number} prevLat - Previous fix latitude (deg)
 * @param {number} prevLon - Previous fix longitude (deg)
 * @param {number} curLat - New fix latitude (deg)
 * @param {number} curLon - New fix longitude (deg)
 * @param {number} elapsedMs - Time between the two fixes (ms)
 * @returns {number|null} Implied speed in knots, or `null` when inputs are
 *   non-finite or `elapsedMs <= 0` (caller treats null as "cannot judge").
 */
export function computeImpliedSpeedKn(prevLat, prevLon, curLat, curLon, elapsedMs) {
  if (!(elapsedMs > 0)) return null;
  if (![prevLat, prevLon, curLat, curLon].every((v) => typeof v === 'number' && Number.isFinite(v))) {
    return null;
  }
  const meters = haversineMeters(prevLat, prevLon, curLat, curLon);
  const metersPerSec = meters / (elapsedMs / 1000);
  return metersPerSec * MPS_TO_KN;
}

/**
 * Decide whether an implied speed is physically impossible for a surface vessel.
 *
 * Two independent triggers (OR):
 *   1. Absolute — `impliedKn` exceeds {@link IMPLAUSIBLE_SPEED_CEILING_KN}; no
 *      non-aircraft sustains this (catches ocean-teleport spoofs regardless of
 *      the vessel's reported speed).
 *   2. Relative — `impliedKn` exceeds `IMPLAUSIBLE_SPEED_FACTOR ×
 *      max(reportedSog, IMPLAUSIBLE_SPEED_FLOOR_KN)`; the fix is wildly
 *      out-of-character for this vessel, with the floor preventing slow/stopped
 *      vessels being flagged on ordinary GPS jitter.
 *
 * Defensive: a null/NaN/≤0 `impliedKn` (no usable prior fix) returns `false`,
 * and a missing `reportedSog` is treated as 0 (so only the floor applies).
 *
 * @param {number|null} impliedKn - Implied speed from {@link computeImpliedSpeedKn}
 * @param {number|null|undefined} reportedSog - The new fix's reported SOG (knots)
 * @returns {boolean} `true` when the fix should be flagged impossible-speed
 */
export function isImpossibleSpeed(impliedKn, reportedSog) {
  if (impliedKn == null || !Number.isFinite(impliedKn) || impliedKn <= 0) return false;
  if (impliedKn > IMPLAUSIBLE_SPEED_CEILING_KN) return true;
  const sog = typeof reportedSog === 'number' && Number.isFinite(reportedSog) ? reportedSog : 0;
  const baseline = Math.max(sog, IMPLAUSIBLE_SPEED_FLOOR_KN);
  return impliedKn > baseline * IMPLAUSIBLE_SPEED_FACTOR;
}

/**
 * (Re)compute the dark-ship flag for every vessel in the cache. A vessel is
 * "dark" when it was transmitting on AIS (`source === 'ais'`) but its last fix
 * is older than `timeoutMs`, while still inside the rolling-union window (so it
 * has not yet been evicted). VesselFinder entries are coarse ~2-min snapshot
 * merges, so their absence is NOT a dark-ship signal and they are never flagged.
 *
 * Mutates each entry's `wentDark` in place (sets AND clears, so it is the single
 * authority for the flag). O(n) over the cache — intended to run on the existing
 * collector poll cadence, never in a hot loop.
 *
 * @param {Map<string, object>} cache - The shared shipCache (mutated in place)
 * @param {number} nowMs - Current epoch ms
 * @param {number} [timeoutMs=DARK_SHIP_TIMEOUT_MS] - Silence threshold (ms)
 * @returns {number} Count of vessels currently flagged dark
 */
export function scanDarkShips(cache, nowMs, timeoutMs = DARK_SHIP_TIMEOUT_MS) {
  let darkCount = 0;
  for (const vessel of cache.values()) {
    const isAis = (vessel.source ?? 'ais') === 'ais';
    const lastSeen = typeof vessel.lastSeen === 'number' ? vessel.lastSeen : null;
    const dark = isAis && lastSeen != null && nowMs - lastSeen > timeoutMs;
    vessel.wentDark = dark;
    if (dark) darkCount++;
  }
  return darkCount;
}

// ---------------------------------------------------------------------------
// In-memory ship cache (module-level singleton)
// ---------------------------------------------------------------------------

/**
 * Rolling-union ship cache. Maps MMSI → most-recent observed state.
 * Entries are evicted after `UNION_WINDOW_MS` of absence from AIS messages.
 * This is the live source for /api/ships/global — no DB round-trip needed.
 *
 * @type {Map<string, {mmsi:string, lat:number, lon:number, sog:number, cog:number, heading:number, navStatus:number, name:string, shipTypeCode:number|null, flag:string|null, destination:string|null, imo:number|null, callSign:string|null, lengthM:number|null, widthM:number|null, maxDraught:number|null, eta:string|null, lastSeen:number}>}
 */
const shipCache = new Map();

/**
 * Pending static data keyed by MMSI: captured ShipStaticData messages that
 * arrived before the vessel's first PositionReport. Merged into the cache on
 * first position sighting then cleared.
 *
 * @type {Map<string, {name:string, shipTypeCode:number|null, destination:string|null, flag:string|null, imo:number|null, callSign:string|null, lengthM:number|null, widthM:number|null, maxDraught:number|null, eta:string|null}>}
 */
const pendingStatic = new Map();

/** WS connection state for admin status reporting. */
let wsConnected = false;

/**
 * Returns the current in-memory ship snapshot map.
 * Safe to call at any time — returns an empty map before the first message.
 *
 * @returns {typeof shipCache}
 */
export function getShipCache() {
  return shipCache;
}

/**
 * Returns the current AIS WebSocket connection state.
 *
 * @returns {{ connected: boolean, cacheSize: number }}
 */
export function getShipsStatus() {
  return { connected: wsConnected, cacheSize: shipCache.size };
}

/**
 * Apply a batch of fresh position entries to the rolling-union cache.
 *
 * For each entry, the cache is upserted (merging any existing static metadata).
 * Entries whose `lastSeen` is older than `cutoffMs` are evicted.
 * Exported as a pure function for unit testing without a live WebSocket.
 *
 * Anomaly flags are (re)computed per fix:
 *   • `impossibleSpeed` / `impliedSpeedKn` — when a prior fix exists, the implied
 *     speed between fixes is checked via {@link isImpossibleSpeed}. The newest
 *     position is ALWAYS accepted (least-disruptive), but flagged if implausible.
 *     The flag reflects the latest fix, so it auto-clears on the next plausible
 *     one. Missing prior fix / SOG ⇒ no flag (never throws).
 *   • `wentDark` — cleared to `false` here because a fresh fix means the vessel
 *     is transmitting again; {@link scanDarkShips} re-sets it after silence.
 *
 * @param {Map<string, object>} cache - Rolling-union map (mutated in place)
 * @param {Array<{mmsi:string, lat:number, lon:number, [key:string]:any}>} entries
 * @param {number} nowMs - Current epoch ms; stamps `lastSeen` on upserted entries
 * @param {number} cutoffMs - Epoch ms threshold; entries with `lastSeen < cutoffMs` are evicted
 */
export function applyShipUnionUpdate(cache, entries, nowMs, cutoffMs) {
  for (const entry of entries) {
    const existing = cache.get(entry.mmsi) ?? {};

    // Impossible-speed check: validate the new fix is reachable from the prior
    // cached fix given the elapsed time. Needs a prior position + timestamp;
    // absent (or too-small Δt) ⇒ no flag. The newest position is still accepted.
    let impossibleSpeed = false;
    let impliedSpeedKn = null;
    if (
      typeof existing.lat === 'number' &&
      typeof existing.lon === 'number' &&
      typeof existing.lastSeen === 'number'
    ) {
      const elapsedMs = nowMs - existing.lastSeen;
      if (elapsedMs >= IMPLAUSIBLE_SPEED_MIN_ELAPSED_MS) {
        const implied = computeImpliedSpeedKn(existing.lat, existing.lon, entry.lat, entry.lon, elapsedMs);
        if (isImpossibleSpeed(implied, entry.sog)) {
          impossibleSpeed = true;
          impliedSpeedKn = Math.round(implied);
        }
      }
    }

    // Position fields from the new entry always win; static metadata
    // (name, shipTypeCode, flag, destination) falls back to the existing cache
    // entry so that ShipStaticData enrichment survives subsequent PositionReports.
    // PositionReport entries always carry these fields as null (no static data in
    // the position message), so without this fallback every new position would
    // reset the type code to null — causing all vessels to be classified as 'other'.
    cache.set(entry.mmsi, {
      ...existing,
      ...entry,
      name:         entry.name         || existing.name         || '',
      shipTypeCode: entry.shipTypeCode ?? existing.shipTypeCode ?? null,
      flag:         entry.flag         ?? existing.flag         ?? null,
      destination:  entry.destination  ?? existing.destination  ?? null,
      imo:          entry.imo          ?? existing.imo          ?? null,
      callSign:     entry.callSign     ?? existing.callSign     ?? null,
      lengthM:      entry.lengthM      ?? existing.lengthM      ?? null,
      widthM:       entry.widthM       ?? existing.widthM       ?? null,
      maxDraught:   entry.maxDraught   ?? existing.maxDraught   ?? null,
      eta:          entry.eta          ?? existing.eta          ?? null,
      // Anomaly flags — recomputed each fix (see JSDoc).
      impossibleSpeed,
      impliedSpeedKn,
      wentDark: false,
      lastSeen: nowMs,
    });
  }
  for (const [mmsi, vessel] of cache) {
    if (vessel.lastSeen < cutoffMs) cache.delete(mmsi);
  }
}

// ---------------------------------------------------------------------------
// Create and start the ships collector
// ---------------------------------------------------------------------------

/**
 * Create and start the ships collector.
 *
 * Opens a persistent WebSocket to AISStream.io, populates `shipCache`, and
 * registers a DB-write poll with the collector registry. TTL cleanup runs
 * independently on an hourly timer.
 *
 * @param {import('pg').Pool} pool
 * @param {string} apiKey - Server-side AISStream.io API key
 * @returns {{ stop: () => void }}
 */
export function createShipsCollector(pool, apiKey) {
  let ws = null;
  let backoffMs = MIN_BACKOFF_MS;
  let reconnectTimer = null;
  let ttlTimer = null;
  let ttlInitialTimer = null;
  let stopped = false;

  /** @type {Map<string, {ts:number, lat:number, lon:number, heading:number|null}>} */
  const lastStored = new Map();

  // ── AIS WebSocket ──────────────────────────────────────────────────────────

  function buildSubscribeMessage() {
    return JSON.stringify({
      APIKey: apiKey,
      BoundingBoxes: [[[-90, -180], [90, 180]]],
      FilterMessageTypes: ['PositionReport', 'ShipStaticData'],
    });
  }

  function handleRawMessage(data) {
    let msg;
    try {
      msg = JSON.parse(typeof data === 'string' ? data : data.toString('utf8'));
    } catch {
      return;
    }

    const { MessageType, MetaData, Message } = msg;
    if (!MetaData) return;

    const mmsiRaw = MetaData.MMSI ?? MetaData.MMSI_String;
    if (mmsiRaw == null) return;
    const mmsi = String(mmsiRaw);

    if (MessageType === 'PositionReport') {
      const report = Message?.PositionReport;
      if (!report) return;

      const lat = numOrNull(MetaData.latitude ?? report.Latitude);
      const lon = numOrNull(MetaData.longitude ?? report.Longitude);
      if (lat == null || lon == null) return;
      if (lat === 0 && lon === 0) return; // null-island
      if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return;

      const sog = numOrNull(report.Sog) ?? 0;
      const cog = numOrNull(report.Cog) ?? 0;
      const rawHeading = numOrNull(report.TrueHeading);
      const heading = (rawHeading != null && rawHeading !== HEADING_UNAVAILABLE)
        ? rawHeading
        : cog;
      const navStatus = typeof report.NavigationalStatus === 'number'
        ? Math.trunc(report.NavigationalStatus)
        : 15;

      // Merge any pending static data captured before this first position.
      const pending = pendingStatic.get(mmsi);
      if (pending) pendingStatic.delete(mmsi);

      const nowMs = Date.now();
      const entry = {
        mmsi,
        source: 'ais',
        lat,
        lon,
        sog,
        cog,
        heading,
        navStatus,
        name: pending?.name ?? (MetaData.ShipName?.trim() || ''),
        shipTypeCode: pending?.shipTypeCode ?? null,
        flag: pending?.flag ?? mmsiToFlag(mmsi),
        destination: pending?.destination ?? null,
        imo: pending?.imo ?? null,
        callSign: pending?.callSign ?? null,
        lengthM: pending?.lengthM ?? null,
        widthM: pending?.widthM ?? null,
        maxDraught: pending?.maxDraught ?? null,
        eta: pending?.eta ?? null,
      };

      applyShipUnionUpdate(shipCache, [entry], nowMs, nowMs - UNION_WINDOW_MS);

    } else if (MessageType === 'ShipStaticData') {
      const staticData = Message?.ShipStaticData;
      if (!staticData) return;

      const name = staticData.Name?.trim() || MetaData.ShipName?.trim() || '';
      const shipTypeCode = intOrNull(staticData.Type);
      const destination = staticData.Destination?.trim() || null;
      const flag = mmsiToFlag(mmsi);
      const imo = intOrNull(staticData.ImoNumber);
      const callSign = staticData.CallSign?.trim() || null;
      const dimA = numOrNull(staticData.Dimension?.A);
      const dimB = numOrNull(staticData.Dimension?.B);
      const dimC = numOrNull(staticData.Dimension?.C);
      const dimD = numOrNull(staticData.Dimension?.D);
      const lengthM = (dimA != null && dimB != null && (dimA + dimB) > 0) ? dimA + dimB : null;
      const widthM  = (dimC != null && dimD != null && (dimC + dimD) > 0) ? dimC + dimD : null;
      const maxDraught = numOrNull(staticData.MaximumStaticDraught);
      const eta = typeof staticData.Eta === 'string' ? staticData.Eta.trim() || null : null;

      const existing = shipCache.get(mmsi);
      if (existing) {
        // Enrich the live cache entry — static data arrives every ~6 minutes.
        shipCache.set(mmsi, {
          ...existing,
          name: name || existing.name,
          shipTypeCode: shipTypeCode ?? existing.shipTypeCode,
          destination: destination ?? existing.destination,
          flag: existing.flag ?? flag,
          imo: imo ?? existing.imo ?? null,
          callSign: callSign ?? existing.callSign ?? null,
          lengthM: lengthM ?? existing.lengthM ?? null,
          widthM: widthM ?? existing.widthM ?? null,
          maxDraught: maxDraught ?? existing.maxDraught ?? null,
          eta: eta ?? existing.eta ?? null,
        });
      } else {
        // Store static data until the vessel's first PositionReport arrives.
        pendingStatic.set(mmsi, { name, shipTypeCode, destination, flag, imo, callSign, lengthM, widthM, maxDraught, eta });
      }
    }
  }

  function connectAis() {
    if (stopped) return;
    if (!apiKey) {
      console.warn('[ships] AISSTREAM_API_KEY not set — shipCache will remain empty; set key to enable ship recording');
      return;
    }

    console.log('[ships] connecting to AIS upstream...');
    ws = new WS(AIS_UPSTREAM_URL);

    ws.on('open', () => {
      backoffMs = MIN_BACKOFF_MS;
      wsConnected = true;
      console.log('[ships] AIS upstream connected — subscribed globally (PositionReport + ShipStaticData)');
      ws.send(buildSubscribeMessage());
    });

    ws.on('message', (data) => {
      try {
        handleRawMessage(data);
      } catch (err) {
        console.error('[ships] message handler error:', err.message);
      }
    });

    ws.on('error', (err) => {
      wsConnected = false;
      console.error('[ships] AIS WS error:', err.message);
    });

    ws.on('close', (code) => {
      ws = null;
      wsConnected = false;
      if (stopped) return;
      console.log(`[ships] AIS WS closed (code ${code}) — reconnecting in ${backoffMs}ms`);
      reconnectTimer = setTimeout(() => {
        backoffMs = Math.min(backoffMs * BACKOFF_FACTOR, MAX_BACKOFF_MS);
        connectAis();
      }, backoffMs);
    });
  }

  // ── DB-write poll (registry-managed, 30 s default) ─────────────────────────

  async function poll() {
    const tsMs = Date.now();
    const tsIso = new Date(tsMs).toISOString();

    // Dark-ship scan: reuse the registry poll cadence (30 s) rather than a hot
    // loop. O(n) over the cache — flags AIS vessels that went silent past the
    // timeout (and clears the flag for those still reporting). Runs before the
    // DB work so a transient DB failure never suspends anomaly detection.
    const darkCount = scanDarkShips(shipCache, tsMs);
    if (darkCount > 0) {
      console.log(`[ships] dark-ship scan flagged ${darkCount} vessel(s) silent > ${DARK_SHIP_TIMEOUT_MS / 60_000}m`);
    }

    // Only persist vessels freshly seen within the current DB-write window.
    // Cache entries still present but not recently observed would get a
    // misleading "now" timestamp — omitting them prevents stale ghost rows.
    const freshCutoffMs = tsMs - (DEFAULT_DB_WRITE_INTERVAL_MS + 5_000);

    const snap = { mmsi: [], lat: [], lon: [], sog: [], cog: [], heading: [], source: [] };
    const dim = {
      mmsi: [], name: [], shipTypeCode: [], flag: [], destination: [],
      lat: [], lon: [], sog: [], cog: [], heading: [], source: [],
    };

    for (const vessel of shipCache.values()) {
      // classifyPersistence encodes the persist policy (fresh-window gate, VF
      // MMSI gating, source tag) — see its JSDoc. Iterating the MMSI-keyed cache
      // already yields exactly ONE AIS-preferred row per MMSI per cycle.
      const { persist: shouldPersist, source } = classifyPersistence(vessel, freshCutoffMs);
      if (!shouldPersist) continue;
      const { mmsi, lat, lon, sog, cog, heading, name, shipTypeCode, flag, destination } = vessel;

      dim.mmsi.push(mmsi);
      dim.name.push(name || null);
      dim.shipTypeCode.push(shipTypeCode ?? null); // VF entries carry no numeric type code
      dim.flag.push(flag ?? null);
      dim.destination.push(destination ?? null);   // VF entries carry no destination
      dim.lat.push(lat);
      dim.lon.push(lon);
      dim.sog.push(sog);
      dim.cog.push(cog);
      dim.heading.push(heading != null ? Math.trunc(heading) : null);
      dim.source.push(source);

      // Snapshot dedup: only store if vessel moved/changed since last stored.
      const prev = lastStored.get(mmsi);
      let store = !prev;
      if (prev) {
        if (tsMs - prev.ts >= MIN_INTERVAL_MS) store = true;
        else if (haversineMeters(prev.lat, prev.lon, lat, lon) >= MIN_DISTANCE_M) store = true;
        else if (
          heading != null && prev.heading != null &&
          headingDeltaDeg(prev.heading, heading) >= MIN_HEADING_DEG
        ) store = true;
      }
      if (store) {
        snap.mmsi.push(mmsi);
        snap.lat.push(lat);
        snap.lon.push(lon);
        snap.sog.push(sog);
        snap.cog.push(cog);
        snap.heading.push(heading != null ? Math.trunc(heading) : null);
        snap.source.push(source);
        lastStored.set(mmsi, { ts: tsMs, lat, lon, heading });
      }
    }

    return persist(snap, dim, tsIso);
  }

  async function persist(snap, dim, tsIso) {
    if (dim.mmsi.length === 0) return { newSnapshots: 0, newShips: 0 };

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      let newSnapshots = 0;
      if (snap.mmsi.length > 0) {
        const res = await client.query(
          `INSERT INTO ship_snapshots (mmsi, ts, lat, lon, sog, cog, heading, source)
           SELECT u.mmsi, $7::timestamptz, u.lat, u.lon, u.sog, u.cog, u.heading, u.source
           FROM UNNEST($1::text[], $2::float8[], $3::float8[], $4::float8[], $5::float8[], $6::int[], $8::text[])
             AS u(mmsi, lat, lon, sog, cog, heading, source)
           ON CONFLICT (mmsi, ts) DO NOTHING`,
          [snap.mmsi, snap.lat, snap.lon, snap.sog, snap.cog, snap.heading, tsIso, snap.source],
        );
        newSnapshots = res.rowCount;
      }

      // The ship_snapshots_1m rollup is a TRUE downsample of the raw rows above,
      // produced out-of-band by db/rollupBackfill.mjs (one last-fix row per mmsi
      // per 5-min bucket). It is deliberately NOT written from this live batch:
      // doing so emits a row for every reporting vessel every cycle and inflates
      // the rollup toward raw size (the ~16M-row bug this re-arch fixed). See
      // rollupConfig.mjs for the design rationale.

      let newShips = 0;
      if (dim.mmsi.length > 0) {
        const res = await client.query(
          `WITH upserted AS (
             INSERT INTO ships (mmsi, name, ship_type_code, flag, destination,
                                first_seen, last_seen, last_lat, last_lon,
                                last_sog, last_cog, last_heading, source)
             SELECT u.mmsi, u.name, u.ship_type_code, u.flag, u.destination,
                    $11::timestamptz, $11::timestamptz,
                    u.lat, u.lon, u.sog, u.cog, u.heading, u.source
             FROM UNNEST($1::text[], $2::text[], $3::int[], $4::text[], $5::text[],
                         $6::float8[], $7::float8[], $8::float8[], $9::float8[], $10::int[], $12::text[])
               AS u(mmsi, name, ship_type_code, flag, destination, lat, lon, sog, cog, heading, source)
             ON CONFLICT (mmsi) DO UPDATE SET
               name           = COALESCE(EXCLUDED.name, ships.name),
               ship_type_code = COALESCE(EXCLUDED.ship_type_code, ships.ship_type_code),
               flag           = COALESCE(EXCLUDED.flag, ships.flag),
               destination    = COALESCE(EXCLUDED.destination, ships.destination),
               last_seen      = EXCLUDED.last_seen,
               last_lat       = EXCLUDED.last_lat,
               last_lon       = EXCLUDED.last_lon,
               last_sog       = EXCLUDED.last_sog,
               last_cog       = EXCLUDED.last_cog,
               last_heading   = EXCLUDED.last_heading,
               source         = EXCLUDED.source
             RETURNING (xmax = 0) AS inserted
           )
           SELECT count(*) FILTER (WHERE inserted) AS new_ships FROM upserted`,
          [
            dim.mmsi, dim.name, dim.shipTypeCode, dim.flag, dim.destination,
            dim.lat, dim.lon, dim.sog, dim.cog, dim.heading, tsIso, dim.source,
          ],
        );
        newShips = Number(res.rows[0]?.new_ships ?? 0);
      }

      await client.query('COMMIT');
      return { newSnapshots, newShips };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  // ── TTL cleanup (hourly, independent of registry poll lifecycle) ───────────

  async function runTtlCleanup() {
    try {
      const snapRes = await pool.query(
        `DELETE FROM ship_snapshots WHERE ts < now() - ($1::int * interval '1 day')`,
        [RETENTION_DAYS],
      );
      if (snapRes.rowCount > 0) {
        console.log(`[ships] TTL cleanup removed ${snapRes.rowCount} snapshot(s) older than ${RETENTION_DAYS} days`);
      }

      // Prune the rollup to the SHORT playback-window retention (24h), not the
      // raw 5-day retention. The rollup only backs wide-window playback, which is
      // itself capped at ROLLUP_RETENTION_HOURS, so anything older is dead weight.
      // This aggressive prune is the PRIMARY lever bounding rollup size (see
      // rollupConfig.mjs).
      const rollupRes = await pool.query(
        `DELETE FROM ship_snapshots_1m WHERE bucket_ts < now() - ($1::int * interval '1 hour')`,
        [ROLLUP_RETENTION_HOURS],
      );
      if (rollupRes.rowCount > 0) {
        console.log(`[ships] TTL cleanup removed ${rollupRes.rowCount} rollup bucket(s) older than ${ROLLUP_RETENTION_HOURS}h`);
      }
      const dimRes = await pool.query(
        `DELETE FROM ships WHERE last_seen < now() - ($1::int * interval '1 day')`,
        [RETENTION_DAYS],
      );
      if (dimRes.rowCount > 0) {
        console.log(`[ships] TTL cleanup removed ${dimRes.rowCount} stale vessel(s) from ships dimension`);
      }
    } catch (err) {
      console.error('[ships] TTL cleanup failed:', err.message);
    }
  }

  // ── Wiring ─────────────────────────────────────────────────────────────────

  // Start the persistent AIS WebSocket immediately.
  connectAis();

  // The registry manages the DB-write interval (30 s default; admin-overridable).
  registerCollector({
    name: SHIPS_COLLECTOR_NAME,
    intervalMs: DEFAULT_DB_WRITE_INTERVAL_MS,
    enabled: true,
    poll,
  });

  // TTL cleanup runs independently so pausing the DB-write poll does not
  // suspend retention enforcement.
  ttlInitialTimer = setTimeout(runTtlCleanup, TTL_INITIAL_DELAY_MS);
  ttlTimer = setInterval(runTtlCleanup, TTL_CLEANUP_INTERVAL_MS);

  return {
    stop() {
      stopped = true;
      wsConnected = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ttlInitialTimer) clearTimeout(ttlInitialTimer);
      if (ttlTimer) clearInterval(ttlTimer);
      if (ws) ws.terminate();
      ws = null;
    },
  };
}
