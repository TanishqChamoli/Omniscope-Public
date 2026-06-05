import { z } from 'zod';

/**
 * A single OFAC-sanctioned vessel, normalized from the `/api/sanctions/vessels`
 * proxy endpoint (US Treasury OFAC Specially Designated Nationals — SDN — list).
 *
 * The backend parses the SDN CSV, keeps vessel-type rows, and extracts the IMO /
 * MMSI out of the free-text REMARKS column. Either identifier may be null — many
 * SDN vessel entries carry only an IMO, a few only an MMSI, and some neither.
 */
export interface SanctionedVessel {
  /** Listed vessel name (SDN_NAME), or null. */
  name: string | null;
  /** 7-digit IMO number as a string, or null when the SDN entry had none. */
  imo: string | null;
  /** 9-digit MMSI as a string, or null when the SDN entry had none. */
  mmsi: string | null;
  /** OFAC sanction program code(s), e.g. "RUSSIA-EO13662", or null. */
  program: string | null;
}

/**
 * Normalized, query-ready sanctions dataset: the vessel list plus O(1) lookup
 * structures keyed by identifier. Built once per fetch by
 * {@link normalizeSanctionsResponse} and held in the sanctions store, so a live
 * ship can be flagged in constant time as positions stream in.
 */
export interface SanctionsIndex {
  /** Every sanctioned vessel row (identifiers may be null). */
  vessels: SanctionedVessel[];
  /** Sanctioned MMSIs (canonical 9-digit) for O(1) membership tests. */
  mmsiSet: Set<string>;
  /** Sanctioned IMOs (canonical 7-digit) for O(1) membership tests. */
  imoSet: Set<string>;
  /** MMSI → vessel, for surfacing sanction detail in the ship inspector. */
  byMmsi: Map<string, SanctionedVessel>;
  /** IMO → vessel, for surfacing sanction detail in the ship inspector. */
  byImo: Map<string, SanctionedVessel>;
  /** Epoch ms of the upstream OFAC fetch, or null if not yet fetched. */
  fetchedAt: number | null;
}

// ─── Raw response schema (matches proxy/sanctions.mjs) ─────────────────────────

const sanctionedVesselSchema = z.object({
  name: z.string().nullable().optional(),
  imo: z.string().nullable().optional(),
  mmsi: z.string().nullable().optional(),
  program: z.string().nullable().optional(),
});

/**
 * `GET /api/sanctions/vessels` envelope: `{ vessels, byImo, byMmsi, fetchedAt }`.
 *
 * Only `vessels` + `fetchedAt` are consumed — the client rebuilds its own lookup
 * index from the canonical vessel list, so the server's redundant `byImo` /
 * `byMmsi` indexes are tolerated-but-ignored (Zod strips unknown keys). This
 * keeps a single source of truth and re-validates every identifier defensively.
 */
export const sanctionsResponseSchema = z.object({
  vessels: z.array(sanctionedVesselSchema),
  fetchedAt: z.number().nullable(),
});

export type SanctionsResponse = z.infer<typeof sanctionsResponseSchema>;

// ─── Identifier normalizers ────────────────────────────────────────────────────

const MMSI_RE = /^\d{9}$/;
const IMO_RE = /^\d{7}$/;

/** Trim a string to a non-empty value, else null. */
function textOrNull(v: string | null | undefined): string | null {
  if (v == null) return null;
  const t = v.trim();
  return t === '' ? null : t;
}

/**
 * Coerce an MMSI to a canonical 9-digit string, or null when absent/malformed.
 * Accepts the string form used by both the SDN feed and live AIS ships.
 *
 * @param mmsi - Raw MMSI (string or number), or null/undefined
 * @returns The canonical 9-digit MMSI string, or null
 */
export function normalizeMmsi(mmsi: string | number | null | undefined): string | null {
  if (mmsi == null) return null;
  const s = String(mmsi).trim();
  return MMSI_RE.test(s) ? s : null;
}

/**
 * Coerce an IMO to a canonical 7-digit string, or null when absent/malformed.
 * Live ships carry IMO as a `number`, the SDN feed carries it as a string —
 * both normalize through here so matching always compares like-for-like.
 *
 * @param imo - Raw IMO (string or number), or null/undefined
 * @returns The canonical 7-digit IMO string, or null
 */
export function normalizeImo(imo: string | number | null | undefined): string | null {
  if (imo == null) return null;
  const s = String(imo).trim();
  return IMO_RE.test(s) ? s : null;
}

// ─── Normalizer ────────────────────────────────────────────────────────────────

/**
 * Parse and normalize a raw `/api/sanctions/vessels` response into a query-ready
 * {@link SanctionsIndex}.
 *
 * Builds the MMSI/IMO membership sets + detail maps from the canonical `vessels`
 * list (rather than trusting the server's redundant indexes). Identifiers are
 * re-validated defensively — only canonical 9-digit MMSIs and 7-digit IMOs are
 * indexed, so a malformed identifier can never produce a false match. Name and
 * program strings are trimmed to null when blank. The first vessel seen for a
 * given identifier wins the detail-map slot (stable, deterministic).
 *
 * @param raw - Unknown JSON body from `/api/sanctions/vessels`
 * @returns A normalized {@link SanctionsIndex}
 * @throws {z.ZodError} If the `{ vessels, fetchedAt }` envelope is structurally invalid
 */
export function normalizeSanctionsResponse(raw: unknown): SanctionsIndex {
  const parsed = sanctionsResponseSchema.parse(raw);
  return buildSanctionsIndex(
    parsed.vessels.map((v) => ({
      name: textOrNull(v.name),
      imo: normalizeImo(v.imo),
      mmsi: normalizeMmsi(v.mmsi),
      program: textOrNull(v.program),
    })),
    parsed.fetchedAt,
  );
}

/**
 * Assemble a {@link SanctionsIndex} from an already-normalized vessel list.
 * Shared by {@link normalizeSanctionsResponse} and the IndexedDB cache loader,
 * so a cached payload rebuilds the same lookup structures without re-parsing.
 *
 * @param vessels - Normalized sanctioned vessels (identifiers already canonical or null)
 * @param fetchedAt - Upstream OFAC fetch time (epoch ms), or null
 * @returns A {@link SanctionsIndex} with membership sets + detail maps populated
 */
export function buildSanctionsIndex(
  vessels: SanctionedVessel[],
  fetchedAt: number | null,
): SanctionsIndex {
  const mmsiSet = new Set<string>();
  const imoSet = new Set<string>();
  const byMmsi = new Map<string, SanctionedVessel>();
  const byImo = new Map<string, SanctionedVessel>();

  for (const vessel of vessels) {
    if (vessel.mmsi) {
      mmsiSet.add(vessel.mmsi);
      if (!byMmsi.has(vessel.mmsi)) byMmsi.set(vessel.mmsi, vessel);
    }
    if (vessel.imo) {
      imoSet.add(vessel.imo);
      if (!byImo.has(vessel.imo)) byImo.set(vessel.imo, vessel);
    }
  }

  return { vessels, mmsiSet, imoSet, byMmsi, byImo, fetchedAt };
}

/** A shared empty index — the sanctions store's default before any fetch. */
export const EMPTY_SANCTIONS_INDEX: SanctionsIndex = {
  vessels: [],
  mmsiSet: new Set(),
  imoSet: new Set(),
  byMmsi: new Map(),
  byImo: new Map(),
  fetchedAt: null,
};

// ─── Matching ────────────────────────────────────────────────────────────────

/**
 * O(1) test: is a vessel with this MMSI and/or IMO on the OFAC sanctions list?
 *
 * Either identifier may be absent; a match on EITHER flags the vessel. Live
 * ships carry MMSI (string) + optional IMO (number); playback positions carry
 * only an MMSI. Both identifiers are normalized before lookup so a numeric IMO
 * matches the string-keyed set and a malformed value is simply ignored.
 *
 * @param index - The sanctions lookup index
 * @param mmsi - Vessel MMSI (string or number), or null/undefined
 * @param imo - Vessel IMO (string or number), or null/undefined
 * @returns true when the MMSI or IMO is on the sanctions list
 */
export function isSanctioned(
  index: SanctionsIndex,
  mmsi: string | number | null | undefined,
  imo: string | number | null | undefined,
): boolean {
  const m = normalizeMmsi(mmsi);
  if (m !== null && index.mmsiSet.has(m)) return true;
  const i = normalizeImo(imo);
  if (i !== null && index.imoSet.has(i)) return true;
  return false;
}

/**
 * Resolve the matched {@link SanctionedVessel} for a vessel's identifiers, or
 * null when not sanctioned. MMSI takes priority (more specific to the live
 * vessel), then IMO.
 *
 * @param index - The sanctions lookup index
 * @param mmsi - Vessel MMSI (string or number), or null/undefined
 * @param imo - Vessel IMO (string or number), or null/undefined
 * @returns The matched sanctioned vessel, or null
 */
export function lookupSanction(
  index: SanctionsIndex,
  mmsi: string | number | null | undefined,
  imo: string | number | null | undefined,
): SanctionedVessel | null {
  const m = normalizeMmsi(mmsi);
  if (m !== null) {
    const hit = index.byMmsi.get(m);
    if (hit) return hit;
  }
  const i = normalizeImo(imo);
  if (i !== null) {
    const hit = index.byImo.get(i);
    if (hit) return hit;
  }
  return null;
}
