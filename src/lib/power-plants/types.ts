import { z } from 'zod';
import { parseCsvLine } from '@/lib/shared/csv';

/**
 * A single normalized power plant, derived from the WRI Global Power Plant
 * Database (a single ~34k-row CSV, browser-direct). Static dataset (the WRI DB
 * is republished occasionally), so a plant never moves and carries no time
 * dimension.
 */
export interface PowerPlant {
  /** Stable id — the WRI `gppd_idnr` (globally unique plant identifier). */
  id: string;
  /** Plant name, or null when the source row lacked one. */
  name: string | null;
  /** Country (long form preferred, e.g. "United States of America"), or null. */
  country: string | null;
  /** Latitude in degrees, finite and within [-90, 90]. */
  lat: number;
  /** Longitude in degrees, finite and within [-180, 180]. */
  lon: number;
  /** Normalized primary fuel category. Unknown/blank values fall back to `Other`. */
  fuel: PowerFuel;
  /** Installed capacity in megawatts, or null when the source row lacked one. */
  capacityMw: number | null;
  /** Commissioning year (4-digit), or null when absent / implausible. */
  commissioningYear: number | null;
  /** Plant owner, or null. */
  owner: string | null;
}

// ─── Fuel taxonomy ─────────────────────────────────────────────────────────────

/**
 * Canonical primary-fuel categories used by the WRI Global Power Plant
 * Database. Any unrecognized `primary_fuel` value normalizes to `Other`.
 */
export type PowerFuel =
  | 'Coal'
  | 'Gas'
  | 'Oil'
  | 'Hydro'
  | 'Nuclear'
  | 'Solar'
  | 'Wind'
  | 'Biomass'
  | 'Geothermal'
  | 'Waste'
  | 'Wave and Tidal'
  | 'Petcoke'
  | 'Cogeneration'
  | 'Storage'
  | 'Other';

/**
 * Display / legend order — broadly most-common-first, with `Other` last. Drives
 * the fuel-color legend in the Power Plants panel.
 */
export const FUEL_ORDER: readonly PowerFuel[] = [
  'Coal',
  'Gas',
  'Oil',
  'Hydro',
  'Nuclear',
  'Solar',
  'Wind',
  'Biomass',
  'Geothermal',
  'Waste',
  'Wave and Tidal',
  'Petcoke',
  'Cogeneration',
  'Storage',
  'Other',
];

/**
 * Hex marker color per fuel — a categorical palette tuned for the dark globe
 * basemap. The common fuels (coal/gas/oil/hydro/nuclear/solar/wind) are given
 * clearly distinct hues; a few rare fuels reuse nearby hues.
 */
export const FUEL_COLORS: Record<PowerFuel, string> = {
  Coal: '#64748b', // slate
  Gas: '#f97316', // orange
  Oil: '#92400e', // brown
  Hydro: '#3b82f6', // blue
  Nuclear: '#facc15', // yellow (hazard)
  Solar: '#fb7185', // rose
  Wind: '#22d3ee', // cyan
  Biomass: '#22c55e', // green
  Geothermal: '#ef4444', // red
  Waste: '#a3a3a3', // neutral grey
  'Wave and Tidal': '#14b8a6', // teal
  Petcoke: '#44403c', // dark stone
  Cogeneration: '#8b5cf6', // violet
  Storage: '#d946ef', // fuchsia
  Other: '#94a3b8', // light slate
};

/** Human label per fuel (used in the legend + inspector). */
export const FUEL_LABELS: Record<PowerFuel, string> = {
  Coal: 'Coal',
  Gas: 'Gas',
  Oil: 'Oil',
  Hydro: 'Hydro',
  Nuclear: 'Nuclear',
  Solar: 'Solar',
  Wind: 'Wind',
  Biomass: 'Biomass',
  Geothermal: 'Geothermal',
  Waste: 'Waste',
  'Wave and Tidal': 'Wave & Tidal',
  Petcoke: 'Petcoke',
  Cogeneration: 'Cogeneration',
  Storage: 'Storage',
  Other: 'Other',
};

/** The fuel value the Nuclear Facilities layer filters the dataset by. */
export const NUCLEAR_FUEL: PowerFuel = 'Nuclear';

const FUEL_BY_LOWER: Record<string, PowerFuel> = (() => {
  const map: Record<string, PowerFuel> = {};
  for (const f of FUEL_ORDER) map[f.toLowerCase()] = f;
  return map;
})();

/**
 * Normalize a raw `primary_fuel` string to a {@link PowerFuel}.
 * Case-insensitive; unknown / blank values become `Other`.
 */
export function normalizeFuel(raw: string | null | undefined): PowerFuel {
  const t = (raw ?? '').trim().toLowerCase();
  return FUEL_BY_LOWER[t] ?? 'Other';
}

/** Human label for a fuel category (total over the {@link PowerFuel} union). */
export function fuelLabel(fuel: PowerFuel): string {
  return FUEL_LABELS[fuel];
}

/** Marker/legend color for a fuel category. */
export function fuelColor(fuel: PowerFuel): string {
  return FUEL_COLORS[fuel];
}

// ─── Raw CSV row schema ─────────────────────────────────────────────────────────

/**
 * The subset of WRI columns we consume, as raw (string) cells. `latitude` and
 * `longitude` are required to be present (non-empty); they are converted +
 * range-checked in {@link parsePowerPlantsCsv}. All other fields are optional
 * and default to an empty string.
 */
const powerPlantRowSchema = z.object({
  gppd_idnr: z.string().min(1),
  name: z.string().default(''),
  country: z.string().default(''),
  country_long: z.string().default(''),
  capacity_mw: z.string().default(''),
  latitude: z.string().min(1),
  longitude: z.string().min(1),
  primary_fuel: z.string().default(''),
  commissioning_year: z.string().default(''),
  owner: z.string().default(''),
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Trim a string to a non-empty value, else null. */
function textOrNull(v: string | null | undefined): string | null {
  if (v == null) return null;
  const t = v.trim();
  return t === '' ? null : t;
}

/** Parse a capacity cell to a non-negative MW value, else null. */
function parseCapacity(raw: string): number | null {
  const t = raw.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Parse a (possibly float-formatted, e.g. "1980.0") year cell to a plausible
 *  4-digit year, else null. */
function parseYear(raw: string): number | null {
  const t = raw.trim();
  if (t === '') return null;
  const n = Math.trunc(Number(t));
  return Number.isFinite(n) && n > 1800 && n <= 2100 ? n : null;
}

// ─── Normalizer ────────────────────────────────────────────────────────────────

/**
 * Parse and normalize the WRI Global Power Plant Database CSV into clean
 * {@link PowerPlant}s.
 *
 * Columns are resolved by header name (case-insensitive), so extra/reordered
 * columns are tolerated. Rows are dropped when: the header is missing a
 * required column; `gppd_idnr` is blank; the id has already been seen
 * (first wins); or latitude/longitude is absent, non-numeric, or out of range —
 * so a bad row can never reach the renderer (which would `Cartesian3` it into
 * NaN-space). Capacity / commissioning year are coerced to null when blank or
 * implausible. Quoted fields (names/owners containing commas) are handled.
 *
 * @param csvText - Raw CSV body from the WRI database
 * @returns Array of normalized, coordinate-valid power plants
 */
export function parsePowerPlantsCsv(csvText: string): PowerPlant[] {
  const text = csvText.replace(/^\uFEFF/, ''); // strip UTF-8 BOM if present
  const lines = text.split(/\r?\n/);
  if (lines.length < 2) return [];

  const header = parseCsvLine(lines[0]!);
  const idx: Record<string, number> = {};
  header.forEach((h, i) => {
    idx[h.trim().toLowerCase()] = i;
  });

  // Without these we cannot build a usable, renderable record.
  for (const required of ['gppd_idnr', 'latitude', 'longitude']) {
    if (idx[required] === undefined) return [];
  }

  const cell = (fields: string[], name: string): string => {
    const i = idx[name];
    return i === undefined ? '' : fields[i] ?? '';
  };

  const out: PowerPlant[] = [];
  const seen = new Set<string>();

  for (let li = 1; li < lines.length; li++) {
    const line = lines[li]!;
    if (line.trim() === '') continue;
    const fields = parseCsvLine(line);

    const rowObj = {
      gppd_idnr: cell(fields, 'gppd_idnr'),
      name: cell(fields, 'name'),
      country: cell(fields, 'country'),
      country_long: cell(fields, 'country_long'),
      capacity_mw: cell(fields, 'capacity_mw'),
      latitude: cell(fields, 'latitude'),
      longitude: cell(fields, 'longitude'),
      primary_fuel: cell(fields, 'primary_fuel'),
      commissioning_year: cell(fields, 'commissioning_year'),
      owner: cell(fields, 'owner'),
    };

    const parsed = powerPlantRowSchema.safeParse(rowObj);
    if (!parsed.success) continue;
    const r = parsed.data;

    const lat = Number(r.latitude);
    const lon = Number(r.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;

    const id = r.gppd_idnr.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    out.push({
      id,
      name: textOrNull(r.name),
      country: textOrNull(r.country_long) ?? textOrNull(r.country),
      lat,
      lon,
      fuel: normalizeFuel(r.primary_fuel),
      capacityMw: parseCapacity(r.capacity_mw),
      commissioningYear: parseYear(r.commissioning_year),
      owner: textOrNull(r.owner),
    });
  }

  return out;
}

/** Filter a normalized dataset down to nuclear facilities only. */
export function filterNuclear(plants: PowerPlant[]): PowerPlant[] {
  return plants.filter((p) => p.fuel === NUCLEAR_FUEL);
}
