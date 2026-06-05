import { useSatellitesStore } from '@/store/useSatellitesStore';
import { useLaunchesStore } from '@/store/useLaunchesStore';
import { useAuroraStore } from '@/store/useAuroraStore';
import { CollapsibleSection } from './shared';
import { LayerTreeNode } from './LayerTreeNode';
import { rootLayerIds, sectionTotal } from './layer-defs';

interface SpaceSectionProps {
  collapsed: boolean;
  onToggle: () => void;
  visibleLayers: Set<string>;
}

/** "SPACE" collapsible section: satellites, rocket launches, aurora oval. */
export function SpaceSection({ collapsed, onToggle, visibleLayers }: SpaceSectionProps) {
  const satellitesEnabled = useSatellitesStore((s) => s.satellitesEnabled);
  const launchesEnabled = useLaunchesStore((s) => s.launchesEnabled);
  const auroraEnabled = useAuroraStore((s) => s.auroraEnabled);

  const activeCount = [satellitesEnabled, launchesEnabled, auroraEnabled].filter(Boolean).length;

  return (
    <CollapsibleSection
      id="space"
      title="Space"
      totalLayers={sectionTotal('space')}
      activeLayers={activeCount}
      collapsed={collapsed}
      onToggle={onToggle}
    >
      {rootLayerIds('space').map((id) => (
        <LayerTreeNode key={id} layerId={id} visibleLayers={visibleLayers} />
      ))}
    </CollapsibleSection>
  );
}
