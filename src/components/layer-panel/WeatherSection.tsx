import { useCyclonesStore } from '@/store/useCyclonesStore';
import { useLightningStore } from '@/store/useLightningStore';
import { useNwsStore } from '@/store/useNwsStore';
import { useWildfiresStore } from '@/store/useWildfiresStore';
import { useEonetStore } from '@/store/useEonetStore';
import { CollapsibleSection } from './shared';
import { LayerTreeNode } from './LayerTreeNode';
import { rootLayerIds, sectionTotal } from './layer-defs';

interface WeatherSectionProps {
  collapsed: boolean;
  onToggle: () => void;
  visibleLayers: Set<string>;
}

/**
 * "WEATHER & CLIMATE" collapsible section: tropical cyclones, lightning strikes,
 * NWS alerts, wildfires, and NASA EONET natural events.
 */
export function WeatherSection({ collapsed, onToggle, visibleLayers }: WeatherSectionProps) {
  const cyclonesEnabled = useCyclonesStore((s) => s.cyclonesEnabled);
  const lightningEnabled = useLightningStore((s) => s.lightningEnabled);
  const nwsEnabled = useNwsStore((s) => s.nwsEnabled);
  const wildfiresEnabled = useWildfiresStore((s) => s.wildfiresEnabled);
  const eonetEnabled = useEonetStore((s) => s.eonetEnabled);

  const activeCount = [
    cyclonesEnabled,
    lightningEnabled,
    nwsEnabled,
    wildfiresEnabled,
    eonetEnabled,
  ].filter(Boolean).length;

  return (
    <CollapsibleSection
      id="weather"
      title="Weather & Climate"
      totalLayers={sectionTotal('weather')}
      activeLayers={activeCount}
      collapsed={collapsed}
      onToggle={onToggle}
    >
      {rootLayerIds('weather').map((id) => (
        <LayerTreeNode key={id} layerId={id} visibleLayers={visibleLayers} />
      ))}
    </CollapsibleSection>
  );
}
