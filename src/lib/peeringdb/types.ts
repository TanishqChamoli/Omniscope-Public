import { z } from 'zod';

/**
 * A single normalized internet-infrastructure facility, derived from the
 * PeeringDB `/api/fac` dataset (data centers / colocation / interconnection
 * sites). PeeringDB is community-maintained and republished continuously, but a
 * facility never moves and carries no time dimension, so we treat it as a static
 * dataset (long-lived client cache, renders identically in live + playback).
 */
export interface Facility {
  /** Stable id — the PeeringDB facility id, stringified (e.g. `"1"`). */
  id: string;
  /** Facility name, or null when the source row lacked one. */
  name: string | null;
  /** City, or null. */
  city: string | null;
  /** ISO-3166 alpha-2 country code (e.g. `"US"`), or null. */
  country: string | null;
  /** Latitude in degrees, finite and within [-90, 90]. */
  lat: number;
  /** Longitude in degrees, finite and within [-180, 180]. */
  lon: number;
  /** Operating organization (PeeringDB `org_name`), or null. */
  org: string | null;
  /** Count of networks present at this facility (non-negative). */
  netCount: number;
  /** Count of internet exchanges present at this facility (non-negative). */
  ixCount: number;
  /** Count of carriers present at this facility (non-negative). */
  carrierCount: number;
  /** Continent label (PeeringDB `region_continent`), or null. */
  region: string | null;
}

/**
 * Connectivity score for a facility — networks + IXes + carriers present.
 *
 * Used as the prominence rank for level-of-detail capping at global zoom: the
 * most densely interconnected facilities (major carrier hotels like Equinix
 * Ashburn) survive the cap and draw first. Larger = more prominent.
 */
export function facilityConnectivity(f: Facility): number {
  return f.netCount + f.ixCount + f.carrierCount;
}

// ─── Raw `/api/fac` row schema ──────────────────────────────────────────────────

/**
 * The subset of PeeringDB `/api/fac` columns we consume. Coordinates are
 * `number | null` upstream (many facilities have no geolocation and MUST be
 * dropped); the count fields are non-negative integers. Unknown extra columns
 * are ignored. `id` tolerates a numeric or string form defensively.
 */
const facilityRowSchema = z.object({
  id: z.union([z.number(), z.string()]),
  name: z.string().nullable().optional(),
  city: z.string().nullable().optional(),
  country: z.string().nullable().optional(),
  latitude: z.number().nullable().optional(),
  longitude: z.number().nullable().optional(),
  org_name: z.string().nullable().optional(),
  net_count: z.number().nullable().optional(),
  ix_count: z.number().nullable().optional(),
  carrier_count: z.number().nullable().optional(),
  region_continent: z.string().nullable().optional(),
});

/** `GET /api/fac` envelope: `{ data: [...], meta: {...} }`. */
export const facilitiesResponseSchema = z.object({
  data: z.array(facilityRowSchema),
});

export type FacilitiesResponse = z.infer<typeof facilitiesResponseSchema>;

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Trim a string to a non-empty value, else null. */
function textOrNull(v: string | null | undefined): string | null {
  if (v == null) return null;
  const t = v.trim();
  return t === '' ? null : t;
}

/** Coerce a (possibly null/negative/non-finite) count cell to a non-negative integer. */
function countOrZero(v: number | null | undefined): number {
  if (v == null || !Number.isFinite(v) || v < 0) return 0;
  return Math.trunc(v);
}

// ─── Normalizer ────────────────────────────────────────────────────────────────

/**
 * Parse and normalize a raw PeeringDB `/api/fac` response into clean
 * {@link Facility}s.
 *
 * Rows are dropped when: latitude/longitude is null, missing, non-numeric, or
 * out of range — so a coordinate-less facility (PeeringDB has many) can never
 * reach the renderer (which would `Cartesian3` it into NaN-space) — or when the
 * id has already been seen (first wins, deduped by id). String fields are
 * trimmed to null when blank; count fields are coerced to non-negative integers.
 *
 * @param raw - Unknown JSON body from `/api/fac`
 * @returns Array of normalized, coordinate-valid, deduplicated facilities
 * @throws {z.ZodError} If the `{ data: [...] }` envelope is structurally invalid
 */
export function normalizeFacilities(raw: unknown): Facility[] {
  const parsed = facilitiesResponseSchema.parse(raw);
  const out: Facility[] = [];
  const seen = new Set<string>();

  for (const r of parsed.data) {
    if (r.latitude == null || r.longitude == null) continue;
    const lat = r.latitude;
    const lon = r.longitude;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;

    const id = String(r.id).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    out.push({
      id,
      name: textOrNull(r.name),
      city: textOrNull(r.city),
      country: textOrNull(r.country),
      lat,
      lon,
      org: textOrNull(r.org_name),
      netCount: countOrZero(r.net_count),
      ixCount: countOrZero(r.ix_count),
      carrierCount: countOrZero(r.carrier_count),
      region: textOrNull(r.region_continent),
    });
  }

  return out;
}
