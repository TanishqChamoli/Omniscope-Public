/**
 * PeeringDbLayer — renders the PeeringDB internet-infrastructure dataset (data
 * centers / colocation / interconnection facilities, ~5k geolocated sites) as
 * indigo rounded-square markers.
 *
 * A thin wrapper over {@link useStaticMarkerLayer}: it wires the PeeringDB
 * store, client and marker textures into the shared static-marker lifecycle
 * (single BillboardCollection, viewport/LOD culling, click→select, opacity,
 * teardown). The dataset is large, so LOD ranks by connectivity (networks + IXes
 * + carriers present) — the most densely interconnected carrier hotels survive
 * the global-zoom cap. Static dataset ⇒ renders identically in live + playback.
 */

import { useStaticMarkerLayer } from '@/components/marker/useStaticMarkerLayer';
import { getSquareIcon, PEERINGDB_COLOR } from '@/lib/marker/pinIcon';
import { fetchFacilities } from '@/lib/peeringdb';
import { facilityConnectivity, type Facility } from '@/lib/peeringdb/types';
import { usePeeringDbStore } from '@/store/usePeeringDbStore';

const ICON = getSquareIcon(PEERINGDB_COLOR);
const ICON_SELECTED = getSquareIcon(PEERINGDB_COLOR, true);

export function PeeringDbLayer() {
  const enabled = usePeeringDbStore((s) => s.peeringDbEnabled);
  const facilities = usePeeringDbStore((s) => s.facilities);
  const selectedId = usePeeringDbStore((s) => s.selectedFacilityId);
  const opacity = usePeeringDbStore((s) => s.opacity);

  useStaticMarkerLayer<Facility>({
    enabled,
    idPrefix: 'peeringdb',
    items: facilities,
    selectedId,
    opacity,
    icon: ICON,
    selectedIcon: ICON_SELECTED,
    globalZoomCap: 700,
    zoomedCap: 2500,
    getId: (f) => f.id,
    getLat: (f) => f.lat,
    getLon: (f) => f.lon,
    getRank: facilityConnectivity,
    fetchItems: fetchFacilities,
    onLoading: () => usePeeringDbStore.getState()._setLoading(),
    onLoaded: (items) => usePeeringDbStore.getState()._ingestFacilities(items),
    onError: (msg) => usePeeringDbStore.getState()._setError(msg),
    onSelect: (id) => usePeeringDbStore.getState().setSelectedFacilityId(id),
  });

  return null;
}
