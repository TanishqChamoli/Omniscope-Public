/**
 * PowerPlantsLayer — renders the WRI Global Power Plant Database (~34k plants)
 * as fuel-coloured disc markers.
 *
 * A thin wrapper over {@link useStaticMarkerLayer}: it wires the power-plants
 * store, client and per-fuel marker textures into the shared static-marker
 * lifecycle (single BillboardCollection, viewport/LOD culling, click→select,
 * opacity, teardown). Markers are coloured per-plant by `primary_fuel` via the
 * hook's `getIcon` resolver; LOD ranks by installed capacity (biggest first) so
 * the largest plants survive the global-zoom cap. Static dataset ⇒ renders
 * identically in live + playback.
 */

import { useStaticMarkerLayer } from '@/components/marker/useStaticMarkerLayer';
import { getDiscIcon } from '@/lib/marker/pinIcon';
import { fetchPowerPlants } from '@/lib/power-plants';
import { fuelColor, type PowerPlant } from '@/lib/power-plants/types';
import { usePowerPlantsStore } from '@/store/usePowerPlantsStore';

// One bright, neutral "selected" texture shared across all fuels (only a single
// plant is selected at a time, so it need not retain fuel identity).
const ICON_SELECTED = getDiscIcon('#ffffff', true);

/** Per-plant texture, coloured by fuel. `getDiscIcon` caches by colour, so this
 *  resolves to one of ~15 shared textures regardless of plant count. */
function iconForPlant(p: PowerPlant): string {
  return getDiscIcon(fuelColor(p.fuel));
}

export function PowerPlantsLayer() {
  const enabled = usePowerPlantsStore((s) => s.powerPlantsEnabled);
  const plants = usePowerPlantsStore((s) => s.plants);
  const selectedId = usePowerPlantsStore((s) => s.selectedPlantId);
  const opacity = usePowerPlantsStore((s) => s.opacity);

  useStaticMarkerLayer<PowerPlant>({
    enabled,
    idPrefix: 'power-plant',
    items: plants,
    selectedId,
    opacity,
    icon: ICON_SELECTED, // fallback only; getIcon supplies the per-plant texture
    selectedIcon: ICON_SELECTED,
    getIcon: iconForPlant,
    globalZoomCap: 700,
    zoomedCap: 2500,
    getId: (p) => p.id,
    getLat: (p) => p.lat,
    getLon: (p) => p.lon,
    getRank: (p) => p.capacityMw ?? 0,
    fetchItems: fetchPowerPlants,
    onLoading: () => usePowerPlantsStore.getState()._setLoading(),
    onLoaded: (items) => usePowerPlantsStore.getState()._ingestPlants(items),
    onError: (msg) => usePowerPlantsStore.getState()._setError(msg),
    onSelect: (id) => usePowerPlantsStore.getState().setSelectedPlantId(id),
  });

  return null;
}
