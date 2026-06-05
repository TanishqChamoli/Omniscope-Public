import { z } from 'zod';

/**
 * Normalized tropical-cyclone record consumed by the Cyclones layer.
 *
 * Mirrors the compact shape emitted by our proxy's `GET /api/cyclones` route
 * (which normalizes NOAA NHC's `CurrentStorms.json` server-side and enriches
 * each storm with its forecast cone + track from NHC KMZ GIS files), with one
 * frontend-only convenience field derived during {@link parseCyclonesResponse}:
 * `saffirSimpson` — a coarse Saffir–Simpson bucket (TD/TS → Cat 1‥5 / Other)
 * driving marker colour and size.
 */
export interface Storm {
  /** NHC storm id, e.g. "al092024" (basin + number + year) — stable render/pick key. */
  id: string;
  /** Storm name, e.g. "Helene", or null when unnamed. */
  name: string | null;
  /** Human basin name derived from the id prefix ("Atlantic", "Eastern Pacific", …). */
  basin: string | null;
  /** Raw NHC classification code (TD/TS/HU/STD/STS/PTC/PT/…), or null. */
  classification: string | null;
  /** Human category label from the backend (e.g. "Category 4 Hurricane"), or null. */
  category: string | null;
  /** Coarse Saffir–Simpson bucket derived from {@link classification} + intensity. */
  saffirSimpson: CycloneCategory;
  /** Current center latitude (decimal degrees, finite, −90…90). */
  lat: number;
  /** Current center longitude (decimal degrees, finite, −180…180). */
  lon: number;
  /** Current max sustained wind (knots), or null. */
  intensityKt: number | null;
  /** Current minimum central pressure (millibars), or null. */
  pressureMb: number | null;
  /** Storm motion. NHC reports speed in mph. */
  movement: StormMovement;
  /** Last advisory/update time as an ISO 8601 string (UTC), or null. */
  advisoryTime: string | null;
  /** URL of the latest public advisory text, or null. */
  advisoryUrl: string | null;
  /** Forecast track points (current + forecast positions), possibly empty. */
  forecastTrack: ForecastPoint[];
  /** Forecast cone-of-uncertainty as a GeoJSON Polygon, or null when unavailable. */
  cone: ConePolygon | null;
}

/** Storm motion vector. */
export interface StormMovement {
  /** Heading the storm is moving toward, in degrees (0/360 = N), or null. */
  dir: number | null;
  /** 8-point cardinal label for {@link dir} (e.g. "NW"), or null. */
  cardinal: string | null;
  /** Forward speed in mph, or null. */
  speedMph: number | null;
}

/** A single forecast position along a storm's predicted path. */
export interface ForecastPoint {
  /** Forecast latitude (decimal degrees). */
  lat: number;
  /** Forecast longitude (decimal degrees). */
  lon: number;
  /** Forecast valid time as an ISO 8601 string (UTC), or null. */
  ts: string | null;
  /** Saffir–Simpson / status label at this point, or null. */
  category: string | null;
  /** Maximum sustained wind at this point (knots), or null. */
  windKt: number | null;
  /** Hours from the advisory time (0 = current position), or null. */
  forecastHour: number | null;
}

/** A GeoJSON Polygon (cone-of-uncertainty). Coordinates are `[[ [lon,lat], … ] ]`. */
export interface ConePolygon {
  type: 'Polygon';
  coordinates: number[][][];
}

// ─── Saffir–Simpson category scale ──────────────────────────────────────────

/**
 * Coarse storm-intensity bucket used for marker colouring/sizing and the legend.
 *
 * `td` Tropical Depression, `ts` Tropical Storm, `cat1`‥`cat5` hurricane
 * categories on the Saffir–Simpson scale, and `other` for non-tropical or
 * dissipating systems (post-tropical, remnant low, disturbance, …).
 */
export type CycloneCategory = 'td' | 'ts' | 'cat1' | 'cat2' | 'cat3' | 'cat4' | 'cat5' | 'other';

/** Visual metadata for a {@link CycloneCategory}. */
export interface CycloneCategoryMeta {
  category: CycloneCategory;
  /** Short human label for legends/markers (e.g. "Cat 4", "TS"). */
  label: string;
  /** Hex colour for the marker ring, label, cone, and track. */
  color: string;
  /** Relative marker-scale multiplier (stronger storms render larger). */
  scale: number;
}

const CATEGORY_META: Record<CycloneCategory, CycloneCategoryMeta> = {
  td:    { category: 'td',    label: 'TD',    color: '#38bdf8', scale: 0.8 },  // sky-400
  ts:    { category: 'ts',    label: 'TS',    color: '#22c55e', scale: 0.9 },  // green-500
  cat1:  { category: 'cat1',  label: 'Cat 1', color: '#fde047', scale: 1.0 },  // yellow-300
  cat2:  { category: 'cat2',  label: 'Cat 2', color: '#fbbf24', scale: 1.1 },  // amber-400
  cat3:  { category: 'cat3',  label: 'Cat 3', color: '#fb923c', scale: 1.2 },  // orange-400
  cat4:  { category: 'cat4',  label: 'Cat 4', color: '#ef4444', scale: 1.35 }, // red-500
  cat5:  { category: 'cat5',  label: 'Cat 5', color: '#e879f9', scale: 1.5 },  // fuchsia-400
  other: { category: 'other', label: 'Other', color: '#94a3b8', scale: 0.75 }, // slate-400
};

/** Resolve display metadata (label + colour + scale) for a category. */
export function categoryMeta(category: CycloneCategory): CycloneCategoryMeta {
  return CATEGORY_META[category];
}

/** Every category's metadata, in escalating legend order (TD → Cat 5 → Other). */
export const CYCLONE_CATEGORY_META: readonly CycloneCategoryMeta[] = [
  CATEGORY_META.td,
  CATEGORY_META.ts,
  CATEGORY_META.cat1,
  CATEGORY_META.cat2,
  CATEGORY_META.cat3,
  CATEGORY_META.cat4,
  CATEGORY_META.cat5,
  CATEGORY_META.other,
] as const;

/**
 * Map a max sustained wind (knots) to a Saffir–Simpson bucket. Thresholds per
 * NHC: <34 TD, 34–63 TS, 64–82 Cat 1, 83–95 Cat 2, 96–112 Cat 3, 113–136 Cat 4,
 * ≥137 Cat 5. A null/non-finite wind yields `other` (unknown intensity).
 */
function categoryFromWind(windKt: number | null): CycloneCategory {
  if (windKt === null || !Number.isFinite(windKt)) return 'other';
  if (windKt < 34) return 'td';
  if (windKt < 64) return 'ts';
  if (windKt < 83) return 'cat1';
  if (windKt < 96) return 'cat2';
  if (windKt < 113) return 'cat3';
  if (windKt < 137) return 'cat4';
  return 'cat5';
}

/**
 * Derive the {@link CycloneCategory} bucket from the raw NHC classification code
 * and the current intensity.
 *
 * Non-tropical / dissipating systems (post-tropical, extratropical, low,
 * disturbance, wave, remnant low, potential TC) collapse to `other`. Depression
 * codes (incl. subtropical) cap at `td`; storm codes (incl. subtropical) at
 * `ts`; hurricane/typhoon codes resolve to a numbered category from the wind
 * (floored at `cat1`). Any other/empty code derives purely from the wind.
 *
 * @param classification - Raw NHC `classification` (e.g. "TD", "HU", "PTC")
 * @param intensityKt - Current max sustained wind (knots), or null
 */
export function categorizeStorm(
  classification: string | null,
  intensityKt: number | null,
): CycloneCategory {
  const c = (classification ?? '').trim().toUpperCase();

  if (c === 'PT' || c === 'EX' || c === 'LO' || c === 'DB' || c === 'WV' || c === 'RL' || c === 'PTC') {
    return 'other';
  }
  if (c === 'TD' || c === 'SD' || c === 'STD') return 'td';
  if (c === 'TS' || c === 'SS' || c === 'STS') return 'ts';
  if (c === 'HU' || c === 'MH' || c === 'TY' || c === 'STY') {
    const w = categoryFromWind(intensityKt);
    return w === 'td' || w === 'ts' || w === 'other' ? 'cat1' : w;
  }
  return categoryFromWind(intensityKt);
}

/**
 * Concise category label for a storm's marker (e.g. "Cat 4", "TS"). Falls back
 * to the raw classification code for `other`-bucket systems so a post-tropical
 * or potential cyclone still reads meaningfully, and to "—" when even that is
 * absent.
 */
export function shortCategoryLabel(storm: Storm): string {
  if (storm.saffirSimpson === 'other') {
    return storm.classification ?? categoryMeta('other').label;
  }
  return categoryMeta(storm.saffirSimpson).label;
}

// ─── Display formatters (pure) ──────────────────────────────────────────────

/** Format current intensity, e.g. `"115 kt"`, or `"—"` when unknown. */
export function formatIntensity(intensityKt: number | null): string {
  return intensityKt === null ? '—' : `${Math.round(intensityKt)} kt`;
}

/** Format minimum central pressure, e.g. `"940 mb"`, or `"—"` when unknown. */
export function formatPressure(pressureMb: number | null): string {
  return pressureMb === null ? '—' : `${Math.round(pressureMb)} mb`;
}

/**
 * Humanize a storm's motion, e.g. `"NW at 12 mph"`. A zero forward speed renders
 * as `"Stationary"`; a fully-unknown motion renders as `"—"`.
 */
export function formatMovement(movement: StormMovement): string {
  const { cardinal, speedMph } = movement;
  if (speedMph === null && cardinal === null) return '—';
  if (speedMph !== null && speedMph <= 0) return 'Stationary';
  const dir = cardinal ?? '—';
  const spd = speedMph === null ? '—' : `${Math.round(speedMph)} mph`;
  return `${dir} at ${spd}`;
}

// ─── Raw API schema ─────────────────────────────────────────────────────────

const movementSchema = z
  .object({
    dir: z.number().nullable().optional(),
    cardinal: z.string().nullable().optional(),
    speedMph: z.number().nullable().optional(),
  })
  .nullable()
  .optional();

const forecastPointSchema = z.object({
  lat: z.number(),
  lon: z.number(),
  ts: z.string().nullable().optional(),
  category: z.string().nullable().optional(),
  windKt: z.number().nullable().optional(),
  forecastHour: z.number().nullable().optional(),
});

const conePolygonSchema = z.object({
  type: z.literal('Polygon'),
  coordinates: z.array(z.array(z.array(z.number()))).min(1),
});

const stormSchema = z.object({
  id: z.string(),
  name: z.string().nullable().optional(),
  basin: z.string().nullable().optional(),
  classification: z.string().nullable().optional(),
  category: z.string().nullable().optional(),
  lat: z.number(),
  lon: z.number(),
  intensityKt: z.number().nullable().optional(),
  pressureMb: z.number().nullable().optional(),
  movement: movementSchema,
  advisoryTime: z.string().nullable().optional(),
  advisoryUrl: z.string().nullable().optional(),
  // Validated/narrowed per-element in the normalizer (network-sourced).
  forecastTrack: z.array(z.unknown()).default([]),
  cone: z.unknown().optional(),
});

/** Schema for the `GET /api/cyclones` response envelope. */
export const cyclonesResponseSchema = z.object({
  storms: z.array(z.unknown()).default([]),
  fetchedAt: z.number().nullable().optional(),
});

export type CyclonesResponse = z.infer<typeof cyclonesResponseSchema>;

// ─── Normalizer ─────────────────────────────────────────────────────────────

function normalizeForecastPoint(input: unknown): ForecastPoint | null {
  const parsed = forecastPointSchema.safeParse(input);
  if (!parsed.success) return null;
  const { lat, lon } = parsed.data;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return {
    lat,
    lon,
    ts: parsed.data.ts ?? null,
    category: parsed.data.category ?? null,
    windKt: parsed.data.windKt ?? null,
    forecastHour: parsed.data.forecastHour ?? null,
  };
}

/**
 * Validate + narrow an unknown value into a {@link ConePolygon}, keeping only
 * rings with ≥3 finite, in-range positions. Returns null for a missing,
 * malformed, or degenerate cone (the layer then simply skips it).
 */
function normalizeCone(input: unknown): ConePolygon | null {
  const parsed = conePolygonSchema.safeParse(input);
  if (!parsed.success) return null;
  const rings = parsed.data.coordinates.filter(
    (ring) =>
      Array.isArray(ring) &&
      ring.length >= 3 &&
      ring.every(
        (pt) =>
          pt.length >= 2 &&
          Number.isFinite(pt[0]) &&
          Number.isFinite(pt[1]) &&
          (pt[1] as number) >= -90 &&
          (pt[1] as number) <= 90 &&
          (pt[0] as number) >= -180 &&
          (pt[0] as number) <= 180,
      ),
  );
  if (rings.length === 0) return null;
  return { type: 'Polygon', coordinates: rings };
}

function normalizeStorm(input: unknown): Storm | null {
  const parsed = stormSchema.safeParse(input);
  if (!parsed.success) return null;
  const raw = parsed.data;

  // Defensive coordinate guard (the proxy already drops/clamps, but the route is
  // network-sourced so re-validate before placing on the globe).
  if (!Number.isFinite(raw.lat) || !Number.isFinite(raw.lon)) return null;
  if (raw.lat < -90 || raw.lat > 90 || raw.lon < -180 || raw.lon > 180) return null;

  const intensityKt = raw.intensityKt ?? null;
  const classification = raw.classification ?? null;

  const forecastTrack = raw.forecastTrack
    .map(normalizeForecastPoint)
    .filter((p): p is ForecastPoint => p !== null);

  return {
    id: raw.id,
    name: raw.name ?? null,
    basin: raw.basin ?? null,
    classification,
    category: raw.category ?? null,
    saffirSimpson: categorizeStorm(classification, intensityKt),
    lat: raw.lat,
    lon: raw.lon,
    intensityKt,
    pressureMb: raw.pressureMb ?? null,
    movement: {
      dir: raw.movement?.dir ?? null,
      cardinal: raw.movement?.cardinal ?? null,
      speedMph: raw.movement?.speedMph ?? null,
    },
    advisoryTime: raw.advisoryTime ?? null,
    advisoryUrl: raw.advisoryUrl ?? null,
    forecastTrack,
    cone: normalizeCone(raw.cone),
  };
}

/**
 * Parse and normalize a raw `GET /api/cyclones` response into typed storms.
 *
 * Validates the envelope with Zod, then maps each entry into the {@link Storm}
 * shape — deriving `saffirSimpson`, narrowing the cone + forecast track, and
 * dropping any entry that fails validation or lacks a usable center coordinate.
 * An empty `storms` array (the normal off-season / no-active-storm state) yields
 * an empty result, not an error.
 *
 * @param json - Unknown JSON body from `/api/cyclones`
 * @returns Array of validated, normalized storms (order preserved)
 * @throws {z.ZodError} If the response envelope is structurally invalid
 */
export function parseCyclonesResponse(json: unknown): Storm[] {
  const parsed = cyclonesResponseSchema.parse(json);
  return parsed.storms.map(normalizeStorm).filter((s): s is Storm => s !== null);
}
