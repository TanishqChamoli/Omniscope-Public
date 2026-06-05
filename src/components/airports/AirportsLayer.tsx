/**
 * AirportsLayer — renders the OurAirports dataset (~80k airfields: large/medium/
 * small airports, heliports, seaplane bases & balloonports) as category-coloured
 * ring markers.
 *
 * A thin wrapper over {@link useStaticMarkerLayer}: it wires the airports store,
 * client and per-category marker textures into the shared static-marker
 * lifecycle (single BillboardCollection, viewport/LOD culling, click→select,
 * opacity, teardown).
 *
 * The dataset is huge, so two things tame it:
 *  - The enabled-category sub-filter is applied HERE (before the items reach the
 *    hook), so the LOD/viewport cap only ever sees the enabled categories — it
 *    never wastes its budget ranking filtered-out small airstrips/heliports.
 *  - LOD ranks by airport prominence (large > medium > small > heliport >
 *    seaplane), so the biggest airports survive the global-zoom cap.
 *
 * Markers are coloured per-airfield by category via the hook's `getIcon`
 * resolver (resolving to one of ~5 cached ring textures). Static dataset ⇒
 * renders identically in live + playback.
 */

import { useMemo } from 'react';
import { useStaticMarkerLayer } from '@/components/marker/useStaticMarkerLayer';
import { getRingIcon } from '@/lib/marker/pinIcon';
import { fetchAirports } from '@/lib/airports';
import {
  airportCategory,
  airportCategoryColor,
  airportRank,
  filterByCategories,
  type Airport,
} from '@/lib/airports/types';
import { useAirportsStore } from '@/store/useAirportsStore';

// One bright, neutral "selected" texture shared across all categories (only a
// single airfield is selected at a time, so it need not retain category colour).
const ICON_SELECTED = getRingIcon('#ffffff', true);

/** Per-airfield texture, coloured by category. `getRingIcon` caches by colour,
 *  so this resolves to one of ~5 shared textures regardless of airfield count. */
function iconForAirport(a: Airport): string {
  return getRingIcon(airportCategoryColor(airportCategory(a.type)));
}

export function AirportsLayer() {
  const enabled = useAirportsStore((s) => s.airportsEnabled);
  const airports = useAirportsStore((s) => s.airports);
  const enabledCategories = useAirportsStore((s) => s.enabledCategories);
  const selectedId = useAirportsStore((s) => s.selectedAirportId);
  const opacity = useAirportsStore((s) => s.opacity);

  // Apply the category sub-filter BEFORE the cap (see file header). Recomputes
  // only when the dataset or the enabled-category Set reference changes.
  const visible = useMemo(
    () => filterByCategories(airports, enabledCategories),
    [airports, enabledCategories],
  );

  useStaticMarkerLayer<Airport>({
    enabled,
    idPrefix: 'airport',
    items: visible,
    selectedId,
    opacity,
    icon: ICON_SELECTED, // fallback only; getIcon supplies the per-category texture
    selectedIcon: ICON_SELECTED,
    getIcon: iconForAirport,
    globalZoomCap: 700,
    zoomedCap: 3000,
    getId: (a) => a.id,
    getLat: (a) => a.lat,
    getLon: (a) => a.lon,
    getRank: airportRank,
    fetchItems: fetchAirports,
    onLoading: () => useAirportsStore.getState()._setLoading(),
    onLoaded: (items) => useAirportsStore.getState()._ingestAirports(items),
    onError: (msg) => useAirportsStore.getState()._setError(msg),
    onSelect: (id) => useAirportsStore.getState().setSelectedAirportId(id),
    onVisibleChange: (count) => useAirportsStore.getState().setVisibleCount(count),
  });

  return null;
}
