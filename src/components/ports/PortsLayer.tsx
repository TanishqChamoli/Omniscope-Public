/**
 * PortsLayer — renders NGA World Port Index seaports as cyan disc markers.
 *
 * A thin wrapper over {@link useStaticMarkerLayer}: it wires the ports store,
 * client and marker textures into the shared static-marker lifecycle (single
 * BillboardCollection, viewport/LOD culling, click→select, opacity, teardown).
 * Static dataset ⇒ renders identically in live + playback.
 */

import { useStaticMarkerLayer } from '@/components/marker/useStaticMarkerLayer';
import { getDiscIcon, PORT_COLOR } from '@/lib/marker/pinIcon';
import { fetchPorts } from '@/lib/ports';
import { harborSizeRank, type Port } from '@/lib/ports/types';
import { usePortsStore } from '@/store/usePortsStore';

const ICON = getDiscIcon(PORT_COLOR);
const ICON_SELECTED = getDiscIcon(PORT_COLOR, true);

export function PortsLayer() {
  const enabled = usePortsStore((s) => s.portsEnabled);
  const ports = usePortsStore((s) => s.ports);
  const selectedId = usePortsStore((s) => s.selectedPortId);
  const opacity = usePortsStore((s) => s.opacity);

  useStaticMarkerLayer<Port>({
    enabled,
    idPrefix: 'port',
    items: ports,
    selectedId,
    opacity,
    icon: ICON,
    selectedIcon: ICON_SELECTED,
    globalZoomCap: 700,
    zoomedCap: 2500,
    getId: (p) => p.id,
    getLat: (p) => p.lat,
    getLon: (p) => p.lon,
    getRank: (p) => harborSizeRank(p.harborSize),
    fetchItems: fetchPorts,
    onLoading: () => usePortsStore.getState()._setLoading(),
    onLoaded: (items) => usePortsStore.getState()._ingestPorts(items),
    onError: (msg) => usePortsStore.getState()._setError(msg),
    onSelect: (id) => usePortsStore.getState().setSelectedPortId(id),
  });

  return null;
}
