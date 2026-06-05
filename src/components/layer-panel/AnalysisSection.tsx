import { useAreaScanStore } from '@/store/useAreaScanStore';
import { useHeatmapStore } from '@/store/useHeatmapStore';
import { CollapsibleSection } from './shared';
import { LayerTreeNode } from './LayerTreeNode';
import { rootLayerIds, sectionTotal } from './layer-defs';

interface AnalysisSectionProps {
  collapsed: boolean;
  onToggle: () => void;
  visibleLayers: Set<string>;
}

/**
 * "ANALYSIS TOOLS" collapsible section: panel-backed analysis overlays — the
 * area scan and the traffic-density heatmap. The measure / tripwire / geofence /
 * playback tools are HUD-driven draw tools without a panel toggle row, so they
 * are not registered here.
 */
export function AnalysisSection({ collapsed, onToggle, visibleLayers }: AnalysisSectionProps) {
  const areaScanEnabled = useAreaScanStore((s) => s.areaScanEnabled);
  const heatmapEnabled = useHeatmapStore((s) => s.heatmapEnabled);

  const activeCount = [areaScanEnabled, heatmapEnabled].filter(Boolean).length;

  if (sectionTotal('analysis') === 0) return null;

  return (
    <CollapsibleSection
      id="analysis"
      title="Analysis Tools"
      totalLayers={sectionTotal('analysis')}
      activeLayers={activeCount}
      collapsed={collapsed}
      onToggle={onToggle}
    >
      {rootLayerIds('analysis').map((id) => (
        <LayerTreeNode key={id} layerId={id} visibleLayers={visibleLayers} />
      ))}
    </CollapsibleSection>
  );
}
