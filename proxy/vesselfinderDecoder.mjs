/**
 * proxy/vesselfinderDecoder.mjs
 *
 * Decoders for VesselFinder's unofficial, undocumented binary map endpoints.
 *
 * ⚠  UNOFFICIAL / UNDOCUMENTED SOURCE — reverse-engineered; format may break
 *    without notice if VesselFinder updates their API.
 *
 * Validated format (reverse-engineered in notes/vf/):
 *
 *   SFL endpoint — https://www.vesselfinder.com/api/pub/sfl?…
 *     • 4-byte ASCII header "CECV" (magic — checked on every decode)
 *     • N × 11-byte fixed records (position-only, no MMSI):
 *         [0:4]  int32BE  lat × 600 000
 *         [4:8]  int32BE  lon × 600 000
 *         [8]    uint8    SOG × 10 (knots)
 *         [9]    uint8    COG × 11.25° (0–32 steps, wraps at 360°)
 *         [10]   uint8    bit7 = nav-status flag; bits6:0 = AIS ship-type code (0–99)
 *
 *   MP2 endpoint — https://www.vesselfinder.com/api/pub/mp2?…
 *     • 16-byte header (skip)
 *     • Variable-length records (MMSI + name):
 *         [0]      uint8    bits7:6 = nav-status flag; bits5:0 × 0.5 = SOG knots
 *         [1]      uint8    COG: (((b>>4)*2 + (b&1)) * 22.5) % 360 degrees
 *         [2:6]    uint32BE MMSI
 *         [6:10]   int32BE  lat × 600 000
 *         [10:14]  int32BE  lon × 600 000
 *         [14]     uint8    VF ship-type code (VF-internal, NOT an AIS code — see classifyVfShipType)
 *         [15]     uint8    name byte length (0–64)
 *         [16:N]   Latin-1  vessel name
 *
 * Ship-type classification
 * ─────────────────────────
 *   SFL byte[10] bits[6:0] — standard AIS type code 0–99; classified via classifyAisShipType().
 *   MP2 byte[14]            — VF-internal code 1–140; classified via classifyVfShipType().
 *
 *   Both functions resolve to the app's ShipType vocabulary:
 *   'cargo' | 'tanker' | 'passenger' | 'fishing' | 'tug' | 'military' |
 *   'sailing' | 'pleasure' | 'hsc' | 'other'
 *
 *   The resolved shipType is emitted directly on each decoded ship record so
 *   server.mjs can forward it to the frontend without additional classification
 *   calls, and the type-filter / icon logic in ShipLayer works identically for
 *   VF ships and AIS ships.
 */

const SCALE = 600_000;
const SFL_MAGIC = 'CECV';
const SFL_HEADER_SIZE = 4;
const SFL_STRIDE = 11;
const MP2_HEADER_SIZE = 16;

/** True iff v is a syntactically valid 9-digit MMSI (100 000 000–999 999 999). */
function isValidMmsi(v) {
  return Number.isInteger(v) && v >= 100_000_000 && v <= 999_999_999;
}

/** Read a signed big-endian int32 from buf at byte offset off. */
function readInt32BE(buf, off) {
  const v =
    ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0;
  return v >= 0x80000000 ? v - 0x100000000 : v;
}

/** Read an unsigned big-endian uint32 from buf at byte offset off. */
function readUInt32BE(buf, off) {
  return (
    buf[off] * 0x1000000 +
    (buf[off + 1] << 16) +
    (buf[off + 2] << 8) +
    buf[off + 3]
  );
}

/**
 * Classify a VesselFinder MP2 type byte (byte[14]) to the app's ShipType.
 *
 * byte[14] encodes:
 *   bit7 = Class-A / large-vessel flag (present for AIS Class-A transponders;
 *          carries NO additional type information — stripped before mapping).
 *   bits[6:0] = VF vessel category code.
 *
 * Main category mapping (lower 7 bits), cross-referenced against VesselFinder's
 * type classification system and validated against the sample binary data
 * (notes/vf/mp2.bin, 1 343 ships, 66 distinct values):
 *
 *   code  ships (raw + Class-A variant)  ShipType    evidence
 *   ────  ──────────────────────────────  ──────────  ───────────────────────────
 *     1   321 + 36 = 357 (27%)           cargo       most-common VF category; matches
 *                                                     global cargo fleet dominance
 *     2   114 + 82 = 196 (15%)           tanker      second-most VF category
 *     3    76 + 56 = 132 (10%)           passenger   SALISH MIST (BC ferry), CONTOY
 *                                                     (Mexican ferry) confirmed as type 3
 *     4    35 + 52 =  87  (6%)           tug         aligns with VF's API 'Tug / Towing'
 *     5    34 + 45 =  79  (6%)           hsc         VF API 'High Speed Craft'
 *     6    28 + 45 =  73  (5%)           other       'Special Craft' (SAR, law
 *                                                     enforcement, research) — no exact
 *                                                     ShipType; safest as 'other'
 *     7    29 + 40 =  69  (5%)           pleasure    VF API 'Pleasure Craft'
 *     8    16 + 46 =  62  (5%)           sailing     VF API 'Sailing'
 *     9     9 + 43 =  52  (4%)           fishing     VF API 'Fishing'
 *    10    11 + 40 =  51  (4%)           military    VF API 'Military'
 *    11     8 + 40 =  48  (4%)           other       Dredger / Underwater ops
 *    12     5 + 16 =  21  (2%)           other       Other / Unknown
 *
 * Codes 13–59 are sparse in the observed data (1–8 ships each, ~10% total).
 * Their exact semantics are unconfirmed and they safely default to 'other'.
 * Codes 0 and 60–127 were not observed in the sample; also default to 'other'.
 *
 * @param {number} typeCode - Raw byte[14] value from an MP2 record (0–255)
 * @returns {'cargo'|'tanker'|'passenger'|'fishing'|'tug'|'military'|'sailing'|'pleasure'|'hsc'|'other'}
 */
export function classifyVfShipType(typeCode) {
  const cat = typeCode & 0x7f; // strip bit7 Class-A flag
  switch (cat) {
    case 1:  return 'cargo';
    case 2:  return 'tanker';
    case 3:  return 'passenger';
    case 4:  return 'tug';
    case 5:  return 'hsc';
    case 7:  return 'pleasure';
    case 8:  return 'sailing';
    case 9:  return 'fishing';
    case 10: return 'military';
    // 6  = Special Craft (SAR, law enforcement, port tender, research) → 'other'
    // 11 = Dredger / Underwater operations → 'other'
    // 12 = Other / Unknown → 'other'
    // 13–59: sparse sub-types with unconfirmed semantics → 'other'
    // 0, 60–127: not observed in sample data → 'other'
    default: return 'other';
  }
}

/**
 * Classify a standard AIS ship-type code (0–99) from the SFL type byte bits[6:0].
 *
 * Mirrors `classifyShipTypeFromCode` in `src/lib/ships/types.ts` and
 * `proxy/db/shipsCollector.mjs`.  Inlined here so the decoder module is
 * self-contained and does not depend on sibling modules at import time.
 *
 * @param {number} aisCode - AIS type code 0–99
 * @returns {'cargo'|'tanker'|'passenger'|'fishing'|'tug'|'military'|'sailing'|'pleasure'|'hsc'|'other'}
 */
export function classifyAisShipType(aisCode) {
  if (aisCode >= 70 && aisCode <= 79) return 'cargo';
  if (aisCode >= 80 && aisCode <= 89) return 'tanker';
  if (aisCode >= 60 && aisCode <= 69) return 'passenger';
  if (aisCode === 30) return 'fishing';
  if (aisCode === 52 || aisCode === 31 || aisCode === 32) return 'tug';
  if (aisCode === 35 || aisCode === 55) return 'military';
  if (aisCode === 36) return 'sailing';
  if (aisCode === 37) return 'pleasure';
  if (aisCode >= 40 && aisCode <= 49) return 'hsc';
  return 'other';
}

/**
 * Decode the SFL (position-only) binary blob from VesselFinder.
 *
 * SFL ships carry no MMSI or name — only position, speed, course, and
 * approximate type.  They are used as gap-fill: include them only where the
 * identified MP2 set has no nearby vessel.
 *
 * Returns `[]` on magic mismatch or truncated buffer (fail-safe — caller
 * can always distinguish an empty result from a thrown error).
 *
 * @param {Buffer} buf  Raw (gzip-decoded) response body
 * @returns {Array<{mmsi:undefined, name:undefined, lat:number, lon:number,
 *   sog:number, cog:number, shipType:string, shipTypeCode:number, source:'vesselfinder'}>}
 */
export function decodeSfl(buf) {
  if (buf.length < SFL_HEADER_SIZE) return [];
  if (buf.slice(0, 4).toString('ascii') !== SFL_MAGIC) return [];

  const count = Math.floor((buf.length - SFL_HEADER_SIZE) / SFL_STRIDE);
  const ships = [];

  for (let i = 0; i < count; i++) {
    const off = SFL_HEADER_SIZE + i * SFL_STRIDE;
    const lat = readInt32BE(buf, off) / SCALE;
    const lon = readInt32BE(buf, off + 4) / SCALE;

    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;

    const sog = buf[off + 8] / 10;           // ×10 encoding → knots
    const cog = (buf[off + 9] * 11.25) % 360; // 32 steps of 11.25° each
    const b10 = buf[off + 10];
    const shipTypeCode = b10 & 0x7f;          // lower 7 bits = AIS type code

    ships.push({
      lat,
      lon,
      sog,
      cog,
      shipTypeCode,
      shipType: classifyAisShipType(shipTypeCode),
      source: 'vesselfinder',
    });
  }

  return ships;
}

/**
 * Decode the MP2 (identified vessels) binary blob from VesselFinder.
 *
 * MP2 ships carry a validated 9-digit MMSI and vessel name, making them
 * directly deduplicate-able against the live AIS stream.
 *
 * Parsing is strict: any record with an invalid MMSI, out-of-range coordinates,
 * or implausible name length signals de-synchronisation and halts the parse
 * (variable-length records cannot be recovered after desync).
 *
 * Returns `[]` on failure — never throws.
 *
 * @param {Buffer} buf  Raw (gzip-decoded) response body
 * @returns {Array<{mmsi:string, name:string, lat:number, lon:number,
 *   sog:number, cog:number, shipType:string, shipTypeCode:number, source:'vesselfinder'}>}
 */
export function decodeMp2(buf) {
  if (buf.length < MP2_HEADER_SIZE) return [];

  const ships = [];
  let pos = MP2_HEADER_SIZE; // skip 16-byte header

  while (pos + 16 <= buf.length) {
    const b0 = buf[pos];
    const b1 = buf[pos + 1];
    const mmsiRaw = readUInt32BE(buf, pos + 2);
    const lat = readInt32BE(buf, pos + 6) / SCALE;
    const lon = readInt32BE(buf, pos + 10) / SCALE;
    const shipTypeCode = buf[pos + 14];
    const nameLen = buf[pos + 15];

    // Invalid MMSI → binary stream is de-synchronised; stop.
    if (!isValidMmsi(mmsiRaw)) break;

    // Invalid coordinates → de-synchronised; stop.
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) break;

    // Implausible name length → de-synchronised; stop.
    if (nameLen > 64 || pos + 16 + nameLen > buf.length) break;

    const sog = (b0 & 0x3f) * 0.5;                          // bits5:0 × 0.5 kn
    const cog = (((b1 >> 4) * 2 + (b1 & 1)) * 22.5) % 360; // 32-step COG encoding
    const name = nameLen > 0
      ? buf.slice(pos + 16, pos + 16 + nameLen).toString('latin1')
      : '';

    ships.push({
      mmsi: String(mmsiRaw),
      name,
      lat,
      lon,
      sog,
      cog,
      shipTypeCode,
      shipType: classifyVfShipType(shipTypeCode),
      source: 'vesselfinder',
    });

    pos += 16 + nameLen;
  }

  return ships;
}
