import { useEventsStore } from '@/store/useEventsStore';
import { CollapsibleSection } from './shared';
import { LayerTreeNode } from './LayerTreeNode';
import { rootLayerIds, sectionTotal } from './layer-defs';

interface NewsMediaSectionProps {
  collapsed: boolean;
  onToggle: () => void;
  visibleLayers: Set<string>;
}

/**
 * "NEWS & MEDIA" collapsible section: live scraped news / open-source conflict
 * feeds. Today it holds the GDELT-backed `events` layer; it is built to grow
 * with additional geolocated news sources (Liveuamap, headline feeds) in
 * follow-up tasks.
 *
 * Uses the same empty-section guard as every other section (Hazards-style): if
 * the section ever has zero implemented, non-placeholder layers it renders
 * NOTHING — no "0 of 0 active" header — so it disappears until news layers land.
 * LayerPanel additionally gates on `sectionHasVisibleLayers('news')`, so this
 * null-return is defense in depth.
 */
export function NewsMediaSection({ collapsed, onToggle, visibleLayers }: NewsMediaSectionProps) {
  const eventsEnabled = useEventsStore((s) => s.eventsEnabled);
  const activeCount = [eventsEnabled].filter(Boolean).length;

  if (sectionTotal('news') === 0) return null;

  return (
    <CollapsibleSection
      id="news"
      title="News & Media"
      totalLayers={sectionTotal('news')}
      activeLayers={activeCount}
      collapsed={collapsed}
      onToggle={onToggle}
    >
      {rootLayerIds('news').map((id) => (
        <LayerTreeNode key={id} layerId={id} visibleLayers={visibleLayers} />
      ))}
    </CollapsibleSection>
  );
}
