/**
 * Canonical layer registry used for search filtering, section membership, and
 * total-count derivation in the LayerPanel.
 *
 * Every layer that appears as a toggle row in ANY section MUST have an entry
 * here, otherwise:
 *   - the top-level "N of M active" count will be wrong
 *   - the layer will be invisible to the search filter
 *   - sectionHasVisibleLayers() will never match it
 */

import type { LucideIcon } from 'lucide-react';
import {
  Activity,
  AlertTriangle,
  Anchor,
  Ban,
  Cable,
  CloudLightning,
  Eye,
  Factory,
  Flame,
  Globe,
  Globe2,
  Grid3x3,
  Image as ImageIcon,
  Map,
  Mountain,
  OctagonAlert,
  Orbit,
  Plane,
  PlaneTakeoff,
  RadioTower,
  Radiation,
  Rocket,
  Satellite,
  ScanLine,
  ScanSearch,
  Server,
  Shield,
  ShieldAlert,
  Ship,
  SlidersHorizontal,
  Sparkles,
  Spline,
  Sun,
  Tornado,
  TowerControl,
  Type,
  Waypoints,
  Wind,
  Zap,
} from 'lucide-react';

/**
 * Top-level LayerPanel domains.
 *
 * A clean ~10-domain taxonomy that groups every layer by subject matter rather
 * than by data-plumbing concern:
 *   basemap        🌍 Basemap & Globe   — terrain, lighting, imagery, place labels, render quality, atmosphere/bloom
 *   aviation       ✈️ Aviation          — flights (+ derived squawks/surveillance), airspace, TFRs
 *   maritime       🚢 Maritime          — ships (+ sanctioned), ports, submarine cables
 *   space          🛰️ Space             — satellites, launches, aurora
 *   geophysical    🌋 Geophysical       — earthquakes, volcanoes, tectonic plates
 *   weather        🌦️ Weather & Climate — cyclones, lightning, NWS alerts, wildfires, EONET
 *   infrastructure ⚡ Infrastructure     — power plants (+ nuclear), military bases, pipelines, data centers
 *   news           📰 News & Media       — live scraped news/conflict sources (GDELT news-events today)
 *   intel          🎯 Events & Intel     — GDACS disasters, maritime piracy (ASAM), GPS jamming
 *   analysis       📐 Analysis Tools     — measure, tripwire, geofence, area scan, traffic density, playback
 */
export type LayerSection =
  | 'basemap'
  | 'aviation'
  | 'maritime'
  | 'space'
  | 'geophysical'
  | 'weather'
  | 'infrastructure'
  | 'news'
  | 'intel'
  | 'analysis';

export interface LayerDef {
  id: string;
  section: LayerSection;
  /**
   * Optional parent layer id. When set, this layer is a *derived child* of
   * another layer and is rendered nested (indented, with a tree connector)
   * directly beneath its parent rather than as a top-level row — e.g.
   * `emergency-squawks` and `surveillance-aircraft` are children of `flights`.
   *
   * A child still belongs to its `section` for counting/search/legend purposes;
   * `parentId` only affects tree placement. Parents must appear in the same
   * section as their children so the recursive renderer can find them.
   */
  parentId?: string;
  /**
   * Representative lucide-react icon for this layer, used in LayerRow and
   * other UI surfaces. Optional so existing external consumers compile without
   * changes, but every built-in entry below supplies one.
   */
  icon?: LucideIcon;
  /** Set to true for planned-but-not-yet-implemented layers so they are
   *  excluded from the `totalLayers` count. */
  placeholder?: boolean;
}

/** Ordered list of all layer definitions. Order controls render + search ranking. */
export const LAYER_DEFS: LayerDef[] = [
  // 🌍 Basemap & Globe (9) — globe rendering, imagery & visual-enhancement settings
  { id: 'terrain',         section: 'basemap', icon: Globe },
  { id: 'lighting',        section: 'basemap', icon: Sun },
  { id: 'imagery',         section: 'basemap', icon: Map },
  { id: 'gibs-imagery',    section: 'basemap', icon: ImageIcon },
  { id: 'place-labels',    section: 'basemap', icon: Type },
  { id: 'photoreal',       section: 'basemap', icon: Eye },
  { id: 'bloom',           section: 'basemap', icon: Sparkles },
  { id: 'atmosphere-tint', section: 'basemap', icon: Wind },
  { id: 'imagery-grading', section: 'basemap', icon: SlidersHorizontal },
  // ✈️ Aviation (7) — `flights` parents two derived flight-intelligence children
  // (emergency squawks + surveillance/military), which render nested beneath it.
  { id: 'flights',               section: 'aviation', icon: Plane },
  //   ↳ derived from the live ADS-B feed — no extra data source
  { id: 'emergency-squawks',     section: 'aviation', icon: AlertTriangle, parentId: 'flights' },
  { id: 'surveillance-aircraft', section: 'aviation', icon: ScanSearch,    parentId: 'flights' },
  { id: 'airports',              section: 'aviation', icon: TowerControl },
  { id: 'no-fly-zones',          section: 'aviation', icon: Ban },
  { id: 'restricted-airspace',   section: 'aviation', icon: OctagonAlert },
  { id: 'tfr',                   section: 'aviation', icon: PlaneTakeoff },
  // 🚢 Maritime (4) — `ships` parents the OFAC sanctioned-vessels flag overlay,
  // which renders nested beneath it in the tree.
  { id: 'ships',              section: 'maritime', icon: Ship },
  //   ↳ flags live ships on the OFAC SDN sanctions list — a highlight overlay,
  //     not a separate marker source
  { id: 'sanctioned-vessels', section: 'maritime', icon: ShieldAlert, parentId: 'ships' },
  { id: 'seaports',           section: 'maritime', icon: Anchor },
  { id: 'submarine-cables',   section: 'maritime', icon: Cable },
  // 🛰️ Space (3)
  { id: 'satellites',  section: 'space', icon: Satellite },
  { id: 'launches',    section: 'space', icon: Rocket },
  { id: 'aurora-oval', section: 'space', icon: Orbit },
  // 🌋 Geophysical (3)
  { id: 'earthquakes',     section: 'geophysical', icon: Activity },
  { id: 'volcanoes',       section: 'geophysical', icon: Mountain },
  { id: 'tectonic-plates', section: 'geophysical', icon: Spline },
  // 🌦️ Weather & Climate (5)
  { id: 'cyclones',   section: 'weather', icon: Tornado },
  { id: 'lightning',  section: 'weather', icon: Zap },
  { id: 'nws-alerts', section: 'weather', icon: CloudLightning },
  { id: 'wildfires',  section: 'weather', icon: Flame },
  { id: 'eonet',      section: 'weather', icon: Globe2 },
  // ⚡ Infrastructure (5) — `power-plants` parents the nuclear-only subset overlay,
  // which renders nested beneath it in the tree.
  { id: 'power-plants',            section: 'infrastructure', icon: Factory },
  //   ↳ the same WRI dataset filtered to nuclear plants — a distinct styled
  //     subset, not a separate data source
  { id: 'nuclear-plants',          section: 'infrastructure', icon: Radiation, parentId: 'power-plants' },
  { id: 'military-bases',          section: 'infrastructure', icon: Shield },
  { id: 'pipelines',               section: 'infrastructure', icon: Waypoints },
  { id: 'internet-infrastructure', section: 'infrastructure', icon: Server },
  // 📰 News & Media (1) — live scraped news/conflict sources. Today holds the
  // GDELT news-events layer; built to hold multiple sources (Liveuamap,
  // geolocated headlines) added in follow-up tasks.
  { id: 'events', section: 'news', icon: AlertTriangle },
  // 🎯 Events & Intel (1) — GDACS disasters + maritime piracy (ASAM) are
  // sub-sources of the `events` layer; standalone intel layers land here.
  { id: 'gps-jamming', section: 'intel', icon: RadioTower },
  // 📐 Analysis Tools (2) — measure / tripwire / geofence / playback are
  // HUD-driven draw tools (no panel toggle row); the panel-backed analysis
  // layers are the area scan + traffic-density heatmap.
  { id: 'area-scan',       section: 'analysis', icon: ScanLine },
  { id: 'traffic-heatmap', section: 'analysis', icon: Grid3x3 },
];

/**
 * Canonical, ordered list of every top-level section id, derived from
 * {@link LAYER_DEFS} (first-appearance order) so it can never drift from the
 * registry. This is the single source of truth for "all sections" — used to
 * seed the first-load collapsed-by-default state in the LayerPanel.
 */
export const LAYER_SECTIONS: LayerSection[] = [...new Set(LAYER_DEFS.map((l) => l.section))];

/**
 * Returns the number of non-placeholder layers in a given section.
 * Used by each section component to set its `totalLayers` prop.
 */
export function sectionTotal(section: LayerSection): number {
  return LAYER_DEFS.filter((l) => l.section === section && !l.placeholder).length;
}

/**
 * Returns a lookup Set of all layer IDs that match the filter string.
 * An empty filter returns all layer IDs.
 */
export function filterLayerIds(filter: string): Set<string> {
  if (!filter) return new Set(LAYER_DEFS.map((l) => l.id));
  const q = filter.toLowerCase();
  return new Set(
    LAYER_DEFS.filter((l) => l.id.replace(/-/g, ' ').includes(q)).map((l) => l.id),
  );
}

// ─── Tree helpers ─────────────────────────────────────────────────────────────
//
// The LayerPanel renders as a hierarchical tree: most layers are top-level
// ("root") rows, but some are *derived children* nested under a parent layer
// (e.g. emergency-squawks + surveillance-aircraft under flights). These helpers
// expose the parent→child structure encoded by `LayerDef.parentId` so a single
// recursive renderer can build the tree from data instead of hand-written
// per-section markup.

/** The full LayerDef for an id, or `undefined` if unknown. */
export function getLayerDef(id: string): LayerDef | undefined {
  return LAYER_DEFS.find((l) => l.id === id);
}

/**
 * Child layer ids nested under `parentId`, in registry (declaration) order.
 * Returns an empty array for leaf layers.
 */
export function childLayerIds(parentId: string): string[] {
  return LAYER_DEFS.filter((l) => l.parentId === parentId).map((l) => l.id);
}

/** True when `id` has one or more derived child layers. */
export function hasChildLayers(id: string): boolean {
  return LAYER_DEFS.some((l) => l.parentId === id);
}

/**
 * Top-level (non-nested) layer ids for a section, in registry order. Excludes
 * any layer that declares a `parentId` — those are rendered by their parent's
 * subtree, not as section roots.
 */
export function rootLayerIds(section: LayerSection): string[] {
  return LAYER_DEFS.filter((l) => l.section === section && !l.parentId).map((l) => l.id);
}
