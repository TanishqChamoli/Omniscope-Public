import { useFlightsStore } from '@/store/useFlightsStore';
import { useEmergencySquawksStore } from '@/store/useEmergencySquawksStore';
import { useSurveillanceStore } from '@/store/useSurveillanceStore';
import { useNoFlyStore } from '@/store/useNoFlyStore';
import { useAirspaceStore } from '@/store/useAirspaceStore';
import { useTfrStore } from '@/store/useTfrStore';
import { useAirportsStore } from '@/store/useAirportsStore';
import { CollapsibleSection } from './shared';
import { LayerTreeNode } from './LayerTreeNode';
import { rootLayerIds, sectionTotal } from './layer-defs';

interface AviationSectionProps {
  collapsed: boolean;
  onToggle: () => void;
  visibleLayers: Set<string>;
}

/**
 * "AVIATION" collapsible section: live flights (with the derived
 * emergency-squawks + surveillance-aircraft children nested beneath via the
 * recursive {@link LayerTreeNode}), plus the no-fly-zone / restricted-airspace /
 * TFR airspace overlays.
 */
export function AviationSection({ collapsed, onToggle, visibleLayers }: AviationSectionProps) {
  const flightsEnabled = useFlightsStore((s) => s.flightsEnabled);
  const emergencyEnabled = useEmergencySquawksStore((s) => s.enabled);
  const surveillanceEnabled = useSurveillanceStore((s) => s.enabled);
  const noFlyEnabled = useNoFlyStore((s) => s.enabled);
  const airspaceEnabled = useAirspaceStore((s) => s.airspaceEnabled);
  const tfrEnabled = useTfrStore((s) => s.tfrEnabled);
  const airportsEnabled = useAirportsStore((s) => s.airportsEnabled);

  const activeCount = [
    flightsEnabled,
    emergencyEnabled,
    surveillanceEnabled,
    noFlyEnabled,
    airspaceEnabled,
    tfrEnabled,
    airportsEnabled,
  ].filter(Boolean).length;

  return (
    <CollapsibleSection
      id="aviation"
      title="Aviation"
      totalLayers={sectionTotal('aviation')}
      activeLayers={activeCount}
      collapsed={collapsed}
      onToggle={onToggle}
    >
      {rootLayerIds('aviation').map((id) => (
        <LayerTreeNode key={id} layerId={id} visibleLayers={visibleLayers} />
      ))}
    </CollapsibleSection>
  );
}
