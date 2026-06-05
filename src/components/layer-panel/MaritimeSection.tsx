import { useShipsStore } from '@/store/useShipsStore';
import { useSanctionsStore } from '@/store/useSanctionsStore';
import { usePortsStore } from '@/store/usePortsStore';
import { useCablesStore } from '@/store/useCablesStore';
import { CollapsibleSection } from './shared';
import { LayerTreeNode } from './LayerTreeNode';
import { rootLayerIds, sectionTotal } from './layer-defs';

interface MaritimeSectionProps {
  collapsed: boolean;
  onToggle: () => void;
  visibleLayers: Set<string>;
}

/**
 * "MARITIME" collapsible section: live ships (with the derived OFAC
 * sanctioned-vessels overlay nested beneath via the recursive
 * {@link LayerTreeNode}), seaports, and submarine cables.
 */
export function MaritimeSection({ collapsed, onToggle, visibleLayers }: MaritimeSectionProps) {
  const shipsEnabled = useShipsStore((s) => s.shipsEnabled);
  const sanctionsEnabled = useSanctionsStore((s) => s.enabled);
  const portsEnabled = usePortsStore((s) => s.portsEnabled);
  const cablesEnabled = useCablesStore((s) => s.cablesEnabled);

  const activeCount = [shipsEnabled, sanctionsEnabled, portsEnabled, cablesEnabled].filter(Boolean)
    .length;

  return (
    <CollapsibleSection
      id="maritime"
      title="Maritime"
      totalLayers={sectionTotal('maritime')}
      activeLayers={activeCount}
      collapsed={collapsed}
      onToggle={onToggle}
    >
      {rootLayerIds('maritime').map((id) => (
        <LayerTreeNode key={id} layerId={id} visibleLayers={visibleLayers} />
      ))}
    </CollapsibleSection>
  );
}
