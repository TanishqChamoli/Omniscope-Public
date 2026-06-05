import { z } from 'zod';
import { buildHeaderIndex, parseCsvLine } from '@/lib/shared/csv';

/**
 * A single normalized airfield, derived from the OurAirports dataset (a single
 * ~80k-row CSV, browser-direct + public domain). Covers every place aircraft
 * take off / land — from major international hubs down to grass airstrips,
 * heliports and seaplane bases. Static dataset (republished continuously but a
 * given field rarely moves), so an airfield carries no time dimension.
 */
export interface Airport {
  /** Stable id — the OurAirports numeric `id` (globally unique). */
  id: string;
  /** Primary identifier (`ident` column — ICAO for big fields, else a local code), or null. */
  ident: string | null;
  /** Normalized facility type. Rows whose type is `closed`/unknown are dropped. */
  type: AirportType;
  /** Field name, or null when the source row lacked one. */
  name: string | null;
  /** Latitude in degrees, finite and within [-90, 90]. */
  lat: number;
  /** Longitude in degrees, finite and within [-180, 180]. */
  lon: number;
  /** Field elevation in feet (may be negative — below-sea-level fields exist), or null. */
  elevationFt: number | null;
  /** ISO 3166-1 alpha-2 country code (`iso_country`), or null. */
  country: string | null;
  /** Serving municipality / town, or null. */
  municipality: string | null;
  /** ICAO code (`icao_code`, falling back to `ident`), or null. */
  icao: string | null;
  /** IATA code (`iata_code`, 3-letter), or null. */
  iata: string | null;
}

// ─── Type taxonomy ──────────────────────────────────────────────────────────────

/**
 * Canonical OurAirports facility types we keep. The dataset's `closed` type and
 * any unrecognized value are dropped during normalization (a closed field is
 * not a usable airfield, and an unknown type cannot be ranked / coloured).
 */
export type AirportType =
  | 'large_airport'
  | 'medium_airport'
  | 'small_airport'
  | 'heliport'
  | 'seaplane_base'
  | 'balloonport';

/** Set of the operational types we retain (everything else, incl. `closed`, is dropped). */
const VALID_TYPES: ReadonlySet<string> = new Set<AirportType>([
  'large_airport',
  'medium_airport',
  'small_airport',
  'heliport',
  'seaplane_base',
  'balloonport',
]);

/** Human label per raw facility type (used in the inspector). */
export const AIRPORT_TYPE_LABELS: Record<AirportType, string> = {
  large_airport: 'Large Airport',
  medium_airport: 'Medium Airport',
  small_airport: 'Small Airport',
  heliport: 'Heliport',
  seaplane_base: 'Seaplane Base',
  balloonport: 'Balloonport',
};

/**
 * Classify a raw `type` cell to an {@link AirportType}, or null when it is
 * `closed`, blank, or unrecognized (the caller then drops the row).
 * Case-insensitive.
 */
export function classifyAirportType(raw: string | null | undefined): AirportType | null {
  const t = (raw ?? '').trim().toLowerCase();
  return VALID_TYPES.has(t) ? (t as AirportType) : null;
}

/** Human label for a raw facility type. */
export function airportTypeLabel(type: AirportType): string {
  return AIRPORT_TYPE_LABELS[type];
}

// ─── Category taxonomy (the chip sub-filter buckets) ─────────────────────────────

/**
 * Coarse filterable bucket for an airfield, used by the CategoryChips sub-filter,
 * the marker colour, the legend, and the LOD prominence rank. The exotic
 * `balloonport` type folds into `small` so the chip row stays a clean five.
 */
export type AirportCategory = 'large' | 'medium' | 'small' | 'heliport' | 'seaplane';

/** Display / legend / rank order — most prominent first. */
export const AIRPORT_CATEGORY_ORDER: readonly AirportCategory[] = [
  'large',
  'medium',
  'small',
  'heliport',
  'seaplane',
];

/** Human label per category (chips + legend). */
export const AIRPORT_CATEGORY_LABELS: Record<AirportCategory, string> = {
  large: 'Large',
  medium: 'Medium',
  small: 'Small',
  heliport: 'Heliport',
  seaplane: 'Seaplane',
};

/**
 * Hex marker / legend colour per category — a sky-blue ramp for the size tiers
 * (large → small) with distinct hues for heliports (violet) and seaplane bases
 * (teal), tuned for the dark globe basemap.
 */
export const AIRPORT_CATEGORY_COLORS: Record<AirportCategory, string> = {
  large: '#3b82f6', // blue-500
  medium: '#38bdf8', // sky-400
  small: '#7dd3fc', // sky-300
  heliport: '#c084fc', // purple-400
  seaplane: '#2dd4bf', // teal-400
};

/**
 * Prominence rank per category — higher draws first under the LOD cap, so the
 * biggest airports survive at global zoom. Mirrors `harborSizeRank`/capacity
 * ranking in the other static-marker layers.
 */
export const AIRPORT_CATEGORY_RANK: Record<AirportCategory, number> = {
  large: 5,
  medium: 4,
  small: 3,
  heliport: 2,
  seaplane: 1,
};

/**
 * Categories enabled by default in the sub-filter: only the major hubs (Large +
 * Medium, ~5k worldwide) start ON; the dense long tail of small airstrips,
 * heliports and seaplane bases (~75k) starts OFF so the ~80k-point dataset does
 * not swamp the globe until the user opts in. The store seeds + persists from this.
 */
export const AIRPORT_DEFAULT_ENABLED_CATEGORIES: readonly AirportCategory[] = ['large', 'medium'];

/** Map a raw {@link AirportType} to its coarse {@link AirportCategory} bucket. */
export function airportCategory(type: AirportType): AirportCategory {
  switch (type) {
    case 'large_airport':
      return 'large';
    case 'medium_airport':
      return 'medium';
    case 'small_airport':
      return 'small';
    case 'heliport':
      return 'heliport';
    case 'seaplane_base':
      return 'seaplane';
    case 'balloonport':
      return 'small';
  }
}

/** Human label for a category. */
export function airportCategoryLabel(category: AirportCategory): string {
  return AIRPORT_CATEGORY_LABELS[category];
}

/** Marker / legend colour for a category. */
export function airportCategoryColor(category: AirportCategory): string {
  return AIRPORT_CATEGORY_COLORS[category];
}

/** LOD prominence rank for an airfield (derived from its category). */
export function airportRank(airport: Airport): number {
  return AIRPORT_CATEGORY_RANK[airportCategory(airport.type)];
}

/**
 * Filter a normalized dataset to the airfields whose category is enabled.
 *
 * Applied in the layer BEFORE the LOD/viewport cap (mirroring the airspace
 * category sub-filter), so the cap surfaces the relevant categories first rather
 * than wasting its budget on filtered-out types. An empty set yields an empty
 * array (nothing enabled ⇒ nothing drawn).
 *
 * @param airports - The full normalized dataset
 * @param enabled - The set of currently-enabled categories
 * @returns A new array containing only airfields in an enabled category
 */
export function filterByCategories(
  airports: readonly Airport[],
  enabled: ReadonlySet<AirportCategory>,
): Airport[] {
  return airports.filter((a) => enabled.has(airportCategory(a.type)));
}

// ─── Raw CSV row schema ───────────────────────────────────────────────────────────

/**
 * The subset of OurAirports columns we consume, as raw (string) cells. `id`,
 * `latitude_deg` and `longitude_deg` are required (non-empty); they are
 * converted + range-checked in {@link parseAirportsCsv}. All other fields are
 * optional and default to an empty string.
 */
const airportRowSchema = z.object({
  id: z.string().min(1),
  ident: z.string().default(''),
  type: z.string().default(''),
  name: z.string().default(''),
  latitude_deg: z.string().min(1),
  longitude_deg: z.string().min(1),
  elevation_ft: z.string().default(''),
  iso_country: z.string().default(''),
  municipality: z.string().default(''),
  icao_code: z.string().default(''),
  iata_code: z.string().default(''),
});

// ─── Helpers ─────────────────────────────────────────────────────────────────────

/** Trim a string to a non-empty value, else null. */
function textOrNull(v: string | null | undefined): string | null {
  if (v == null) return null;
  const t = v.trim();
  return t === '' ? null : t;
}

/** Parse an elevation cell to a finite foot value (negatives allowed), else null. */
function parseElevation(raw: string): number | null {
  const t = raw.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n) : null;
}

// ─── Normalizer ────────────────────────────────────────────────────────────────────

/**
 * Parse and normalize the OurAirports CSV into clean {@link Airport}s.
 *
 * Columns are resolved by header name (case-insensitive), so extra/reordered
 * columns are tolerated. Rows are dropped when: the header is missing a required
 * column; `id` is blank; the id has already been seen (first wins); the `type`
 * is `closed`/blank/unrecognized; or latitude/longitude is absent, non-numeric,
 * or out of range — so a bad row can never reach the renderer (which would
 * `Cartesian3` it into NaN-space). ICAO falls back to `ident` when `icao_code`
 * is blank. Quoted fields (names/municipalities containing commas) are handled.
 *
 * @param csvText - Raw CSV body from the OurAirports dataset
 * @returns Array of normalized, coordinate-valid airfields
 */
export function parseAirportsCsv(csvText: string): Airport[] {
  const text = csvText.replace(/^\uFEFF/, ''); // strip UTF-8 BOM if present
  const lines = text.split(/\r?\n/);
  if (lines.length < 2) return [];

  const idx = buildHeaderIndex(parseCsvLine(lines[0]!));

  // Without these we cannot build a usable, renderable record.
  for (const required of ['id', 'type', 'latitude_deg', 'longitude_deg']) {
    if (idx[required] === undefined) return [];
  }

  const cell = (fields: string[], name: string): string => {
    const i = idx[name];
    return i === undefined ? '' : fields[i] ?? '';
  };

  const out: Airport[] = [];
  const seen = new Set<string>();

  for (let li = 1; li < lines.length; li++) {
    const line = lines[li]!;
    if (line.trim() === '') continue;
    const fields = parseCsvLine(line);

    const rowObj = {
      id: cell(fields, 'id'),
      ident: cell(fields, 'ident'),
      type: cell(fields, 'type'),
      name: cell(fields, 'name'),
      latitude_deg: cell(fields, 'latitude_deg'),
      longitude_deg: cell(fields, 'longitude_deg'),
      elevation_ft: cell(fields, 'elevation_ft'),
      iso_country: cell(fields, 'iso_country'),
      municipality: cell(fields, 'municipality'),
      icao_code: cell(fields, 'icao_code'),
      iata_code: cell(fields, 'iata_code'),
    };

    const parsed = airportRowSchema.safeParse(rowObj);
    if (!parsed.success) continue;
    const r = parsed.data;

    const type = classifyAirportType(r.type);
    if (type === null) continue; // drops `closed`, blank, and unknown types

    const lat = Number(r.latitude_deg);
    const lon = Number(r.longitude_deg);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;

    const id = r.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const ident = textOrNull(r.ident);

    out.push({
      id,
      ident,
      type,
      name: textOrNull(r.name),
      lat,
      lon,
      elevationFt: parseElevation(r.elevation_ft),
      country: textOrNull(r.iso_country),
      municipality: textOrNull(r.municipality),
      icao: textOrNull(r.icao_code) ?? ident,
      iata: textOrNull(r.iata_code),
    });
  }

  return out;
}
