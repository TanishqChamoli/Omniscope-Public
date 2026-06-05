import { z } from 'zod';

/**
 * A single point in a natural event's geometry track.
 * EONET storms report a chronological series of these (the storm path);
 * point-events (wildfires, volcanoes) report just one.
 */
export interface EonetTrackPoint {
  /** Observation timestamp for this track point (UTC). */
  date: Date;
  /** Longitude in decimal degrees. */
  lon: number;
  /** Latitude in decimal degrees. */
  lat: number;
  /** Optional magnitude (e.g. wind speed in kts, fire size in acres). */
  magnitudeValue: number | null;
  /** Unit string for {@link magnitudeValue} (e.g. "kts", "acres"). */
  magnitudeUnit: string | null;
}

/**
 * Normalized NASA EONET natural-event record.
 *
 * EONET groups observations of an ongoing event (a storm track, a wildfire, an
 * erupting volcano) under a single id with a `geometry` array. We flatten that
 * into a chronological {@link EonetTrackPoint} list plus a convenience
 * `current` (most-recent) position used to place the marker.
 */
export interface EonetEvent {
  /** Stable EONET id (e.g. "EONET_20279"). */
  id: string;
  /** Human-readable title (e.g. "Typhoon Jangmi"). */
  title: string;
  /** Primary category id (e.g. "severeStorms"). */
  categoryId: string;
  /** Primary category display title (e.g. "Severe Storms"). */
  categoryTitle: string;
  /** Whether the event is closed (has a `closed` date) — open events have null. */
  closed: boolean;
  /** Canonical EONET API link for this event. */
  link: string | null;
  /** Chronological track (oldest → newest). Always has at least one point. */
  track: EonetTrackPoint[];
  /** Most-recent track point — where the marker is drawn. */
  current: EonetTrackPoint;
}

// ─── Raw API schema ─────────────────────────────────────────────────────────

const categorySchema = z.object({
  id: z.string(),
  title: z.string(),
});

const geometrySchema = z.object({
  date: z.string(),
  type: z.string(),
  // Point: [lon, lat]; Polygon: [[[lon, lat], …]]. Validated loosely then
  // narrowed in {@link extractRepresentativePoint}.
  coordinates: z.unknown(),
  magnitudeValue: z.number().nullable().optional(),
  magnitudeUnit: z.string().nullable().optional(),
});

const eventSchema = z.object({
  id: z.string(),
  title: z.string(),
  link: z.string().nullable().optional(),
  closed: z.string().nullable().optional(),
  categories: z.array(categorySchema).min(1),
  geometry: z.array(geometrySchema),
});

export const eonetResponseSchema = z.object({
  events: z.array(eventSchema),
});

export type EonetResponse = z.infer<typeof eonetResponseSchema>;
type RawEvent = z.infer<typeof eventSchema>;
type RawGeometry = z.infer<typeof geometrySchema>;

// ─── Category metadata ──────────────────────────────────────────────────────

/** Visual metadata for an EONET category. */
export interface EonetCategoryMeta {
  id: string;
  label: string;
  /** Emoji rendered into the marker icon. */
  emoji: string;
  /** Hex color for the marker ring + track polyline. */
  color: string;
}

/**
 * Display metadata for the EONET categories we style explicitly. Any category
 * not listed here falls back to {@link DEFAULT_CATEGORY_META}.
 */
export const EONET_CATEGORIES: readonly EonetCategoryMeta[] = [
  { id: 'severeStorms', label: 'Severe Storms', emoji: '🌀', color: '#22d3ee' },
  { id: 'wildfires',    label: 'Wildfires',     emoji: '🔥', color: '#fb923c' },
  { id: 'volcanoes',    label: 'Volcanoes',     emoji: '🌋', color: '#ef4444' },
  { id: 'seaLakeIce',   label: 'Sea & Lake Ice', emoji: '🧊', color: '#7dd3fc' },
  { id: 'floods',       label: 'Floods',        emoji: '🌊', color: '#3b82f6' },
  { id: 'landslides',   label: 'Landslides',    emoji: '⛰️', color: '#a16207' },
  { id: 'drought',      label: 'Drought',       emoji: '🏜️', color: '#fbbf24' },
  { id: 'dustHaze',     label: 'Dust & Haze',   emoji: '🌫️', color: '#9ca3af' },
  { id: 'snow',         label: 'Snow',          emoji: '❄️', color: '#e0f2fe' },
  { id: 'tempExtremes', label: 'Temp Extremes', emoji: '🌡️', color: '#f87171' },
] as const;

/** Fallback metadata for unmodeled categories (e.g. "manmade", "waterColor"). */
export const DEFAULT_CATEGORY_META: EonetCategoryMeta = {
  id: 'unknown',
  label: 'Other',
  emoji: '⚠️',
  color: '#cbd5e1',
};

const CATEGORY_BY_ID: ReadonlyMap<string, EonetCategoryMeta> = new Map(
  EONET_CATEGORIES.map((c) => [c.id, c]),
);

/**
 * Resolve display metadata for a category id, falling back to a neutral style
 * (with the category id surfaced as the label) for unmodeled categories.
 */
export function categoryMeta(categoryId: string): EonetCategoryMeta {
  return CATEGORY_BY_ID.get(categoryId) ?? { ...DEFAULT_CATEGORY_META, label: categoryId };
}

// ─── Coordinate extraction ──────────────────────────────────────────────────

/**
 * Extract a single representative [lon, lat] from an EONET geometry node.
 *
 * `Point` geometries yield their coordinate directly; `Polygon` geometries
 * (occasionally used for wildfires/ice) yield the centroid of their outer ring.
 * Returns `null` for malformed/empty coordinates so the caller can skip them.
 */
export function extractRepresentativePoint(geometry: RawGeometry): [number, number] | null {
  const coords = geometry.coordinates;
  if (geometry.type === 'Point') {
    if (
      Array.isArray(coords) &&
      coords.length >= 2 &&
      typeof coords[0] === 'number' &&
      typeof coords[1] === 'number' &&
      Number.isFinite(coords[0]) &&
      Number.isFinite(coords[1])
    ) {
      return [coords[0], coords[1]];
    }
    return null;
  }

  // Polygon: coordinates = [ring, …]; ring = [[lon, lat], …]
  if (Array.isArray(coords) && Array.isArray(coords[0])) {
    const ring = coords[0] as unknown[];
    let sumLon = 0;
    let sumLat = 0;
    let n = 0;
    for (const pt of ring) {
      if (
        Array.isArray(pt) &&
        typeof pt[0] === 'number' &&
        typeof pt[1] === 'number' &&
        Number.isFinite(pt[0]) &&
        Number.isFinite(pt[1])
      ) {
        sumLon += pt[0];
        sumLat += pt[1];
        n += 1;
      }
    }
    if (n > 0) return [sumLon / n, sumLat / n];
  }
  return null;
}

// ─── Normalizer ─────────────────────────────────────────────────────────────

function normalizeEvent(raw: RawEvent): EonetEvent | null {
  const category = raw.categories[0];
  if (!category) return null;

  const track: EonetTrackPoint[] = [];
  for (const g of raw.geometry) {
    const point = extractRepresentativePoint(g);
    if (!point) continue;
    const date = new Date(g.date);
    if (Number.isNaN(date.getTime())) continue;
    track.push({
      date,
      lon: point[0],
      lat: point[1],
      magnitudeValue: g.magnitudeValue ?? null,
      magnitudeUnit: g.magnitudeUnit ?? null,
    });
  }

  if (track.length === 0) return null;

  // EONET returns geometry oldest→newest; sort defensively to guarantee order.
  track.sort((a, b) => a.date.getTime() - b.date.getTime());
  const current = track[track.length - 1]!;

  return {
    id: raw.id,
    title: raw.title,
    categoryId: category.id,
    categoryTitle: category.title,
    closed: raw.closed != null,
    link: raw.link ?? null,
    track,
    current,
  };
}

/**
 * Parse and normalize a raw EONET `/events` response into typed events.
 *
 * Validates the envelope with Zod, then maps each event into the flattened
 * {@link EonetEvent} shape, dropping any event with no usable geometry.
 *
 * @param json - Unknown JSON body from the EONET API
 * @returns Array of validated, normalized events (open + closed as returned)
 * @throws {z.ZodError} If the response envelope is structurally invalid
 */
export function parseEonetResponse(json: unknown): EonetEvent[] {
  const parsed = eonetResponseSchema.parse(json);
  return parsed.events
    .map(normalizeEvent)
    .filter((e): e is EonetEvent => e !== null);
}

// ─── Pure filter ────────────────────────────────────────────────────────────

/**
 * Filter events by hidden-category set.
 *
 * Categories the user has toggled off are listed in `hiddenCategories`; an
 * empty set shows everything. Kept pure (no store/Cesium deps) so it is
 * unit-testable and reusable by both the layer and the controls panel.
 *
 * @param events - All normalized events
 * @param hiddenCategories - Category ids to exclude
 */
export function filterByCategories(
  events: EonetEvent[],
  hiddenCategories: readonly string[],
): EonetEvent[] {
  if (hiddenCategories.length === 0) return events;
  const hidden = new Set(hiddenCategories);
  return events.filter((e) => !hidden.has(e.categoryId));
}
