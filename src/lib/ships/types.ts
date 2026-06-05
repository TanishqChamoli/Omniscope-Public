/**
 * Ship position data from AIS Stream.
 *
 * @see https://aisstream.io/documentation
 */

/** Ship type category derived from AIS message type indicators */
export type ShipType =
  | 'cargo'
  | 'tanker'
  | 'passenger'
  | 'fishing'
  | 'tug'
  | 'military'
  | 'sailing'
  | 'pleasure'
  | 'hsc'       // High-speed craft
  | 'other';

/** Canonical ordered list of all ship types, used for filter initialisation. */
export const ALL_SHIP_TYPES: readonly ShipType[] = [
  'cargo',
  'tanker',
  'passenger',
  'fishing',
  'tug',
  'military',
  'sailing',
  'pleasure',
  'hsc',
  'other',
] as const;

/** Human-readable label for each ship type, used in the layer-panel legend. */
export const SHIP_TYPE_LABEL: Record<ShipType, string> = {
  cargo:     'Cargo',
  tanker:    'Tanker',
  passenger: 'Passenger',
  fishing:   'Fishing',
  tug:       'Tug / Towing',
  military:  'Military',
  sailing:   'Sailing',
  pleasure:  'Pleasure Craft',
  hsc:       'High-Speed Craft',
  other:     'Other / Unknown',
};

/**
 * Hex colour for each ship type.
 *
 * These values are the single source of truth shared by both the canvas icon
 * generator (`src/components/ships/icons.ts`) and the layer-panel legend
 * (`ShipControls.tsx`), so legend swatches always match globe markers.
 */
export const SHIP_TYPE_COLOR: Record<ShipType, string> = {
  cargo:     '#81d4fa', // light blue   – cargo vessels
  tanker:    '#ffcc80', // orange       – tankers
  passenger: '#ce93d8', // purple       – passenger ships
  fishing:   '#a5d6a7', // green        – fishing vessels
  tug:       '#fb923c', // amber-orange – tugs / towing
  military:  '#ef4444', // red          – military / law-enforcement
  sailing:   '#a78bfa', // violet       – sailing vessels
  pleasure:  '#f9a8d4', // pink         – pleasure craft
  hsc:       '#2dd4bf', // teal         – high-speed craft
  other:     '#94a3b8', // slate        – other / unknown
};

/**
 * Normalized ship position used throughout Omniscope.
 * Each ship is uniquely identified by its MMSI (Maritime Mobile Service Identity).
 */
export interface Ship {
  /** Maritime Mobile Service Identity — unique vessel ID */
  mmsi: string;
  /** Ship name (from AIS static data, may be empty) */
  name: string;
  /** Latitude in decimal degrees (-90 to 90) */
  lat: number;
  /** Longitude in decimal degrees (-180 to 180) */
  lon: number;
  /** Speed over ground in knots */
  sog: number;
  /** Course over ground in degrees (0-360) */
  cog: number;
  /** True heading in degrees (0-360), 511 = not available */
  heading: number;
  /** Timestamp of last position update (ms since epoch) */
  lastUpdate: number;
  /** Categorized ship type */
  shipType: ShipType;
  /**
   * Provenance of this vessel record.
   *
   * - `'ais'` — live AIS position report (authoritative for position/kinematics).
   * - `'vesselfinder'` — VesselFinder supplementary snapshot (coarse gap-fill,
   *   merged server-side into `/api/ships/global` and client-side from the
   *   on-demand viewport densification endpoint).
   *
   * Absent on legacy records; treat `undefined` as `'ais'` (the default
   * transmitting source). Drives the amber gap-fill tint on the globe.
   */
  source?: 'ais' | 'vesselfinder';
  /**
   * Raw AIS navigational status code (0-15).
   *
   * Common values: 0 = under way using engine, 1 = at anchor, 5 = moored,
   * 7 = engaged in fishing, 8 = under way sailing, 15 = undefined/default.
   * Use a lookup table to render a human-readable label.
   */
  navStatus: number;

  // ── Static data from AIS ShipStaticData messages (all optional) ─────────
  /** ISO 3166-1 alpha-2 flag / registry code derived from MMSI MID */
  flag?: string;
  /** IMO vessel identification number (7 digits; absent for small vessels) */
  imo?: number;
  /** AIS radio call sign */
  callSign?: string;
  /** Vessel length in metres (bow-to-stern AIS dimensions A + B) */
  lengthM?: number;
  /** Vessel beam (width) in metres (port + starboard AIS dimensions C + D) */
  widthM?: number;
  /** Maximum static draught in metres */
  draughtM?: number;
  /** Destination port (from AIS voyage data) */
  destination?: string;
  /** Estimated time of arrival string (from AIS voyage data, e.g. "MM-DD HH:MM") */
  eta?: string;

  // ── Anomaly flags (server-side detection, all optional & backward-compatible) ─
  /**
   * `true` when the vessel's most recent AIS fix implied a physically impossible
   * speed from its prior fix (likely AIS spoofing / position jump). Detected
   * backend-side in `proxy/db/shipsCollector.mjs`.
   */
  impossibleSpeed?: boolean;
  /** Implied speed (knots) of the flagged jump — present only with `impossibleSpeed`. */
  impliedSpeedKn?: number;
  /**
   * `true` when the vessel was transmitting on AIS and then went silent past the
   * dark-ship timeout while still within the cache window. Cleared when AIS
   * updates resume.
   */
  wentDark?: boolean;
}

/** AIS Stream WebSocket connection states */
export type ConnectionState = 'idle' | 'connecting' | 'open' | 'closed' | 'error';

/**
 * Raw AIS Stream PositionReport message structure.
 * This is the envelope format received from the WebSocket.
 *
 * Note: `MMSI_String` is documented as string but the live feed sends it as a
 * number. Always coerce with `String(...)` before use.
 */
export interface AisStreamMessage {
  MessageType: string;
  MetaData: {
    MMSI: number;
    MMSI_String: number | string;
    ShipName: string;
    latitude: number;
    longitude: number;
    time_utc: string;
  };
  Message: {
    PositionReport?: {
      Latitude: number;
      Longitude: number;
      Sog: number;
      Cog: number;
      TrueHeading: number;
      NavigationalStatus: number;
      RateOfTurn: number;
      UserID: number;
      Valid: boolean;
      /** Message subtype id (1/2/3 for Class A position reports). */
      MessageID?: number;
      /** UTC second of the report (0-59); not always present on the feed. */
      Timestamp?: number;
    };
  };
}

/**
 * Result of attempting to parse a raw AIS Stream message into a {@link Ship}.
 * Discriminated on `ok` so callers can log a precise failure reason.
 */
export type ParseResult =
  | { ok: true; ship: Ship }
  | { ok: false; reason: string };

/** AIS sentinel value for TrueHeading meaning "not available". */
const HEADING_UNAVAILABLE = 511;

/**
 * Parse a raw AIS Stream PositionReport envelope into a normalized {@link Ship}.
 *
 * This is a pure function (no side effects) so it can be unit-tested against
 * real captured messages. The live feed quirks it accounts for:
 * - `MetaData.MMSI` / `MMSI_String` arrive as NUMBERS, not strings — coerced
 *   with `String(...)` so they can key the ships Map.
 * - `ShipName` carries trailing padding whitespace — trimmed.
 * - `TrueHeading === 511` means "not available" — falls back to `Cog`.
 * - Position is taken from `MetaData` (always present) with a fallback to the
 *   `PositionReport` body.
 *
 * @param msg - Raw envelope as received from the WebSocket
 * @param now - Current time in ms since epoch (injected for testability)
 * @returns `{ ok: true, ship }` on success, or `{ ok: false, reason }` if the
 *          message is not a usable position report
 */
export function parsePositionReport(msg: AisStreamMessage, now: number): ParseResult {
  const report = msg.Message?.PositionReport;
  if (!report) {
    return { ok: false, reason: 'no PositionReport in Message' };
  }

  const meta = msg.MetaData;
  if (!meta) {
    return { ok: false, reason: 'no MetaData' };
  }

  const lat = meta.latitude ?? report.Latitude;
  const lon = meta.longitude ?? report.Longitude;
  if (lat == null || lon == null || Number.isNaN(lat) || Number.isNaN(lon)) {
    return { ok: false, reason: 'missing lat/lon' };
  }
  // (0, 0) is "null island" — a common AIS placeholder for unknown position.
  if (lat === 0 && lon === 0) {
    return { ok: false, reason: 'null-island (0,0) position' };
  }
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return { ok: false, reason: `out-of-range lat/lon (${lat}, ${lon})` };
  }

  const mmsiRaw = meta.MMSI ?? meta.MMSI_String;
  if (mmsiRaw == null) {
    return { ok: false, reason: 'missing MMSI' };
  }

  // TrueHeading 511 means "not available" in AIS — fall back to course.
  const heading = report.TrueHeading !== HEADING_UNAVAILABLE ? report.TrueHeading : report.Cog;

  const ship: Ship = {
    mmsi: String(mmsiRaw),
    name: meta.ShipName?.trim() || '',
    lat,
    lon,
    sog: report.Sog,
    cog: report.Cog,
    heading,
    lastUpdate: now,
    shipType: classifyShipType(report.NavigationalStatus),
    navStatus: report.NavigationalStatus,
  };

  return { ok: true, ship };
}

/**
 * Classify a vessel category from its raw AIS type code (0–99, from ShipStaticData).
 *
 * This is the frontend mirror of the backend `classifyShipTypeFromCode` in
 * `proxy/db/shipsCollector.mjs`.  Keep both in sync.
 *
 * @param code - Raw AIS type code stored as `ship_type_code` in the DB, or null
 * @returns The matching {@link ShipType} (falls back to `'other'` for unknown codes)
 */
export function classifyShipTypeFromCode(code: number | null | undefined): ShipType {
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
 * Classify a ship type based on AIS navigational status and MMSI range.
 * Full classification requires static data messages, but we can infer
 * basic categories from navigational status.
 */
export function classifyShipType(navStatus: number): ShipType {
  switch (navStatus) {
    case 0: return 'other';      // Under way using engine
    case 1: return 'other';      // At anchor
    case 2: return 'other';      // Not under command
    case 3: return 'other';      // Restricted manoeuvrability
    case 4: return 'other';      // Constrained by draught
    case 5: return 'other';      // Moored
    case 6: return 'other';      // Aground
    case 7: return 'fishing';    // Engaged in fishing
    case 8: return 'sailing';    // Under way sailing
    case 9: return 'hsc';        // Reserved for HSC
    case 14: return 'other';     // AIS-SART
    default: return 'other';
  }
}
