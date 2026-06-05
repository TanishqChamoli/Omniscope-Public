import { useMilitaryBasesStore } from '@/store/useMilitaryBasesStore';
import { usePowerPlantsStore } from '@/store/usePowerPlantsStore';
import { useNuclearStore } from '@/store/useNuclearStore';
import { usePeeringDbStore } from '@/store/usePeeringDbStore';
import { usePipelinesStore } from '@/store/usePipelinesStore';
import { CollapsibleSection } from './shared';
import { LayerTreeNode } from './LayerTreeNode';
import { rootLayerIds, sectionTotal } from './layer-defs';

interface InfrastructureSectionProps {
  collapsed: boolean;
  onToggle: () => void;
  visibleLayers: Set<string>;
}

/**
 * "INFRASTRUCTURE" collapsible section: power plants (with the derived
 * nuclear-only overlay nested beneath via the recursive {@link LayerTreeNode}),
 * military bases, oil/gas pipelines, and PeeringDB internet data centers.
 *
 * Submarine cables and seaports, which previously lived here, now belong to the
 * Maritime domain.
 */
export function InfrastructureSection({ collapsed, onToggle, visibleLayers }: InfrastructureSectionProps) {
  const militaryBasesEnabled = useMilitaryBasesStore((s) => s.militaryBasesEnabled);
  const powerPlantsEnabled = usePowerPlantsStore((s) => s.powerPlantsEnabled);
  const nuclearEnabled = useNuclearStore((s) => s.nuclearEnabled);
  const peeringDbEnabled = usePeeringDbStore((s) => s.peeringDbEnabled);
  const pipelinesEnabled = usePipelinesStore((s) => s.pipelinesEnabled);

  const activeCount = [
    powerPlantsEnabled,
    nuclearEnabled,
    militaryBasesEnabled,
    pipelinesEnabled,
    peeringDbEnabled,
  ].filter(Boolean).length;

  return (
    <CollapsibleSection
      id="infrastructure"
      title="Infrastructure"
      totalLayers={sectionTotal('infrastructure')}
      activeLayers={activeCount}
      collapsed={collapsed}
      onToggle={onToggle}
    >
      {rootLayerIds('infrastructure').map((id) => (
        <LayerTreeNode key={id} layerId={id} visibleLayers={visibleLayers} />
      ))}
    </CollapsibleSection>
  );
}
