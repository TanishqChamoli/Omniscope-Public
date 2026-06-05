import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { cn } from '@/lib/utils';
import { searchLayers } from '@/lib/layerSearch';
import { toast } from '@/store/useToastStore';
import { useAppStore } from '@/store/useAppStore';
import { useDisplaySettingsStore } from '@/store/useDisplaySettingsStore';
import { useFlightsStore } from '@/store/useFlightsStore';
import { useQuakesStore } from '@/store/useQuakesStore';
import { useSatellitesStore } from '@/store/useSatellitesStore';
import { useCablesStore } from '@/store/useCablesStore';
import { useShipsStore } from '@/store/useShipsStore';
import { useGpsJamStore } from '@/store/useGpsJamStore';
import { useNoFlyStore } from '@/store/useNoFlyStore';
import { useEmergencySquawksStore } from '@/store/useEmergencySquawksStore';
import { useSurveillanceStore } from '@/store/useSurveillanceStore';
import { useWildfiresStore } from '@/store/useWildfiresStore';
import { useVolcanoesStore } from '@/store/useVolcanoesStore';
import { useEventsStore } from '@/store/useEventsStore';
import { useAreaScanStore } from '@/store/useAreaScanStore';
import { useEonetStore } from '@/store/useEonetStore';
import { useNwsStore } from '@/store/useNwsStore';
import { useLaunchesStore } from '@/store/useLaunchesStore';
import { useLightningStore } from '@/store/useLightningStore';
import { useHeatmapStore } from '@/store/useHeatmapStore';
import { useTectonicStore } from '@/store/useTectonicStore';
import { useGibsStore } from '@/store/useGibsStore';
import { useAuroraStore } from '@/store/useAuroraStore';
import { useCyclonesStore } from '@/store/useCyclonesStore';
import { useSanctionsStore } from '@/store/useSanctionsStore';
import { usePortsStore } from '@/store/usePortsStore';
import { useMilitaryBasesStore } from '@/store/useMilitaryBasesStore';
import { usePowerPlantsStore } from '@/store/usePowerPlantsStore';
import { useNuclearStore } from '@/store/useNuclearStore';
import { usePeeringDbStore } from '@/store/usePeeringDbStore';
import { usePipelinesStore } from '@/store/usePipelinesStore';
import { useAirspaceStore } from '@/store/useAirspaceStore';
import { useTfrStore } from '@/store/useTfrStore';
import { hasCesiumToken } from '@/lib/cesium';
import { hasFirmsApiKey } from '@/lib/wildfires';
import { hasAisStreamKey } from '@/lib/ships';
import {
  BasemapSection,
  AviationSection,
  MaritimeSection,
  SpaceSection,
  GeophysicalSection,
  WeatherSection,
  InfrastructureSection,
  NewsMediaSection,
  EventsIntelSection,
  AnalysisSection,
  LayerSearchBar,
} from './layer-panel';
import { LAYER_DEFS, LAYER_SECTIONS } from './layer-panel/layer-defs';
import {
  COLLAPSED_KEY,
  initialCollapsedState,
  saveCollapsedState,
  toggleCollapsed,
} from './layer-panel/shared';

// ─── Main component ──────────────────────────────────────────────────────────

export function LayerPanel() {
  // Base-map setters — used only by the reset handler. Their enabled values are
  // intentionally excluded from the data-layer count below (see L6).
  const setTerrainEnabled = useAppStore((s) => s.setTerrainEnabled);
  const setLightingEnabled = useAppStore((s) => s.setLightingEnabled);
  const setImageryEnabled = useAppStore((s) => s.setImageryEnabled);
  const setPhotorealEnabled = useAppStore((s) => s.setPhotorealEnabled);
  const flightsEnabled = useFlightsStore((s) => s.flightsEnabled);
  const setFlightsEnabled = useFlightsStore((s) => s.setFlightsEnabled);
  const quakesEnabled = useQuakesStore((s) => s.quakesEnabled);
  const setQuakesEnabled = useQuakesStore((s) => s.setQuakesEnabled);
  const volcanoesEnabled = useVolcanoesStore((s) => s.volcanoesEnabled);
  const setVolcanoesEnabled = useVolcanoesStore((s) => s.setVolcanoesEnabled);
  const satellitesEnabled = useSatellitesStore((s) => s.satellitesEnabled);
  const setSatellitesEnabled = useSatellitesStore((s) => s.setSatellitesEnabled);
  const cablesEnabled = useCablesStore((s) => s.cablesEnabled);
  const setCablesEnabled = useCablesStore((s) => s.setCablesEnabled);
  const shipsEnabled = useShipsStore((s) => s.shipsEnabled);
  const setShipsEnabled = useShipsStore((s) => s.setShipsEnabled);
  const wildfiresEnabled = useWildfiresStore((s) => s.wildfiresEnabled);
  const setWildfiresEnabled = useWildfiresStore((s) => s.setWildfiresEnabled);
  const gpsJamEnabled = useGpsJamStore((s) => s.gpsJamEnabled);
  const setGpsJamEnabled = useGpsJamStore((s) => s.setGpsJamEnabled);
  const noFlyEnabled = useNoFlyStore((s) => s.enabled);
  const setNoFlyEnabled = useNoFlyStore((s) => s.setEnabled);
  const emergencySquawksEnabled = useEmergencySquawksStore((s) => s.enabled);
  const setEmergencySquawksEnabled = useEmergencySquawksStore((s) => s.setEnabled);
  const surveillanceEnabled = useSurveillanceStore((s) => s.enabled);
  const setSurveillanceEnabled = useSurveillanceStore((s) => s.setEnabled);
  const eventsEnabled = useEventsStore((s) => s.eventsEnabled);
  const setEventsEnabled = useEventsStore((s) => s.setEventsEnabled);
  const areaScanEnabled = useAreaScanStore((s) => s.areaScanEnabled);
  const setAreaScanEnabled = useAreaScanStore((s) => s.setAreaScanEnabled);
  const eonetEnabled = useEonetStore((s) => s.eonetEnabled);
  const setEonetEnabled = useEonetStore((s) => s.setEonetEnabled);
  const nwsEnabled = useNwsStore((s) => s.nwsEnabled);
  const setNwsEnabled = useNwsStore((s) => s.setNwsEnabled);
  const launchesEnabled = useLaunchesStore((s) => s.launchesEnabled);
  const setLaunchesEnabled = useLaunchesStore((s) => s.setLaunchesEnabled);
  const lightningEnabled = useLightningStore((s) => s.lightningEnabled);
  const setLightningEnabled = useLightningStore((s) => s.setLightningEnabled);
  const heatmapEnabled = useHeatmapStore((s) => s.heatmapEnabled);
  const setHeatmapEnabled = useHeatmapStore((s) => s.setHeatmapEnabled);
  // Expansion-section setters — used only by the reset handler. Their enabled
  // values are intentionally excluded from the top-level data-layer count.
  const setTectonicEnabled = useTectonicStore((s) => s.setTectonicEnabled);
  const setGibsEnabled = useGibsStore((s) => s.setGibsEnabled);
  const setAuroraEnabled = useAuroraStore((s) => s.setAuroraEnabled);

  // Additional layer enabled-states, read for the top-level active-layer count.
  // These layers default to off in their own stores and the global Reset wipes
  // their persisted prefs along with the rest, so they are not set here.
  const tectonicEnabled = useTectonicStore((s) => s.tectonicEnabled);
  const auroraEnabled = useAuroraStore((s) => s.auroraEnabled);
  const cyclonesEnabled = useCyclonesStore((s) => s.cyclonesEnabled);
  const sanctionsEnabled = useSanctionsStore((s) => s.enabled);
  const portsEnabled = usePortsStore((s) => s.portsEnabled);
  const militaryBasesEnabled = useMilitaryBasesStore((s) => s.militaryBasesEnabled);
  const powerPlantsEnabled = usePowerPlantsStore((s) => s.powerPlantsEnabled);
  const nuclearEnabled = useNuclearStore((s) => s.nuclearEnabled);
  const peeringDbEnabled = usePeeringDbStore((s) => s.peeringDbEnabled);
  const pipelinesEnabled = usePipelinesStore((s) => s.pipelinesEnabled);
  const airspaceEnabled = useAirspaceStore((s) => s.airspaceEnabled);
  const tfrEnabled = useTfrStore((s) => s.tfrEnabled);

  // Section collapse state. Every section defaults to collapsed on first load
  // (clean panel); persisted prefs are layered on top so toggles still stick.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(
    () => initialCollapsedState(LAYER_SECTIONS),
  );

  const toggleSection = useCallback((sectionId: string) => {
    setCollapsed((prev) => {
      const next = toggleCollapsed(prev, sectionId);
      saveCollapsedState(next);
      return next;
    });
  }, []);

  // Filter state
  const [filter, setFilter] = useState('');

  // Pure search pass: query + LAYER_DEFS → matching layer ids + sections. When
  // the query is blank `active` is false and `ids`/`sections` contain every
  // layer, so the panel renders in its normal collapsed-by-default state.
  const search = useMemo(() => searchLayers(filter, LAYER_DEFS), [filter]);
  const visibleLayers = search.ids;
  const isSearching = search.active;

  // While a search is active, force-expand every section that survives the
  // filter so matches are visible without a manual expand. The user's real
  // collapse prefs (`collapsed`) are never mutated here, so clearing the query
  // restores them automatically.
  const effectiveCollapsed: Record<string, boolean> = isSearching ? {} : collapsed;

  // Two-step confirmation for the destructive "Reset Layers" action (I1):
  // the first click arms it, a second click within 3s commits, otherwise it
  // auto-cancels so a single misclick can never wipe configured layer state.
  const [confirmingReset, setConfirmingReset] = useState(false);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    },
    [],
  );

  function performReset() {
    localStorage.removeItem('omniscope-layer-prefs');
    localStorage.removeItem('omniscope-display-prefs');
    localStorage.removeItem('omniscope-flights-prefs');
    localStorage.removeItem('omniscope-quakes-prefs');
    localStorage.removeItem('omniscope-volcanoes-prefs');
    localStorage.removeItem('omniscope-satellites-prefs');
    localStorage.removeItem('omniscope-cables-prefs');
    localStorage.removeItem('omniscope-ships-prefs');
    localStorage.removeItem('omniscope-wildfires-prefs');
    localStorage.removeItem('omniscope-gpsjam-prefs');
    localStorage.removeItem('omniscope-nofly-prefs');
    localStorage.removeItem('omniscope-emergency-squawks-prefs');
    localStorage.removeItem('omniscope-surveillance-aircraft-prefs');
    localStorage.removeItem('omniscope-events-prefs');
    localStorage.removeItem('omniscope-area-scan-prefs');
    localStorage.removeItem('omniscope-eonet-prefs');
    localStorage.removeItem('omniscope-nws-prefs');
    localStorage.removeItem('omniscope-launches-prefs');
    localStorage.removeItem('omniscope-lightning-prefs');
    localStorage.removeItem('omniscope-heatmap-prefs');
    localStorage.removeItem('omniscope-tectonic-prefs');
    localStorage.removeItem('omniscope-gibs-prefs');
    localStorage.removeItem('omniscope-aurora-prefs');
    localStorage.removeItem(COLLAPSED_KEY);
    setTerrainEnabled(true);
    setImageryEnabled(true);
    setPhotorealEnabled(false);
    setLightingEnabled(false);
    setFlightsEnabled(false);
    setQuakesEnabled(false);
    setVolcanoesEnabled(false);
    setSatellitesEnabled(false);
    setCablesEnabled(false);
    setShipsEnabled(false);
    setWildfiresEnabled(false);
    setGpsJamEnabled(false);
    setNoFlyEnabled(false);
    setEmergencySquawksEnabled(false);
    setSurveillanceEnabled(false);
    setEventsEnabled(false);
    setAreaScanEnabled(false);
    setEonetEnabled(false);
    setNwsEnabled(false);
    setLaunchesEnabled(false);
    setLightningEnabled(false);
    setHeatmapEnabled(false);
    setTectonicEnabled(false);
    setGibsEnabled(false);
    setAuroraEnabled(false);
    const { setBloomEnabled, setImageryGrading, setAtmosphereTint } = useDisplaySettingsStore.getState();
    setBloomEnabled(false);
    setImageryGrading('off');
    setAtmosphereTint(false);
    // Reset reproduces the clean first-load state: all sections collapsed
    // (COLLAPSED_KEY was just cleared above, so no persisted prefs remain).
    setCollapsed(initialCollapsedState(LAYER_SECTIONS, {}));
    setFilter('');
    const { setLayerOpacity } = useAppStore.getState();
    for (const id of ['terrain', 'imagery', 'photoreal', 'flights', 'satellites', 'quakes', 'cables', 'ships']) {
      setLayerOpacity(id, 1);
    }
  }

  function handleResetClick() {
    if (confirmingReset) {
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }
      setConfirmingReset(false);
      performReset();
      toast('Layers reset to defaults', 'success');
    } else {
      setConfirmingReset(true);
      resetTimerRef.current = setTimeout(() => {
        setConfirmingReset(false);
        resetTimerRef.current = null;
      }, 3000);
    }
  }

  // L6: the panel summary counts active intelligence/data layers, not globe
  // rendering settings — so the entire Basemap & Globe domain (terrain, imagery,
  // lighting, place labels, photoreal, GIBS, and the bloom/atmosphere/grading
  // visual effects) is deliberately excluded from both numerator and
  // denominator so the ratio reflects active overlays rather than render config.
  const totalLayers = LAYER_DEFS.filter((l) => !l.placeholder && l.section !== 'basemap').length;
  const activeCount = [
    // Aviation
    flightsEnabled,
    emergencySquawksEnabled,
    surveillanceEnabled,
    noFlyEnabled,
    airspaceEnabled,
    tfrEnabled,
    // Maritime
    shipsEnabled,
    sanctionsEnabled,
    portsEnabled,
    cablesEnabled,
    // Space
    satellitesEnabled,
    launchesEnabled,
    auroraEnabled,
    // Geophysical
    quakesEnabled,
    volcanoesEnabled,
    tectonicEnabled,
    // Weather & Climate
    cyclonesEnabled,
    lightningEnabled,
    nwsEnabled,
    wildfiresEnabled,
    eonetEnabled,
    // Infrastructure
    powerPlantsEnabled,
    nuclearEnabled,
    militaryBasesEnabled,
    pipelinesEnabled,
    peeringDbEnabled,
    // News & Media
    eventsEnabled,
    // Events & Intel
    gpsJamEnabled,
    // Analysis Tools
    areaScanEnabled,
    heatmapEnabled,
  ].filter(Boolean).length;

  const sectionHasVisibleLayers = (section: string) => search.sections.has(section);

  if (!hasCesiumToken) {
    return (
      <div className="flex flex-1 items-center justify-center px-4">
        <p className="text-center font-mono text-xs text-[--text-muted]">
          Token required for layers
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col overflow-hidden">
      {/* Panel header */}
      <div className="flex items-center justify-between border-b border-[--border-subtle] px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs font-semibold uppercase tracking-[0.2em] text-[--text-muted]">
            Layers
          </span>
          <span className="font-mono text-[10px] text-[--accent-amber]">
            · {activeCount} of {totalLayers} active
          </span>
        </div>
      </div>

      {/* Type-to-filter search bar */}
      <LayerSearchBar
        value={filter}
        onChange={setFilter}
        resultCount={isSearching ? visibleLayers.size : 0}
        resultsId="layer-panel-list"
      />

      {/* Scrollable layer list — space-y-4 separates each collapsible section so
          headers visibly breathe apart instead of jamming against the previous
          section's last card (16 px gap between section blocks). */}
      <div
        id="layer-panel-list"
        className="flex-1 space-y-4 overflow-y-auto [scrollbar-width:thin] [scrollbar-color:var(--accent-amber)_transparent]"
      >
        {/* No-match empty state — only while filtering and nothing survives. */}
        {isSearching && visibleLayers.size === 0 && (
          <p className="px-4 py-8 text-center font-mono text-xs text-[--text-muted]">
            No layers match “{filter.trim()}”
          </p>
        )}
        {sectionHasVisibleLayers('basemap') && (
          <BasemapSection
            collapsed={!!effectiveCollapsed['basemap']}
            onToggle={() => toggleSection('basemap')}
            visibleLayers={visibleLayers}
            searching={isSearching}
          />
        )}
        {sectionHasVisibleLayers('aviation') && (
          <AviationSection
            collapsed={!!effectiveCollapsed['aviation']}
            onToggle={() => toggleSection('aviation')}
            visibleLayers={visibleLayers}
          />
        )}
        {sectionHasVisibleLayers('maritime') && (
          <MaritimeSection
            collapsed={!!effectiveCollapsed['maritime']}
            onToggle={() => toggleSection('maritime')}
            visibleLayers={visibleLayers}
          />
        )}
        {sectionHasVisibleLayers('space') && (
          <SpaceSection
            collapsed={!!effectiveCollapsed['space']}
            onToggle={() => toggleSection('space')}
            visibleLayers={visibleLayers}
          />
        )}
        {sectionHasVisibleLayers('geophysical') && (
          <GeophysicalSection
            collapsed={!!effectiveCollapsed['geophysical']}
            onToggle={() => toggleSection('geophysical')}
            visibleLayers={visibleLayers}
          />
        )}
        {sectionHasVisibleLayers('weather') && (
          <WeatherSection
            collapsed={!!effectiveCollapsed['weather']}
            onToggle={() => toggleSection('weather')}
            visibleLayers={visibleLayers}
          />
        )}
        {sectionHasVisibleLayers('infrastructure') && (
          <InfrastructureSection
            collapsed={!!effectiveCollapsed['infrastructure']}
            onToggle={() => toggleSection('infrastructure')}
            visibleLayers={visibleLayers}
          />
        )}
        {/* News & Media uses the same visible-layer guard as every other
            section. It holds the GDELT-backed events layer today and is built to
            grow with live news sources; if it ever has zero layers it renders
            nothing (no "0 of 0" placeholder) until news layers land. */}
        {sectionHasVisibleLayers('news') && (
          <NewsMediaSection
            collapsed={!!effectiveCollapsed['news']}
            onToggle={() => toggleSection('news')}
            visibleLayers={visibleLayers}
          />
        )}
        {sectionHasVisibleLayers('intel') && (
          <EventsIntelSection
            collapsed={!!effectiveCollapsed['intel']}
            onToggle={() => toggleSection('intel')}
            visibleLayers={visibleLayers}
          />
        )}
        {sectionHasVisibleLayers('analysis') && (
          <AnalysisSection
            collapsed={!!effectiveCollapsed['analysis']}
            onToggle={() => toggleSection('analysis')}
            visibleLayers={visibleLayers}
          />
        )}
      </div>

      {/* Reset layers — fixed at bottom; two-step confirm guards the destructive action */}
      <div className="border-t border-[--border-subtle] px-4 py-3">
        <button
          onClick={handleResetClick}
          aria-label={confirmingReset ? 'Confirm reset of all layers to defaults' : 'Reset all layers to defaults'}
          className={cn(
            'flex w-full items-center justify-center gap-2 rounded px-3 py-2 font-mono text-[10px] uppercase tracking-widest transition-colors',
            confirmingReset
              ? 'border border-[--accent-amber]/50 bg-[--accent-amber]/10 text-[--accent-amber]'
              : 'border border-transparent text-[--text-muted]/50 hover:text-[--accent-amber]',
          )}
        >
          <RotateCcw size={10} />
          {confirmingReset ? 'Confirm Reset?' : 'Reset Layers'}
        </button>
      </div>

      {/* Dev-only env diagnostic — hidden in production builds */}
      {import.meta.env.DEV && (
        <div className="border-t border-[--border-subtle] px-4 py-2 font-mono text-[10px] uppercase tracking-widest text-[--text-muted]/40">
          ENV: FIRMS={hasFirmsApiKey() ? '✓' : '✗'} AIS={hasAisStreamKey() ? '✓' : '✗'} CESIUM={hasCesiumToken ? '✓' : '✗'}
        </div>
      )}
    </div>
  );
}
