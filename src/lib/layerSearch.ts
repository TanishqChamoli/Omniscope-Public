/**
 * Pure, DOM-free layer search used by the LayerPanel filter bar.
 *
 * Nothing here imports React, Zustand, Cesium, or the DOM — given a query and a
 * list of `{ id, section }` layer descriptors it returns the matching layer ids
 * and the sections that contain at least one match, so the matching logic is
 * fully unit-testable in a plain Node environment. The LayerPanel owns the
 * input box, the collapse state, and the rendering; it feeds the raw query plus
 * `LAYER_DEFS` in here on every keystroke and renders from the result.
 *
 * Why the label/keyword/section tables live HERE and not in `layer-defs.ts`:
 * a {@link LayerDef} is intentionally minimal (id + section + icon) and the
 * human-readable labels are owned by each section/control component's JSX. This
 * module is the single search-facing mirror of those labels — keep it in sync
 * when a layer is renamed or added (the {@link searchLayers} fallback keeps an
 * un-mapped id searchable by its dash-to-space id, so a missing entry degrades
 * gracefully rather than making the layer unfindable).
 */

/** Minimal structural shape `searchLayers` needs from each layer definition. */
export interface LayerSearchInput {
  /** Stable layer id (matches `LayerDef.id`). */
  id: string;
  /** Owning section id (matches `LayerDef.section`). */
  section: string;
}

/** Result of a single {@link searchLayers} pass. */
export interface LayerSearchResult {
  /** The normalized query (trimmed + lower-cased). Empty string when inactive. */
  query: string;
  /** `true` when the query is non-blank (i.e. filtering is in effect). */
  active: boolean;
  /**
   * Layer ids that match the query. When the query is blank this is EVERY input
   * id (the panel renders normally), so callers can always treat this as the
   * "ids to show" set regardless of whether a search is active.
   */
  ids: Set<string>;
  /**
   * Sections that contain ≥1 matching layer, derived from {@link ids}. When the
   * query is blank this is every section present in the input.
   */
  sections: Set<string>;
}

/**
 * Human-readable display label for each layer id, mirroring the text each
 * section/control component renders in its row header. This is the primary
 * field the substring filter matches against.
 */
export const LAYER_LABELS: Readonly<Record<string, string>> = {
  // Basemap & Globe
  terrain: 'Terrain',
  lighting: 'Lighting',
  imagery: 'Imagery',
  'gibs-imagery': 'GIBS Imagery',
  'place-labels': 'Place labels',
  photoreal: 'Photoreal 3D Tiles',
  bloom: 'Bloom',
  'atmosphere-tint': 'Atmosphere Tint',
  'imagery-grading': 'Imagery Grading',
  // Aviation
  flights: 'Flights',
  'emergency-squawks': 'Emergency Squawks',
  'surveillance-aircraft': 'Surveillance Aircraft',
  airports: 'Airports / Airfields',
  'no-fly-zones': 'No-Fly Zones',
  'restricted-airspace': 'Restricted Airspace',
  tfr: 'Active TFRs',
  // Maritime
  ships: 'Ships',
  'sanctioned-vessels': 'Sanctioned Vessels',
  seaports: 'Seaports',
  'submarine-cables': 'Submarine Cables',
  // Space
  satellites: 'Satellites',
  launches: 'Launches',
  'aurora-oval': 'Aurora Oval',
  // Geophysical
  earthquakes: 'Earthquakes',
  volcanoes: 'Volcanoes',
  'tectonic-plates': 'Tectonic Plates',
  // Weather & Climate
  cyclones: 'Cyclones',
  lightning: 'Lightning',
  'nws-alerts': 'NWS Alerts',
  wildfires: 'Wildfires',
  eonet: 'EONET',
  // Infrastructure
  'power-plants': 'Power Plants',
  'nuclear-plants': 'Nuclear Facilities',
  'military-bases': 'Military Bases',
  pipelines: 'Oil & Gas Pipelines',
  'internet-infrastructure': 'Internet Infrastructure',
  // News & Media
  events: 'Events',
  // Events & Intel
  'gps-jamming': 'GPS Jamming',
  // Analysis Tools
  'area-scan': 'Area Scan',
  'traffic-heatmap': 'Traffic Heatmap',
};

/**
 * Display title for each section id, mirroring the `title` prop each
 * `*Section` component passes to {@link CollapsibleSection}. Matching against
 * these lets a user type a domain name (e.g. "weather") to surface every layer
 * in that domain.
 */
export const SECTION_LABELS: Readonly<Record<string, string>> = {
  basemap: 'Basemap & Globe',
  aviation: 'Aviation',
  maritime: 'Maritime',
  space: 'Space',
  geophysical: 'Geophysical',
  weather: 'Weather & Climate',
  infrastructure: 'Infrastructure',
  news: 'News & Media',
  intel: 'Events & Intel',
  analysis: 'Analysis Tools',
};

/**
 * Extra, cheap-to-match alias keywords per layer id — common synonyms, data
 * sources, and domain terms a user is likely to type that don't appear in the
 * label. Purely additive: a layer always matches on its label/section too.
 */
export const LAYER_KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  terrain: ['elevation', 'mountains', 'relief'],
  imagery: ['satellite', 'aerial', 'bing'],
  'gibs-imagery': ['nasa', 'satellite', 'viirs', 'modis'],
  photoreal: ['3d tiles', 'google', 'cities'],
  lighting: ['day', 'night', 'sun', 'shadows'],
  'place-labels': ['cities', 'countries', 'names'],
  flights: ['aircraft', 'planes', 'adsb', 'air traffic', 'aviation'],
  'emergency-squawks': ['7500', '7600', '7700', 'hijack', 'mayday', 'distress'],
  'surveillance-aircraft': ['military', 'spy', 'recon', 'isr'],
  airports: ['airport', 'airfield', 'airstrip', 'runway', 'heliport', 'airfields', 'icao', 'iata', 'tower', 'aerodrome', 'seaplane'],
  'no-fly-zones': ['no fly', 'prohibited', 'restricted'],
  'restricted-airspace': ['airspace', 'special use', 'danger area'],
  tfr: ['temporary flight restriction', 'notam', 'faa'],
  ships: ['vessels', 'maritime', 'ais', 'boats', 'marine traffic'],
  'sanctioned-vessels': ['ofac', 'sanctions', 'sdn', 'shadow fleet'],
  seaports: ['ports', 'harbors', 'harbours', 'terminals'],
  'submarine-cables': ['undersea cables', 'fiber', 'fibre', 'internet'],
  satellites: ['orbital', 'orbits', 'tle', 'space'],
  launches: ['rockets', 'spacex', 'spaceflight'],
  'aurora-oval': ['aurora', 'northern lights', 'ovation', 'space weather'],
  earthquakes: ['quakes', 'seismic', 'usgs', 'tremors'],
  volcanoes: ['volcanic', 'eruption', 'lava'],
  'tectonic-plates': ['plate boundaries', 'faults'],
  cyclones: ['hurricanes', 'typhoons', 'tropical storms'],
  lightning: ['strikes', 'blitzortung', 'thunderstorms'],
  'nws-alerts': ['weather alerts', 'warnings', 'watches'],
  wildfires: ['fires', 'firms', 'hotspots'],
  eonet: ['natural events', 'nasa', 'hazards'],
  'power-plants': ['energy', 'electricity', 'generation'],
  'nuclear-plants': ['nuclear', 'reactor', 'atomic'],
  'military-bases': ['bases', 'military', 'installations'],
  pipelines: ['oil', 'gas', 'energy', 'lng'],
  'internet-infrastructure': ['peeringdb', 'data centers', 'data centres', 'internet exchange', 'ixp'],
  events: ['news', 'conflict', 'gdelt', 'acled', 'gdacs', 'piracy'],
  'gps-jamming': ['gps', 'jamming', 'interference', 'spoofing', 'gnss'],
  'area-scan': ['scan', 'aoi', 'area of interest'],
  'traffic-heatmap': ['density', 'heatmap', 'concentration'],
};

/** Lower-cases + trims a raw query into its canonical comparison form. */
export function normalizeQuery(query: string): string {
  return query.trim().toLowerCase();
}

/**
 * Builds the combined, lower-cased haystack a single layer is matched against:
 * its label, its section's id + display title, its alias keywords, and its
 * dash-to-space id (the graceful fallback when a layer has no mapped label).
 *
 * Pure and deterministic — exported so tests can assert exactly what text a
 * layer is searchable by.
 *
 * @param layer - the `{ id, section }` descriptor to build the haystack for
 * @returns a space-joined, lower-cased string of every searchable term
 */
export function layerHaystack(layer: LayerSearchInput): string {
  const label = LAYER_LABELS[layer.id] ?? '';
  const sectionLabel = SECTION_LABELS[layer.section] ?? '';
  const keywords = LAYER_KEYWORDS[layer.id] ?? [];
  const idWords = layer.id.replace(/-/g, ' ');
  return [label, sectionLabel, layer.section, idWords, ...keywords]
    .join(' ')
    .toLowerCase();
}

/**
 * Tests whether a single layer matches an already-normalized query via
 * case-insensitive substring match across its {@link layerHaystack}.
 *
 * @param layer           - the layer descriptor to test
 * @param normalizedQuery - query already lower-cased + trimmed via {@link normalizeQuery}
 * @returns `true` when the layer matches (a blank query matches everything)
 */
export function layerMatchesQuery(layer: LayerSearchInput, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  return layerHaystack(layer).includes(normalizedQuery);
}

/**
 * Filters a list of layers by a free-text query.
 *
 * Matching is a case-insensitive substring test across each layer's label,
 * section name, dash-to-space id, and alias keywords (see {@link layerHaystack}).
 * A blank/whitespace query is treated as "no filter": every input id and
 * section is returned and `active` is `false`, so the caller can render the
 * panel in its normal collapsed-by-default state.
 *
 * The function is pure: it never mutates its input and returns fresh `Set`s.
 *
 * @param rawQuery - the user's raw (un-normalized) search text
 * @param layers   - the layer descriptors to filter (typically `LAYER_DEFS`)
 * @returns a {@link LayerSearchResult} with the matching ids + sections
 */
export function searchLayers(
  rawQuery: string,
  layers: readonly LayerSearchInput[],
): LayerSearchResult {
  const query = normalizeQuery(rawQuery);
  const ids = new Set<string>();
  const sections = new Set<string>();

  if (!query) {
    for (const layer of layers) {
      ids.add(layer.id);
      sections.add(layer.section);
    }
    return { query, active: false, ids, sections };
  }

  for (const layer of layers) {
    if (layerMatchesQuery(layer, query)) {
      ids.add(layer.id);
      sections.add(layer.section);
    }
  }
  return { query, active: true, ids, sections };
}
