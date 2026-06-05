import { z } from 'zod';

/**
 * A single normalized vertical limit (lower or upper) of an airspace volume.
 *
 * Mirrors the proxy's `normalizeAltLimit` output (see proxy/airspace.mjs): the
 * raw OpenAIP numeric `unit` / `referenceDatum` enum codes are already mapped to
 * human labels server-side, and a presentation `label` is pre-computed there
 * (`"FL195"`, `"GND"`, `"4500 ft MSL"`). The frontend trusts and re-validates
 * those values, falling back to deriving a label from the parts only if the
 * server omitted one.
 *
 * @property value - Numeric altitude value (e.g. `195`, `4500`, `0`).
 * @property unit - `'m' | 'ft' | 'FL'` (flight level), or null when unknown.
 * @property referenceDatum - `'GND' | 'MSL' | 'STD'`, or null when unknown.
 * @property label - Human label for the limit (e.g. `"FL195"`, `"GND"`).
 */
export interface AltLimit {
  value: number;
  unit: string | null;
  referenceDatum: string | null;
  label: string;
}

/**
 * A normalized restricted / special-use airspace volume rendered as a ground-
 * draped polygon on the globe. Shape mirrors the proxy `GET /api/airspace`
 * payload (one element of `airspaces[]`).
 *
 * @property id - Stable OpenAIP document id.
 * @property name - Airspace name (e.g. `"PARIS TMA"`), or null.
 * @property type - Human type label (e.g. `"Restricted"`, `"Prohibited"`, `"TMA"`).
 * @property typeCode - Raw OpenAIP numeric type code (0–36), or null.
 * @property class - ICAO class letter (`"A".."G"`, `"SUA"`), or null.
 * @property icaoClass - Raw OpenAIP numeric ICAO class code, or null.
 * @property lowerAlt - Lower vertical limit, or null when absent.
 * @property upperAlt - Upper vertical limit, or null when absent.
 * @property country - ISO 3166-1 alpha-2 country code, or null.
 * @property geometry - GeoJSON Polygon (`coordinates[0]` = outer ring, `[1+]` = holes).
 */
export interface Airspace {
  id: string;
  name: string | null;
  type: string;
  typeCode: number | null;
  class: string | null;
  icaoClass: number | null;
  lowerAlt: AltLimit | null;
  upperAlt: AltLimit | null;
  country: string | null;
  geometry: AirspacePolygon;
}

/** GeoJSON Polygon geometry — `coordinates` is `[ring][vertex][lon,lat(,alt)]`. */
export interface AirspacePolygon {
  type: 'Polygon';
  coordinates: number[][][];
}

/** Result of {@link parseAirspaceResponse}: normalized airspaces + fetch stamp. */
export interface AirspaceResult {
  airspaces: Airspace[];
  /** Epoch ms of the proxy's last successful upstream fetch, or null (key unset / pre-fetch). */
  fetchedAt: number | null;
}

// ─── Coarse classification → color ─────────────────────────────────────────────

/**
 * Coarse airspace bucket used for polygon coloring AND the category sub-filter.
 * Derived from the human `type` label (with the ICAO class as a tie-breaker) so
 * the map is meaningful regardless of the raw OpenAIP code. `prohibited` is the
 * most restrictive (no entry), `restricted` requires clearance, `danger` is an
 * advisory hazard, `military` is special-use military airspace (MOA / TRA / TSA
 * / MATZ / training areas), `control` is managed terminal/control airspace
 * (CTR / TMA / ICAO class A–E), and `other` is everything else.
 */
export type AirspaceCategory =
  | 'prohibited'
  | 'restricted'
  | 'danger'
  | 'military'
  | 'control'
  | 'other';

/** Hex color per airspace category — tuned for the dark globe basemap. */
export const AIRSPACE_COLORS: Record<AirspaceCategory, string> = {
  prohibited: '#ef4444', // red — entry forbidden
  restricted: '#f97316', // orange — entry restricted / clearance required
  danger: '#eab308', // yellow — hazard / danger / warning / alert area
  military: '#14b8a6', // teal — military operating / reserved / segregated area
  control: '#38bdf8', // sky — CTR / TMA / CTA / control areas
  other: '#a855f7', // purple — uncategorized special-use airspace
};

/** Human label per airspace category for the legend / inspector. */
export const AIRSPACE_CATEGORY_LABELS: Record<AirspaceCategory, string> = {
  prohibited: 'Prohibited',
  restricted: 'Restricted',
  danger: 'Danger / Warning',
  military: 'Military',
  control: 'Control Area',
  other: 'Special-Use',
};

/**
 * Optional inputs the {@link classifyAirspace} categoriser derives from. A bare
 * `type` string is also accepted (legacy / colour-only callers); richer callers
 * pass the whole {@link Airspace} so the ICAO class can refine the bucket.
 *
 * @property type - Human type label (e.g. `"Restricted"`, `"TMA"`, `"TRA"`).
 * @property typeCode - Raw OpenAIP numeric type code (reserved; `type` is derived from it).
 * @property icaoClass - Raw OpenAIP numeric ICAO class code (0=A … 4=E … 8=SUA).
 * @property class - ICAO class letter (`"A".."G"`, `"SUA"`).
 */
export interface AirspaceClassifyInput {
  type?: string | null;
  typeCode?: number | null;
  icaoClass?: number | null;
  class?: string | null;
}

/**
 * Categories enabled by default in the layer's sub-filter: the operationally
 * significant special-use airspace (prohibited / restricted / danger / military)
 * is ON, while the dense, ever-present managed-control airspace and the
 * uncategorised remainder start OFF so the render cap surfaces the airspace that
 * matters first. The airspace store seeds + persists from this set.
 */
export const AIRSPACE_DEFAULT_ENABLED_CATEGORIES: readonly AirspaceCategory[] = [
  'prohibited',
  'restricted',
  'danger',
  'military',
];

/** ICAO class letters that denote managed (controlled) airspace, A through E. */
const CONTROLLED_CLASS_LETTERS = new Set(['A', 'B', 'C', 'D', 'E']);

/** True when an ICAO class letter (A–E) or numeric code (0–4) is controlled airspace. */
function isControlledClass(
  icaoClass: number | null | undefined,
  classLetter: string | null | undefined,
): boolean {
  const letter = (classLetter ?? '').trim().toUpperCase();
  if (CONTROLLED_CLASS_LETTERS.has(letter)) return true;
  return typeof icaoClass === 'number' && Number.isInteger(icaoClass) && icaoClass >= 0 && icaoClass <= 4;
}

/**
 * Bucket a lowercased type label by keyword/token. Full words are matched as
 * substrings; short ICAO abbreviations are matched as whole tokens, so e.g.
 * `"Transition Area"` is NOT mis-read as a `TRA`, and `"MCTR"` reads as military
 * rather than a `CTR`. Returns null when the label alone is inconclusive (the
 * caller then falls back to the ICAO class).
 */
function classifyByType(t: string): AirspaceCategory | null {
  if (t === '') return null;
  const tokens = new Set(t.split(/[^a-z0-9]+/i).filter(Boolean));
  const hasToken = (...candidates: string[]) => candidates.some((c) => tokens.has(c));

  if (t.includes('prohibited')) return 'prohibited';
  if (t.includes('military') || hasToken('moa', 'tra', 'tsa', 'matz', 'mta', 'mtr', 'mctr')) {
    return 'military';
  }
  if (t.includes('restricted') || t.includes('overflight') || hasToken('tfr')) {
    return 'restricted';
  }
  if (t.includes('danger') || t.includes('warning') || t.includes('alert') || t.includes('hazard')) {
    return 'danger';
  }
  if (
    t.includes('control') ||
    t.includes('airway') ||
    hasToken('ctr', 'tma', 'cta', 'fir', 'uir', 'atz', 'tiz', 'tia', 'acc', 'tmz', 'rmz')
  ) {
    return 'control';
  }
  return null;
}

/**
 * Classify an airspace into a coarse {@link AirspaceCategory} for colouring and
 * the category sub-filter.
 *
 * Resolution order (first match wins): prohibited → military
 * (MOA / TRA / TSA / MATZ / MTA / MTR / MCTR / "military") → restricted
 * (incl. TFR / overflight) → danger (warning / alert / hazard) → control
 * (CTR / TMA / CTA / FIR / … or ICAO class A–E) → other. The type label is
 * authoritative; the ICAO class only promotes an otherwise-unclassified
 * airspace to `control`, so a `Class C` `Prohibited` area still reads as
 * prohibited.
 *
 * Accepts a bare type string (legacy / colour-only callers) or the whole
 * {@link Airspace} (so the ICAO class can refine the bucket).
 *
 * @param input - A type label, or an object with `type` / `icaoClass` / `class`.
 * @returns The coarse category bucket.
 */
export function classifyAirspace(
  input: string | AirspaceClassifyInput | null | undefined,
): AirspaceCategory {
  const fields: AirspaceClassifyInput =
    typeof input === 'string' || input == null ? { type: input ?? null } : input;
  const t = (fields.type ?? '').trim().toLowerCase();
  const byType = classifyByType(t);
  if (byType) return byType;
  if (isControlledClass(fields.icaoClass, fields.class)) return 'control';
  return 'other';
}

// ─── Raw schema (lenient — per-row validated, malformed rows dropped) ───────────

const altLimitSchema = z
  .object({
    value: z.coerce.number().finite(),
    unit: z.string().nullish().transform((v) => v ?? null),
    referenceDatum: z.string().nullish().transform((v) => v ?? null),
    label: z.string().nullish().transform((v) => v ?? null),
  })
  .nullish();

const polygonGeometrySchema = z.object({
  type: z.literal('Polygon'),
  coordinates: z.array(z.array(z.array(z.number()))),
});

const airspaceItemSchema = z.object({
  id: z.coerce.string(),
  name: z.string().nullish().transform((v) => v ?? null),
  type: z.string().nullish().transform((v) => v ?? null),
  typeCode: z.number().int().nullish().transform((v) => v ?? null),
  class: z.string().nullish().transform((v) => v ?? null),
  icaoClass: z.number().int().nullish().transform((v) => v ?? null),
  lowerAlt: altLimitSchema,
  upperAlt: altLimitSchema,
  country: z.string().nullish().transform((v) => v ?? null),
  geometry: z.unknown(),
});

/** Envelope schema — lenient: only `airspaces` (array) is required; rows validated individually. */
export const airspaceResponseSchema = z.object({
  airspaces: z.array(z.unknown()),
  fetchedAt: z.number().nullish().transform((v) => v ?? null),
});

type RawAltLimit = z.infer<typeof altLimitSchema>;

// ─── Normalization helpers ──────────────────────────────────────────────────────

/**
 * Validate that an unknown value is a renderable GeoJSON Polygon: `type` is
 * `'Polygon'` and the outer ring (`coordinates[0]`) has at least 3 vertices.
 * Returns the typed polygon, or null (caller drops the airspace).
 */
export function normalizePolygon(geometry: unknown): AirspacePolygon | null {
  const parsed = polygonGeometrySchema.safeParse(geometry);
  if (!parsed.success) return null;
  const rings = parsed.data.coordinates;
  if (rings.length === 0) return null;
  const outer = rings[0];
  if (!outer || outer.length < 3) return null;
  // Every vertex must have at least [lon, lat].
  for (const v of outer) {
    if (v.length < 2 || !Number.isFinite(v[0]) || !Number.isFinite(v[1])) return null;
  }
  return { type: 'Polygon', coordinates: rings };
}

/** Finalize a raw alt-limit into an {@link AltLimit}, deriving a label if absent. */
function normalizeAltLimit(raw: RawAltLimit): AltLimit | null {
  if (!raw) return null;
  const { value, unit, referenceDatum } = raw;
  const label = raw.label && raw.label.trim() !== '' ? raw.label : deriveAltLabel(value, unit, referenceDatum);
  return { value, unit, referenceDatum, label };
}

/**
 * Derive a human altitude label from its parts — the frontend fallback for when
 * the proxy omitted `label`. Mirrors the proxy's labeling rules: flight levels
 * render as `FLnnn`, surface as `GND`, else `"<value> <unit> <datum>"`.
 */
export function deriveAltLabel(
  value: number,
  unit: string | null,
  referenceDatum: string | null,
): string {
  if (unit === 'FL') return `FL${value}`;
  if (value === 0 && referenceDatum === 'GND') return 'GND';
  return [`${value}${unit ? ` ${unit}` : ''}`, referenceDatum].filter(Boolean).join(' ');
}

/**
 * Normalize one raw airspace object into the typed {@link Airspace}. Returns null
 * (caller drops it) when it lacks an id or a renderable Polygon geometry.
 *
 * @param raw - One element of an `/api/airspace` `airspaces[]` array.
 * @returns The normalized airspace, or null.
 */
export function normalizeAirspace(raw: unknown): Airspace | null {
  const parsed = airspaceItemSchema.safeParse(raw);
  if (!parsed.success) return null;
  const d = parsed.data;
  if (d.id.trim() === '') return null;

  const geometry = normalizePolygon(d.geometry);
  if (!geometry) return null;

  return {
    id: d.id,
    name: d.name,
    type: d.type && d.type.trim() !== '' ? d.type : 'Other',
    typeCode: d.typeCode,
    class: d.class,
    icaoClass: d.icaoClass,
    lowerAlt: normalizeAltLimit(d.lowerAlt),
    upperAlt: normalizeAltLimit(d.upperAlt),
    country: d.country,
    geometry,
  };
}

/**
 * Parse + normalize a raw `GET /api/airspace` response into {@link AirspaceResult}.
 *
 * Fail-safe and graceful: a malformed envelope yields `{ airspaces: [], fetchedAt: null }`,
 * malformed individual airspaces are dropped, and the key-absent empty payload
 * (`{ airspaces: [], fetchedAt: null }`) passes through unchanged. Airspaces are
 * de-duplicated by id. Never throws.
 *
 * @param json - Unknown API response body.
 * @returns Normalized airspaces + fetch stamp.
 */
export function parseAirspaceResponse(json: unknown): AirspaceResult {
  const parsed = airspaceResponseSchema.safeParse(json);
  if (!parsed.success) return { airspaces: [], fetchedAt: null };

  const airspaces: Airspace[] = [];
  const seen = new Set<string>();
  for (const raw of parsed.data.airspaces) {
    const norm = normalizeAirspace(raw);
    if (!norm) continue;
    if (seen.has(norm.id)) continue;
    seen.add(norm.id);
    airspaces.push(norm);
  }
  return { airspaces, fetchedAt: parsed.data.fetchedAt };
}

// ─── Presentation helpers ───────────────────────────────────────────────────────

/**
 * Build a combined vertical-band label for an airspace, e.g. `"GND – FL195"`.
 * A null lower limit renders as `"SFC"` (surface) and a null upper as `"UNL"`
 * (unlimited), so an airspace always shows a sensible band.
 *
 * @param lower - Lower vertical limit, or null.
 * @param upper - Upper vertical limit, or null.
 * @returns The band string `"<lower> – <upper>"`.
 */
export function formatAltBand(lower: AltLimit | null, upper: AltLimit | null): string {
  const lo = lower?.label && lower.label.trim() !== '' ? lower.label : 'SFC';
  const hi = upper?.label && upper.label.trim() !== '' ? upper.label : 'UNL';
  return `${lo} – ${hi}`;
}
