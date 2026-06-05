/**
 * NuclearLayer — renders nuclear facilities (the WRI dataset filtered to
 * `primary_fuel === 'Nuclear'`, ~200 plants) as hazard-yellow triangle markers.
 *
 * Shares the single IndexedDB-cached WRI dataset with {@link PowerPlantsLayer}
 * (its `fetchItems` re-reads the cache and filters), but carries its own store,
 * toggle, opacity and selection. Small dataset ⇒ no prominence cap needed: the
 * LOD caps are set high so every facility draws at global zoom (viewport culling
 * still applies when zoomed in). Static dataset ⇒ renders identically in live +
 * playback.
 */

import { useStaticMarkerLayer } from '@/components/marker/useStaticMarkerLayer';
import { getTriangleIcon, NUCLEAR_COLOR } from '@/lib/marker/pinIcon';
import { fetchPowerPlants } from '@/lib/power-plants';
import { filterNuclear, type PowerPlant } from '@/lib/power-plants/types';
import { useNuclearStore } from '@/store/useNuclearStore';

const ICON = getTriangleIcon(NUCLEAR_COLOR);
const ICON_SELECTED = getTriangleIcon(NUCLEAR_COLOR, true);

// ~200 facilities — render them all (no prominence-based dropping at global zoom).
const RENDER_ALL_CAP = 100_000;

/** Fetch the shared WRI dataset (cache-backed) and keep only nuclear plants. */
async function fetchNuclear(signal: AbortSignal): Promise<PowerPlant[]> {
  return filterNuclear(await fetchPowerPlants(signal));
}

export function NuclearLayer() {
  const enabled = useNuclearStore((s) => s.nuclearEnabled);
  const plants = useNuclearStore((s) => s.plants);
  const selectedId = useNuclearStore((s) => s.selectedNuclearId);
  const opacity = useNuclearStore((s) => s.opacity);

  useStaticMarkerLayer<PowerPlant>({
    enabled,
    idPrefix: 'nuclear',
    items: plants,
    selectedId,
    opacity,
    icon: ICON,
    selectedIcon: ICON_SELECTED,
    globalZoomCap: RENDER_ALL_CAP,
    zoomedCap: RENDER_ALL_CAP,
    getId: (p) => p.id,
    getLat: (p) => p.lat,
    getLon: (p) => p.lon,
    getRank: (p) => p.capacityMw ?? 0,
    fetchItems: fetchNuclear,
    onLoading: () => useNuclearStore.getState()._setLoading(),
    onLoaded: (items) => useNuclearStore.getState()._ingestPlants(items),
    onError: (msg) => useNuclearStore.getState()._setError(msg),
    onSelect: (id) => useNuclearStore.getState().setSelectedNuclearId(id),
  });

  return null;
}
