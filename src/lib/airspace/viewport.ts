/**
 * Pure, Cesium-free viewport helpers for the airspace layer.
 *
 * The global airspace dataset can hold thousands of dense polygons; building
 * Cesium geometry for ALL of them at once exhausts memory (the "Array buffer
 * allocation failed" render-crash this module exists to prevent). These helpers
 * let {@link ../../components/airspace/AirspaceLayer} render only the polygons
 * whose bounding box intersects the current view, capped to a bounded count +
 * vertex budget, recomputed on camera-settle (not per frame).
 *
 * Longitude convention matches {@link @/lib/viewport/bbox}: degrees in
 * `[-180, 180]`, and a view {@link Bbox} whose `minLon > maxLon` is understood
 * to cross the antimeridian (band = `[minLon, 180] ∪ [-180, maxLon]`).
 *
 * Nothing here imports Cesium, so the cull/cap logic is unit-testable in
 * isolation (see `viewport.test.ts`).
 */

import { isDegenerateBbox, type Bbox } from '@/lib/viewport/bbox';
import { classifyAirspace, type Airspace, type AirspaceCategory } from './types';

/**
 * Hard ceiling on the number of airspace polygons rendered at once. The view
 * is culled to in-bounds polygons first; this caps the worst case (a dense
 * region like central Europe) so the entity/geometry count — and therefore
 * memory — is bounded regardless of how many airspaces fall inside the view.
 */
export const AIRSPACE_RENDER_CAP = 300;

/**
 * Global budget on the total outer-ring vertex count across all simultaneously
 * rendered polygons. Defends against a handful of very dense rings blowing the
 * geometry buffer even while under {@link AIRSPACE_RENDER_CAP}. Polygons that
 * would overflow the budget are skipped (the scan keeps packing smaller ones).
 */
export const AIRSPACE_VERTEX_BUDGET = 120_000;

/**
 * Skip any single airspace whose outer ring exceeds this many vertices. Such
 * rings are pathological / continent-scale (e.g. an entire FIR or ACC) — they
 * are useless as a ground-draped polygon and a single one can dominate the
 * vertex budget. Dropped entirely from the render index.
 */
export const AIRSPACE_MAX_RING_VERTICES = 4_000;

/** Priority rank per category — higher renders first when the cap/budget bites. */
const CATEGORY_RANK: Record<AirspaceCategory, number> = {
  prohibited: 5,
  restricted: 4,
  danger: 3,
  military: 2,
  control: 1,
  other: 0,
};

/**
 * A precomputed render-index entry: an airspace plus its derived bbox, priority
 * rank, and outer-ring vertex count. Built once per dataset load so the
 * per-settle cull/cap is a cheap scan over these (no geometry math).
 */
export interface AirspaceRenderItem {
  airspace: Airspace;
  /** Axis-aligned geographic bbox of the outer ring (never crosses antimeridian). */
  bbox: Bbox;
  /** Coarse category bucket (drives both the category sub-filter and the rank). */
  category: AirspaceCategory;
  /** Category priority — higher draws first under the cap. */
  rank: number;
  /** Outer-ring vertex count, used by the vertex budget. */
  vertexCount: number;
}

/** Result of {@link selectVisibleAirspaces}: the bounded subset + zoom flag. */
export interface AirspaceSelection {
  /** The in-view, capped, budgeted subset to render (highest-priority first). */
  items: AirspaceRenderItem[];
  /**
   * True when the view spans (effectively) the whole globe or is not yet known,
   * so NOTHING is rendered and the UI should hint "zoom in to see airspace".
   * Distinguishes the deliberate zoomed-out cull from "zoomed in but no airspace
   * happens to be in this area" (both yield zero items).
   */
  zoomedOut: boolean;
}

/**
 * Compute the axis-aligned geographic bounding box of an airspace's outer ring.
 *
 * Uses a naive min/max over the ring's lon/lat, so the result never crosses the
 * antimeridian itself. An airspace that genuinely straddles ±180° therefore
 * yields an over-wide box — accepted as a SAFE over-approximation: it can only
 * cause a polygon to render while slightly out of view, never be culled while
 * in view (such airspaces are rare). Non-finite vertices are ignored.
 *
 * @param airspace - The airspace whose outer ring to bound.
 * @returns The bbox, or `null` when the outer ring has fewer than 3 valid vertices.
 */
export function airspaceBbox(airspace: Airspace): Bbox | null {
  const outer = airspace.geometry.coordinates[0];
  if (!outer || outer.length < 3) return null;

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  let valid = 0;

  for (const v of outer) {
    const lon = v[0];
    const lat = v[1];
    if (typeof lon !== 'number' || typeof lat !== 'number') continue;
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    valid++;
  }

  if (valid < 3) return null;
  return { minLat, maxLat, minLon, maxLon };
}

/**
 * The one or two simple `[lo, hi]` longitude intervals a bbox covers. A box
 * that crosses the antimeridian (`minLon > maxLon`) splits into two intervals
 * (`[minLon, 180]` and `[-180, maxLon]`); otherwise it is a single interval.
 */
function lonIntervals(bbox: Bbox): readonly [number, number][] {
  if (bbox.minLon <= bbox.maxLon) return [[bbox.minLon, bbox.maxLon]];
  return [
    [bbox.minLon, 180],
    [-180, bbox.maxLon],
  ];
}

/**
 * Test whether two geographic bounding boxes intersect, antimeridian-aware.
 *
 * Either box may cross the antimeridian (`minLon > maxLon`); each is decomposed
 * into up to two simple longitude intervals and the boxes intersect when their
 * latitude bands overlap AND any longitude-interval pair overlaps. Edges are
 * inclusive (touching boxes count as intersecting).
 *
 * @param a - First bbox (e.g. the camera view rectangle).
 * @param b - Second bbox (e.g. an airspace's bbox).
 * @returns `true` when the two boxes share any area (or edge).
 */
export function bboxIntersects(a: Bbox, b: Bbox): boolean {
  // Latitude bands must overlap.
  if (a.minLat > b.maxLat || b.minLat > a.maxLat) return false;
  // Longitude bands must overlap (handle antimeridian wrap on either box).
  for (const [a0, a1] of lonIntervals(a)) {
    for (const [b0, b1] of lonIntervals(b)) {
      if (a0 <= b1 && b0 <= a1) return true;
    }
  }
  return false;
}

/**
 * Build the render index for a dataset: precompute each airspace's bbox, rank,
 * and outer-ring vertex count once. Drops airspaces with degenerate geometry
 * (no valid outer ring) and absurdly complex rings (> {@link
 * AIRSPACE_MAX_RING_VERTICES} vertices). The result is sorted by rank desc, then
 * vertex count asc, so {@link selectVisibleAirspaces} keeps the highest-priority
 * (and, within a category, simplest) polygons when the cap/budget bites.
 *
 * @param airspaces - The full normalized dataset.
 * @returns Render-index entries, sorted for capped selection.
 */
export function buildAirspaceRenderIndex(airspaces: readonly Airspace[]): AirspaceRenderItem[] {
  const items: AirspaceRenderItem[] = [];
  for (const airspace of airspaces) {
    const bbox = airspaceBbox(airspace);
    if (!bbox) continue;
    const vertexCount = airspace.geometry.coordinates[0]?.length ?? 0;
    if (vertexCount > AIRSPACE_MAX_RING_VERTICES) continue;
    const category = classifyAirspace(airspace);
    items.push({
      airspace,
      bbox,
      category,
      rank: CATEGORY_RANK[category],
      vertexCount,
    });
  }
  items.sort((a, b) => b.rank - a.rank || a.vertexCount - b.vertexCount);
  return items;
}

/**
 * Select the bounded subset of a (pre-sorted) render index to draw for the
 * current view.
 *
 * - Whole-globe / unknown (null/degenerate bbox) view → render NOTHING and flag
 *   `zoomedOut`. Building the full global set is exactly the unbounded
 *   allocation that crashes the renderer, so we never attempt it; the caller
 *   shows a "zoom in to see airspace" hint instead.
 * - Otherwise → keep items whose category is enabled (when an `enabledCategories`
 *   set is supplied) AND whose bbox intersects the view, in index (rank) order,
 *   until the count cap is reached; skip any item that would overflow the vertex
 *   budget (so a single dense ring can't starve the rest) but keep packing
 *   smaller ones.
 *
 * The category filter is applied BEFORE the count cap, so disabled categories
 * never consume cap slots — the cap surfaces the highest-priority *enabled*
 * airspace for the view rather than being spent on filtered-out polygons.
 *
 * Pure: it never builds geometry, only chooses which airspaces should be built.
 *
 * @param index - Render index from {@link buildAirspaceRenderIndex} (rank-sorted).
 * @param viewBbox - Current visible rectangle, or `null` when unknown.
 * @param wholeGlobe - True when the view effectively spans the whole globe.
 * @param opts - Optional cap / vertex-budget overrides plus the enabled-category
 *   set. When `enabledCategories` is omitted/null, ALL categories pass (no
 *   filtering) — preserving the pre-sub-filter behaviour.
 * @returns The subset to render plus the `zoomedOut` flag.
 */
export function selectVisibleAirspaces(
  index: readonly AirspaceRenderItem[],
  viewBbox: Bbox | null,
  wholeGlobe: boolean,
  opts: {
    cap?: number;
    vertexBudget?: number;
    enabledCategories?: ReadonlySet<AirspaceCategory> | null;
  } = {},
): AirspaceSelection {
  const cap = opts.cap ?? AIRSPACE_RENDER_CAP;
  const vertexBudget = opts.vertexBudget ?? AIRSPACE_VERTEX_BUDGET;
  const enabled = opts.enabledCategories ?? null;

  if (wholeGlobe || isDegenerateBbox(viewBbox)) {
    return { items: [], zoomedOut: true };
  }

  const view = viewBbox as Bbox;
  const items: AirspaceRenderItem[] = [];
  let vertices = 0;
  for (const item of index) {
    if (items.length >= cap) break;
    // Category sub-filter — applied before the cap so disabled categories don't
    // consume cap slots.
    if (enabled && !enabled.has(item.category)) continue;
    if (!bboxIntersects(view, item.bbox)) continue;
    // Always admit the first polygon (so a lone dense ring still shows); after
    // that, skip any that would overflow the budget and keep packing smaller.
    if (items.length > 0 && vertices + item.vertexCount > vertexBudget) continue;
    items.push(item);
    vertices += item.vertexCount;
  }
  return { items, zoomedOut: false };
}
