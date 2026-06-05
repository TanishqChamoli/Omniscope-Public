import { z } from 'zod';

/**
 * Normalized space-launch record consumed by the Launches layer.
 *
 * Mirrors the compact shape emitted by our proxy's `GET /api/launches` route
 * (which itself normalizes The Space Devs' Launch Library 2 feed server-side),
 * with two frontend-only convenience fields derived during {@link parseLaunchesResponse}:
 * `netMs` (epoch ms parsed from `netIso`, for countdown math) and
 * `statusCategory` (a coarse bucket driving marker colour).
 */
export interface Launch {
  /** LL2 launch UUID — stable render/pick key. */
  id: string;
  /** Full launch name, e.g. "Falcon 9 Block 5 | Starlink Group 10-43". */
  name: string | null;
  /** Launch time (`net`) as an ISO 8601 string, or null when the date is TBD. */
  netIso: string | null;
  /** Launch time as epoch milliseconds, or null when `netIso` is null/unparseable. */
  netMs: number | null;
  /** Raw launch status from LL2 (name + abbreviation). */
  status: {
    name: string | null;
    abbrev: string | null;
  };
  /** Coarse status bucket derived from {@link status} — drives marker colour. */
  statusCategory: LaunchStatusCategory;
  /** Launch pad latitude (decimal degrees, finite, −90…90). */
  padLat: number;
  /** Launch pad longitude (decimal degrees, finite, −180…180). */
  padLon: number;
  /** Launch pad name, e.g. "Space Launch Complex 40". */
  padName: string | null;
  /** Launch service provider name, e.g. "SpaceX". */
  provider: string | null;
  /** Mission name, or null when no mission is attached. */
  missionName: string | null;
  /** Mission type, e.g. "Communications". */
  missionType: string | null;
  /** Target orbit name, e.g. "Low Earth Orbit". */
  orbit: string | null;
  /** Launch/mission image URL, or null. */
  image: string | null;
}

// ─── Status metadata ────────────────────────────────────────────────────────

/**
 * Coarse status buckets used for marker colouring and legend grouping.
 *
 * LL2 reports many fine-grained statuses ("Go for Launch", "To Be Determined",
 * "Launch Successful", "Launch Failure", "In Flight", "On Hold", …). We collapse
 * them into these buckets so the globe markers read at a glance.
 */
export type LaunchStatusCategory = 'go' | 'tbd' | 'success' | 'failure' | 'inflight' | 'other';

/** Visual metadata for a {@link LaunchStatusCategory}. */
export interface LaunchStatusMeta {
  category: LaunchStatusCategory;
  /** Short human label for legends/tooltips. */
  label: string;
  /** Hex colour for the marker ring/fill. */
  color: string;
}

const STATUS_META: Record<LaunchStatusCategory, LaunchStatusMeta> = {
  go:       { category: 'go',       label: 'Go',          color: '#22c55e' }, // green-500
  tbd:      { category: 'tbd',      label: 'TBD / Hold',  color: '#f59e0b' }, // amber-500
  success:  { category: 'success',  label: 'Success',     color: '#9ca3af' }, // gray-400
  failure:  { category: 'failure',  label: 'Failure',     color: '#ef4444' }, // red-500
  inflight: { category: 'inflight', label: 'In Flight',   color: '#22d3ee' }, // cyan-400
  other:    { category: 'other',    label: 'Unknown',     color: '#cbd5e1' }, // slate-300
};

/**
 * Bucket a raw LL2 status (abbrev preferred, name as fallback) into a
 * {@link LaunchStatusCategory}.
 *
 * Recognised abbrevs: `Go`→go; `TBD`/`TBC`/`Hold`→tbd; `Success`→success;
 * `Failure`/`Partial Failure`→failure; `In Flight`→inflight. Anything else
 * (including null) falls back to `other`.
 *
 * @param abbrev - LL2 status abbreviation (e.g. "Go", "TBD")
 * @param name - LL2 full status name (used only when abbrev is absent)
 */
export function categorizeStatus(abbrev: string | null, name: string | null): LaunchStatusCategory {
  const a = (abbrev ?? '').trim().toLowerCase();
  const n = (name ?? '').trim().toLowerCase();

  if (a === 'go' || n.includes('go for launch') || n === 'go') return 'go';
  if (a === 'tbd' || a === 'tbc' || a === 'hold' || n.includes('to be') || n.includes('hold')) return 'tbd';
  if (a === 'success' || n.includes('success')) return 'success';
  if (a.includes('failure') || n.includes('failure')) return 'failure';
  if (a === 'in flight' || n.includes('in flight') || n.includes('in-flight')) return 'inflight';
  return 'other';
}

/** Resolve display metadata (label + colour) for a status category. */
export function statusMeta(category: LaunchStatusCategory): LaunchStatusMeta {
  return STATUS_META[category];
}

/** Every status-category metadata entry, in legend order. */
export const LAUNCH_STATUS_META: readonly LaunchStatusMeta[] = [
  STATUS_META.go,
  STATUS_META.tbd,
  STATUS_META.inflight,
  STATUS_META.success,
  STATUS_META.failure,
  STATUS_META.other,
] as const;

// ─── Countdown ──────────────────────────────────────────────────────────────

/**
 * Whether a launch is still upcoming relative to `nowMs`.
 *
 * @param netMs - Launch epoch ms, or null (TBD → treated as not-yet-launched)
 * @param nowMs - Current epoch ms
 * @returns `true` for a TBD launch or one whose net is at/after now
 */
export function isUpcoming(netMs: number | null, nowMs: number): boolean {
  if (netMs === null) return true;
  return netMs - nowMs >= 0;
}

/**
 * Humanize the time to (or since) a launch's net time.
 *
 * Upcoming launches render as a T-minus countdown (`"T-2d 4h"`, `"T-4h 12m"`,
 * `"T-12m 30s"`, `"T-45s"`); past launches render as elapsed time
 * (`"launched 3h ago"`, `"launched 2d ago"`). A null net (date not yet set)
 * renders as `"Date TBD"`.
 *
 * The two largest non-zero units are shown for upcoming launches so the value
 * stays compact yet precise near T-0; past launches show a single coarse unit.
 *
 * @param netMs - Launch epoch ms, or null when the date is TBD
 * @param nowMs - Current epoch ms (caller supplies so the fn stays pure/testable)
 * @example
 * formatCountdown(now + 2*86400000 + 4*3600000, now) // "T-2d 4h"
 * formatCountdown(now - 3*3600000, now)              // "launched 3h ago"
 * formatCountdown(null, now)                          // "Date TBD"
 */
export function formatCountdown(netMs: number | null, nowMs: number): string {
  if (netMs === null) return 'Date TBD';

  const diff = netMs - nowMs;
  const abs = Math.abs(diff);
  const days = Math.floor(abs / 86_400_000);
  const hours = Math.floor((abs % 86_400_000) / 3_600_000);
  const minutes = Math.floor((abs % 3_600_000) / 60_000);
  const seconds = Math.floor((abs % 60_000) / 1_000);

  if (diff >= 0) {
    if (days > 0) return `T-${days}d ${hours}h`;
    if (hours > 0) return `T-${hours}h ${minutes}m`;
    if (minutes > 0) return `T-${minutes}m ${seconds}s`;
    return `T-${seconds}s`;
  }

  if (days > 0) return `launched ${days}d ago`;
  if (hours > 0) return `launched ${hours}h ago`;
  if (minutes > 0) return `launched ${minutes}m ago`;
  return `launched ${seconds}s ago`;
}

// ─── Raw API schema ─────────────────────────────────────────────────────────

const launchStatusSchema = z
  .object({
    name: z.string().nullable().optional(),
    abbrev: z.string().nullable().optional(),
  })
  .nullable()
  .optional();

const launchSchema = z.object({
  id: z.string(),
  name: z.string().nullable().optional(),
  netIso: z.string().nullable().optional(),
  status: launchStatusSchema,
  padLat: z.number(),
  padLon: z.number(),
  padName: z.string().nullable().optional(),
  provider: z.string().nullable().optional(),
  missionName: z.string().nullable().optional(),
  missionType: z.string().nullable().optional(),
  orbit: z.string().nullable().optional(),
  image: z.string().nullable().optional(),
});

/** Schema for the `GET /api/launches` response envelope. */
export const launchesResponseSchema = z.object({
  launches: z.array(z.unknown()).default([]),
  fetchedAt: z.number().nullable().optional(),
});

export type LaunchesResponse = z.infer<typeof launchesResponseSchema>;
type RawLaunch = z.infer<typeof launchSchema>;

// ─── Normalizer ─────────────────────────────────────────────────────────────

function normalizeLaunch(input: unknown): Launch | null {
  const parsed = launchSchema.safeParse(input);
  if (!parsed.success) return null;
  const raw: RawLaunch = parsed.data;

  // Defensive coordinate guard (the proxy already drops/clamps, but the route is
  // network-sourced so re-validate before placing on the globe).
  if (!Number.isFinite(raw.padLat) || !Number.isFinite(raw.padLon)) return null;
  if (raw.padLat < -90 || raw.padLat > 90 || raw.padLon < -180 || raw.padLon > 180) return null;

  const netIso = raw.netIso ?? null;
  let netMs: number | null = null;
  if (netIso) {
    const t = Date.parse(netIso);
    netMs = Number.isNaN(t) ? null : t;
  }

  const statusName = raw.status?.name ?? null;
  const statusAbbrev = raw.status?.abbrev ?? null;

  return {
    id: raw.id,
    name: raw.name ?? null,
    netIso,
    netMs,
    status: { name: statusName, abbrev: statusAbbrev },
    statusCategory: categorizeStatus(statusAbbrev, statusName),
    padLat: raw.padLat,
    padLon: raw.padLon,
    padName: raw.padName ?? null,
    provider: raw.provider ?? null,
    missionName: raw.missionName ?? null,
    missionType: raw.missionType ?? null,
    orbit: raw.orbit ?? null,
    image: raw.image ?? null,
  };
}

/**
 * Parse and normalize a raw `GET /api/launches` response into typed launches.
 *
 * Validates the envelope with Zod, then maps each entry into the {@link Launch}
 * shape — computing `netMs` + `statusCategory` and dropping any entry that fails
 * validation or lacks a usable pad coordinate. Order is preserved (the proxy
 * already sorts upcoming-first).
 *
 * @param json - Unknown JSON body from `/api/launches`
 * @returns Array of validated, normalized launches
 * @throws {z.ZodError} If the response envelope is structurally invalid
 */
export function parseLaunchesResponse(json: unknown): Launch[] {
  const parsed = launchesResponseSchema.parse(json);
  return parsed.launches
    .map(normalizeLaunch)
    .filter((l): l is Launch => l !== null);
}
