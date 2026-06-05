import { z } from 'zod';

/**
 * A single normalized military installation, derived from OpenStreetMap via the
 * Overpass API and the `/api/military-bases` proxy endpoint. Static dataset for
 * render purposes (military sites don't move), so it carries no time dimension.
 */
export interface MilitaryBase {
  /** Globally-unique id, `<osmType>/<osmId>` (e.g. "way/12345"). */
  id: string;
  /** tags.name (or name:en), or null when the OSM feature is unnamed. */
  name: string | null;
  /** `military=*` value (base/airfield/naval_base/barracks/…) or "military" for `landuse=military`. */
  kind: string;
  /** Latitude in degrees, finite and within [-90, 90]. */
  lat: number;
  /** Longitude in degrees, finite and within [-180, 180]. */
  lon: number;
}

// ─── Raw response schema (matches proxy/militaryBases.mjs) ──────────────────────

const baseSchema = z.object({
  id: z.string(),
  name: z.string().nullable().optional(),
  kind: z.string(),
  lat: z.number(),
  lon: z.number(),
});

/** `GET /api/military-bases` envelope: `{ bases, fetchedAt }`. */
export const militaryBasesResponseSchema = z.object({
  bases: z.array(baseSchema),
  fetchedAt: z.number().nullable(),
});

export type MilitaryBasesResponse = z.infer<typeof militaryBasesResponseSchema>;

// ─── Reference data (OSM military kinds → human labels) ─────────────────────────

/** OSM `military=*` (and `landuse=military`) values → human labels. */
export const MILITARY_KIND_LABELS: Record<string, string> = {
  base: 'Base',
  airfield: 'Airfield',
  naval_base: 'Naval Base',
  barracks: 'Barracks',
  training_area: 'Training Area',
  bunker: 'Bunker',
  danger_area: 'Danger Area',
  range: 'Range',
  depot: 'Depot',
  checkpoint: 'Checkpoint',
  military: 'Military Area',
};

/**
 * Prominence rank for a military kind — higher = more significant. Used for
 * level-of-detail capping at global zoom so the major installations
 * (naval bases, airfields, bases) show before minor/area features.
 */
export function militaryKindRank(kind: string | null | undefined): number {
  switch ((kind ?? '').toLowerCase()) {
    case 'naval_base': return 4;
    case 'airfield': return 3;
    case 'base': return 2;
    case 'barracks': return 1;
    default: return 0;
  }
}

/** Human label for a military kind (falls back to a title-cased raw value). */
export function militaryKindLabel(kind: string | null | undefined): string {
  if (!kind) return 'Military';
  const key = kind.toLowerCase();
  if (MILITARY_KIND_LABELS[key]) return MILITARY_KIND_LABELS[key];
  return key
    .split('_')
    .map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : w))
    .join(' ');
}

// ─── Normalizer ────────────────────────────────────────────────────────────────

/** Trim a string to a non-empty value, else null. */
function textOrNull(v: string | null | undefined): string | null {
  if (v == null) return null;
  const t = v.trim();
  return t === '' ? null : t;
}

/**
 * Parse and normalize a raw `/api/military-bases` response into clean
 * {@link MilitaryBase}s.
 *
 * The proxy already drops coordinate-invalid / untagged elements, but this
 * re-validates defensively: any base whose lat/lon is non-finite or out of
 * range, or whose `kind` is blank, is dropped so a bad row can never reach the
 * renderer. Duplicate ids are collapsed (first wins).
 *
 * @param raw - Unknown JSON body from `/api/military-bases`
 * @returns Array of normalized, coordinate-valid bases
 * @throws {z.ZodError} If the `{ bases, fetchedAt }` envelope is structurally invalid
 */
export function normalizeMilitaryBasesResponse(raw: unknown): MilitaryBase[] {
  const parsed = militaryBasesResponseSchema.parse(raw);
  const out: MilitaryBase[] = [];
  const seen = new Set<string>();
  for (const b of parsed.bases) {
    if (!Number.isFinite(b.lat) || !Number.isFinite(b.lon)) continue;
    if (b.lat < -90 || b.lat > 90 || b.lon < -180 || b.lon > 180) continue;
    const kind = textOrNull(b.kind);
    if (!kind) continue;
    if (seen.has(b.id)) continue;
    seen.add(b.id);
    out.push({
      id: b.id,
      name: textOrNull(b.name),
      kind,
      lat: b.lat,
      lon: b.lon,
    });
  }
  return out;
}
