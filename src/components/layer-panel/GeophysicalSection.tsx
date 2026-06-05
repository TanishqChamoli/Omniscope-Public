import { useQuakesStore } from '@/store/useQuakesStore';
import { useVolcanoesStore } from '@/store/useVolcanoesStore';
import { useTectonicStore } from '@/store/useTectonicStore';
import { CollapsibleSection } from './shared';
import { LayerTreeNode } from './LayerTreeNode';
import { rootLayerIds, sectionTotal } from './layer-defs';

interface GeophysicalSectionProps {
  collapsed: boolean;
  onToggle: () => void;
  visibleLayers: Set<string>;
}

/** "GEOPHYSICAL" collapsible section: earthquakes, volcanoes, tectonic plates. */
export function GeophysicalSection({ collapsed, onToggle, visibleLayers }: GeophysicalSectionProps) {
  const quakesEnabled = useQuakesStore((s) => s.quakesEnabled);
  const volcanoesEnabled = useVolcanoesStore((s) => s.volcanoesEnabled);
  const tectonicEnabled = useTectonicStore((s) => s.tectonicEnabled);

  const activeCount = [quakesEnabled, volcanoesEnabled, tectonicEnabled].filter(Boolean).length;

  return (
    <CollapsibleSection
      id="geophysical"
      title="Geophysical"
      totalLayers={sectionTotal('geophysical')}
      activeLayers={activeCount}
      collapsed={collapsed}
      onToggle={onToggle}
    >
      {rootLayerIds('geophysical').map((id) => (
        <LayerTreeNode key={id} layerId={id} visibleLayers={visibleLayers} />
      ))}
    </CollapsibleSection>
  );
}
