/**
 * MilitaryBasesLayer — renders OSM military installations as green diamond
 * markers.
 *
 * A thin wrapper over {@link useStaticMarkerLayer}: it wires the military-bases
 * store, client and marker textures into the shared static-marker lifecycle
 * (single BillboardCollection, viewport/LOD culling, click→select, opacity,
 * teardown). Static dataset ⇒ renders identically in live + playback.
 */

import { useStaticMarkerLayer } from '@/components/marker/useStaticMarkerLayer';
import { getDiamondIcon, MILITARY_BASE_COLOR } from '@/lib/marker/pinIcon';
import { fetchMilitaryBases } from '@/lib/military-bases';
import { militaryKindRank, type MilitaryBase } from '@/lib/military-bases/types';
import { useMilitaryBasesStore } from '@/store/useMilitaryBasesStore';

const ICON = getDiamondIcon(MILITARY_BASE_COLOR);
const ICON_SELECTED = getDiamondIcon(MILITARY_BASE_COLOR, true);

export function MilitaryBasesLayer() {
  const enabled = useMilitaryBasesStore((s) => s.militaryBasesEnabled);
  const bases = useMilitaryBasesStore((s) => s.bases);
  const selectedId = useMilitaryBasesStore((s) => s.selectedBaseId);
  const opacity = useMilitaryBasesStore((s) => s.opacity);

  useStaticMarkerLayer<MilitaryBase>({
    enabled,
    idPrefix: 'mbase',
    items: bases,
    selectedId,
    opacity,
    icon: ICON,
    selectedIcon: ICON_SELECTED,
    globalZoomCap: 700,
    zoomedCap: 2500,
    getId: (b) => b.id,
    getLat: (b) => b.lat,
    getLon: (b) => b.lon,
    getRank: (b) => militaryKindRank(b.kind),
    fetchItems: fetchMilitaryBases,
    onLoading: () => useMilitaryBasesStore.getState()._setLoading(),
    onLoaded: (items) => useMilitaryBasesStore.getState()._ingestBases(items),
    // A fetch failure degrades to the soft 'unavailable' state — the layer
    // never shows a hard "Error loading bases". Log the cause in dev only.
    onError: (msg) => {
      if (import.meta.env.DEV) console.warn(`[military-bases] fetch failed: ${msg}`);
      useMilitaryBasesStore.getState()._setUnavailable();
    },
    onSelect: (id) => useMilitaryBasesStore.getState().setSelectedBaseId(id),
  });

  return null;
}
