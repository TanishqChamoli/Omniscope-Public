import { useGpsJamStore } from '@/store/useGpsJamStore';
import { CollapsibleSection } from './shared';
import { LayerTreeNode } from './LayerTreeNode';
import { rootLayerIds, sectionTotal } from './layer-defs';

interface EventsIntelSectionProps {
  collapsed: boolean;
  onToggle: () => void;
  visibleLayers: Set<string>;
}

/**
 * "EVENTS & INTEL" collapsible section: standalone intelligence overlays.
 * Currently the GPS-jamming interference layer; GDACS disasters and maritime
 * piracy (ASAM) are surfaced as sub-sources of the News & Media `events` layer.
 */
export function EventsIntelSection({ collapsed, onToggle, visibleLayers }: EventsIntelSectionProps) {
  const gpsJamEnabled = useGpsJamStore((s) => s.gpsJamEnabled);
  const activeCount = [gpsJamEnabled].filter(Boolean).length;

  if (sectionTotal('intel') === 0) return null;

  return (
    <CollapsibleSection
      id="intel"
      title="Events & Intel"
      totalLayers={sectionTotal('intel')}
      activeLayers={activeCount}
      collapsed={collapsed}
      onToggle={onToggle}
    >
      {rootLayerIds('intel').map((id) => (
        <LayerTreeNode key={id} layerId={id} visibleLayers={visibleLayers} />
      ))}
    </CollapsibleSection>
  );
}
