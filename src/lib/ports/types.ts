import { z } from 'zod';

/**
 * A single normalized seaport, derived from the NGA World Port Index (WPI) via
 * the `/api/ports` proxy endpoint. Static dataset (WPI is ~annual), so a port
 * never moves and carries no time dimension.
 */
export interface Port {
  /** Stable id — the WPI port number when present, else a synthesized `wpi:<n>`. */
  id: string;
  /** Port name, or null when the source row lacked one. */
  name: string | null;
  /** Latitude in degrees, finite and within [-90, 90]. */
  lat: number;
  /** Longitude in degrees, finite and within [-180, 180]. */
  lon: number;
  /** WPI harbor-size code (V/S/M/L), or null. See {@link HARBOR_SIZE_LABELS}. */
  harborSize: string | null;
  /** WPI harbor-type code (CN/CB/CT/RB/…), or null. See {@link HARBOR_TYPE_LABELS}. */
  harborType: string | null;
  /** Country code/name, or null. */
  country: string | null;
}

// ─── Raw response schema (matches proxy/ports.mjs) ─────────────────────────────

const portSchema = z.object({
  id: z.string(),
  name: z.string().nullable().optional(),
  lat: z.number(),
  lon: z.number(),
  harborSize: z.string().nullable().optional(),
  harborType: z.string().nullable().optional(),
  country: z.string().nullable().optional(),
});

/** `GET /api/ports` envelope: `{ ports, fetchedAt }`. */
export const portsResponseSchema = z.object({
  ports: z.array(portSchema),
  fetchedAt: z.number().nullable(),
});

export type PortsResponse = z.infer<typeof portsResponseSchema>;

// ─── Reference data (WPI codes → human labels) ────────────────────────────────

/** WPI harbor-size codes → human labels. */
export const HARBOR_SIZE_LABELS: Record<string, string> = {
  V: 'Very Small',
  S: 'Small',
  M: 'Medium',
  L: 'Large',
};

/** WPI harbor-type codes → human labels (common subset; raw code shown otherwise). */
export const HARBOR_TYPE_LABELS: Record<string, string> = {
  CN: 'Coastal (Natural)',
  CB: 'Coastal (Breakwater)',
  CT: 'Coastal (Tide Gate)',
  RB: 'River Basin',
  RN: 'River (Natural)',
  RT: 'River (Tide Gate)',
  LC: 'Lake or Canal',
  OR: 'Open Roadstead',
  TH: 'Typhoon Harbor',
};

/**
 * Prominence rank for a harbor-size code — higher = more significant. Used for
 * level-of-detail capping at global zoom so the largest ports show first.
 * Unknown / null codes rank lowest.
 */
export function harborSizeRank(size: string | null | undefined): number {
  switch ((size ?? '').toUpperCase()) {
    case 'L': return 3;
    case 'M': return 2;
    case 'S': return 1;
    case 'V': return 0;
    default: return -1;
  }
}

/** Human label for a harbor-size code (falls back to the raw code, then "Unknown"). */
export function harborSizeLabel(size: string | null | undefined): string {
  if (!size) return 'Unknown';
  return HARBOR_SIZE_LABELS[size.toUpperCase()] ?? size;
}

/** Human label for a harbor-type code (falls back to the raw code, then "Unknown"). */
export function harborTypeLabel(type: string | null | undefined): string {
  if (!type) return 'Unknown';
  return HARBOR_TYPE_LABELS[type.toUpperCase()] ?? type;
}

// ─── Normalizer ────────────────────────────────────────────────────────────────

/** Trim a string to a non-empty value, else null. */
function textOrNull(v: string | null | undefined): string | null {
  if (v == null) return null;
  const t = v.trim();
  return t === '' ? null : t;
}

/**
 * Parse and normalize a raw `/api/ports` response into clean {@link Port}s.
 *
 * The proxy already drops coordinate-invalid rows, but this re-validates
 * defensively: any port whose lat/lon is non-finite or out of range is dropped
 * so a bad row can never reach the renderer (which would `Cartesian3` it into
 * NaN-space). String fields are trimmed to null when blank.
 *
 * @param raw - Unknown JSON body from `/api/ports`
 * @returns Array of normalized, coordinate-valid ports
 * @throws {z.ZodError} If the `{ ports, fetchedAt }` envelope is structurally invalid
 */
export function normalizePortsResponse(raw: unknown): Port[] {
  const parsed = portsResponseSchema.parse(raw);
  const out: Port[] = [];
  for (const p of parsed.ports) {
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
    if (p.lat < -90 || p.lat > 90 || p.lon < -180 || p.lon > 180) continue;
    out.push({
      id: p.id,
      name: textOrNull(p.name),
      lat: p.lat,
      lon: p.lon,
      harborSize: textOrNull(p.harborSize),
      harborType: textOrNull(p.harborType),
      country: textOrNull(p.country),
    });
  }
  return out;
}
