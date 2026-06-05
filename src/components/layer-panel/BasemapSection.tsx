import { Globe, Gauge, Boxes } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/store/useAppStore';
import { useDisplaySettingsStore, type ImageryGrading } from '@/store/useDisplaySettingsStore';
import { useClusterStore } from '@/store/useClusterStore';
import { useGibsStore } from '@/store/useGibsStore';
import { RENDER_QUALITY_PRESETS, type RenderQuality } from '@/lib/cesium';
import type { SpeedUnit } from '@/lib/units';
import { LayerOpacitySlider } from '@/components/LayerOpacitySlider';
import {
  CollapsibleSection,
  LayerRow,
  LayerInfoTooltip,
  LayerControlShell,
} from './shared';
import { LayerTreeNode } from './LayerTreeNode';
import { LAYER_DEFS, sectionTotal } from './layer-defs';

// Pull icon refs from the canonical registry so they stay in sync automatically.
const iconFor = (id: string) => LAYER_DEFS.find((l) => l.id === id)?.icon;

// ─── Segmented control for imagery grading level ─────────────────────────────

const GRADING_OPTIONS: { value: Exclude<ImageryGrading, 'off'>; label: string }[] = [
  { value: 'subtle', label: 'Subtle' },
  { value: 'strong', label: 'Strong' },
];

interface GradingPickerProps {
  value: ImageryGrading;
  onChange: (grading: ImageryGrading) => void;
}

function GradingPicker({ value, onChange }: GradingPickerProps) {
  return (
    <div className="flex" role="group" aria-label="Imagery grading level">
      {GRADING_OPTIONS.map((opt, i) => (
        <button
          key={opt.value}
          type="button"
          onClick={() => onChange(opt.value)}
          aria-pressed={value === opt.value}
          className={cn(
            'flex-1 border border-[--border-subtle] py-1.5 font-mono text-[10px] uppercase tracking-widest transition-colors',
            i === 0 ? 'rounded-l' : 'rounded-r -ml-px',
            value === opt.value
              ? 'border-[--accent-amber]/60 bg-[--accent-amber]/15 text-[--accent-amber]'
              : 'bg-[--bg-panel] text-[--text-muted] hover:text-[--accent-amber]',
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

// ─── Segmented control for speed display unit ────────────────────────────────

const SPEED_UNIT_OPTIONS: { value: SpeedUnit; label: string }[] = [
  { value: 'kmh', label: 'km/h' },
  { value: 'knots', label: 'kn' },
];

interface SpeedUnitPickerProps {
  value: SpeedUnit;
  onChange: (unit: SpeedUnit) => void;
}

function SpeedUnitPicker({ value, onChange }: SpeedUnitPickerProps) {
  return (
    <div className="flex items-center justify-between py-2.5">
      <span className="font-mono text-xs text-[--text-muted]">Speed units</span>
      <div className="flex" role="group" aria-label="Speed unit preference">
        {SPEED_UNIT_OPTIONS.map((opt, i) => (
          <button
            key={opt.value}
            type="button"
            onClick={() => onChange(opt.value)}
            aria-pressed={value === opt.value}
            className={cn(
              'border border-[--border-subtle] px-3 py-1 font-mono text-[10px] uppercase tracking-widest transition-colors',
              i === 0 ? 'rounded-l' : 'rounded-r -ml-px',
              value === opt.value
                ? 'border-[--accent-amber]/60 bg-[--accent-amber]/15 text-[--accent-amber]'
                : 'bg-[--bg-panel] text-[--text-muted] hover:text-[--accent-amber]',
            )}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}

// ─── Segmented control for GPU render quality ────────────────────────────────

interface RenderQualityPickerProps {
  value: RenderQuality;
  onChange: (quality: RenderQuality) => void;
}

function RenderQualityPicker({ value, onChange }: RenderQualityPickerProps) {
  return (
    <div>
      <div className="mb-2 flex items-center gap-2">
        <Gauge size={14} aria-hidden="true" className="shrink-0 text-[--text-muted]" />
        <span className="font-mono text-xs text-[--text-muted]">Render quality</span>
        <LayerInfoTooltip
          label="Render quality"
          tooltip="GPU detail level. 'Performance' disables MSAA and renders at native resolution for the smoothest frame rate on weak GPUs. 'Balanced' (default) uses 2× MSAA capped at 1.5× resolution. 'Quality' uses 4× MSAA at full HiDPI for the crispest image. All modes briefly drop to low detail while you pan/zoom, then sharpen once the view settles."
        />
      </div>
      <div className="flex" role="group" aria-label="Render quality preset">
        {RENDER_QUALITY_PRESETS.map((opt, i) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => onChange(opt.id)}
            aria-pressed={value === opt.id}
            title={opt.description}
            className={cn(
              'flex-1 border border-[--border-subtle] py-1.5 font-mono text-[10px] uppercase tracking-wider transition-colors',
              i === 0 ? 'rounded-l' : '-ml-px',
              i === RENDER_QUALITY_PRESETS.length - 1 && 'rounded-r',
              value === opt.id
                ? 'border-[--accent-amber]/60 bg-[--accent-amber]/15 text-[--accent-amber]'
                : 'bg-[--bg-panel] text-[--text-muted] hover:text-[--accent-amber]',
            )}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}

// ─── BasemapSection ───────────────────────────────────────────────────────────

interface BasemapSectionProps {
  collapsed: boolean;
  onToggle: () => void;
  visibleLayers: Set<string>;
  /**
   * True while the LayerPanel's type-to-filter search is active. When set, the
   * non-layer global settings rows (Load All, Cluster, Render Quality, Speed
   * units) are hidden so a filtered view shows only matching *layers*.
   */
  searching?: boolean;
}

/**
 * "BASEMAP & GLOBE" collapsible section — the unified globe-rendering domain.
 *
 * Merges what were three separate sections (Terrain & Visuals, Display, and the
 * GIBS imagery overlay) into one taxonomy domain covering everything that
 * shapes how the globe itself is drawn: terrain elevation, lighting, base
 * imagery (Bing + NASA GIBS), place labels, photoreal 3D tiles, and the
 * post-processing visual enhancements (bloom, atmosphere tint, imagery
 * grading). It also houses the global rendering preferences — load-all,
 * clustering, GPU render quality, and speed units — which are settings rather
 * than toggleable layers and so are excluded from the active/total count.
 */
export function BasemapSection({ collapsed, onToggle, visibleLayers, searching = false }: BasemapSectionProps) {
  // Terrain & base-imagery layers (useAppStore)
  const terrainEnabled = useAppStore((s) => s.terrainEnabled);
  const setTerrainEnabled = useAppStore((s) => s.setTerrainEnabled);
  const lightingEnabled = useAppStore((s) => s.lightingEnabled);
  const setLightingEnabled = useAppStore((s) => s.setLightingEnabled);
  const imageryEnabled = useAppStore((s) => s.imageryEnabled);
  const setImageryEnabled = useAppStore((s) => s.setImageryEnabled);
  const photorealEnabled = useAppStore((s) => s.photorealEnabled);
  const photorealLoading = useAppStore((s) => s.photorealLoading);
  const setPhotorealEnabled = useAppStore((s) => s.setPhotorealEnabled);
  const showPlaceLabels = useAppStore((s) => s.showPlaceLabels);
  const setShowPlaceLabels = useAppStore((s) => s.setShowPlaceLabels);

  // Visual-enhancement layers + global render prefs (useDisplaySettingsStore)
  const bloomEnabled = useDisplaySettingsStore((s) => s.bloomEnabled);
  const setBloomEnabled = useDisplaySettingsStore((s) => s.setBloomEnabled);
  const imageryGrading = useDisplaySettingsStore((s) => s.imageryGrading);
  const setImageryGrading = useDisplaySettingsStore((s) => s.setImageryGrading);
  const atmosphereTint = useDisplaySettingsStore((s) => s.atmosphereTint);
  const setAtmosphereTint = useDisplaySettingsStore((s) => s.setAtmosphereTint);
  const speedUnit = useDisplaySettingsStore((s) => s.speedUnit);
  const setSpeedUnit = useDisplaySettingsStore((s) => s.setSpeedUnit);
  const loadAllGlobally = useDisplaySettingsStore((s) => s.loadAllGlobally);
  const setLoadAllGlobally = useDisplaySettingsStore((s) => s.setLoadAllGlobally);
  const renderQuality = useDisplaySettingsStore((s) => s.renderQuality);
  const setRenderQuality = useDisplaySettingsStore((s) => s.setRenderQuality);
  const clusteringEnabled = useClusterStore((s) => s.clusteringEnabled);
  const setClusteringEnabled = useClusterStore((s) => s.setClusteringEnabled);

  // GIBS imagery overlay enabled flag — for the active-count badge only; the
  // row itself renders through the recursive LayerTreeNode (GibsControls).
  const gibsEnabled = useGibsStore((s) => s.gibsEnabled);

  const activeCount = [
    terrainEnabled,
    lightingEnabled,
    imageryEnabled,
    gibsEnabled,
    showPlaceLabels,
    photorealEnabled,
    bloomEnabled,
    atmosphereTint,
    imageryGrading !== 'off',
  ].filter(Boolean).length;

  return (
    <CollapsibleSection
      id="basemap"
      title="Basemap & Globe"
      totalLayers={sectionTotal('basemap')}
      activeLayers={activeCount}
      collapsed={collapsed}
      onToggle={onToggle}
    >
      {visibleLayers.has('terrain') && (
        <LayerRow
          label="Terrain"
          sublabel={terrainEnabled ? 'Mountains and elevation' : 'Smooth ellipsoid'}
          enabled={terrainEnabled}
          onToggle={setTerrainEnabled}
          icon={iconFor('terrain')}
          tooltip="Renders mountains with real elevation data (Cesium World Terrain)."
        />
      )}
      {visibleLayers.has('lighting') && (
        <LayerRow
          label="Lighting"
          sublabel={lightingEnabled ? 'Day/night + terrain shadows' : 'Uniform daylight'}
          enabled={lightingEnabled}
          onToggle={setLightingEnabled}
          icon={iconFor('lighting')}
          tooltip="Shows day/night terminator and dramatic terrain shadows. May darken the globe."
        />
      )}
      {visibleLayers.has('imagery') && (
        <LayerRow
          label="Imagery"
          sublabel={imageryEnabled ? 'Bing Maps Aerial' : 'None (raw globe)'}
          enabled={imageryEnabled}
          onToggle={setImageryEnabled}
          icon={iconFor('imagery')}
          tooltip="Satellite photo imagery from Bing Maps."
        >
          <LayerOpacitySlider layerId="imagery" disabled={!imageryEnabled} />
        </LayerRow>
      )}
      {/* GIBS imagery overlay — rendered through the recursive tree (its own
          GibsControls component with product picker + opacity slider). */}
      <LayerTreeNode layerId="gibs-imagery" visibleLayers={visibleLayers} />
      {visibleLayers.has('place-labels') && (
        <LayerRow
          label="Place labels"
          sublabel={showPlaceLabels ? 'City / country names visible' : 'Labels hidden'}
          enabled={showPlaceLabels}
          onToggle={setShowPlaceLabels}
          icon={iconFor('place-labels')}
          tooltip="Show city, country, and region name labels on the aerial imagery. Requires imagery to be enabled."
        />
      )}
      {visibleLayers.has('photoreal') && (
        <LayerRow
          label="Photoreal 3D Tiles"
          sublabel="Premium 3D city models (Google)"
          enabled={photorealEnabled}
          loading={photorealLoading}
          onToggle={setPhotorealEnabled}
          icon={iconFor('photoreal')}
          quota
          tooltip="Photorealistic 3D city models from Google. Consumes Cesium Ion quota."
        >
          <LayerOpacitySlider layerId="photoreal" disabled={!photorealEnabled} />
        </LayerRow>
      )}
      {visibleLayers.has('bloom') && (
        <LayerRow
          label="Bloom"
          sublabel={bloomEnabled ? 'Glow on bright pixels' : 'No post-processing'}
          enabled={bloomEnabled}
          onToggle={setBloomEnabled}
          icon={iconFor('bloom')}
          tooltip="Adds a soft glow/halo around very bright pixels (sun disc, marker highlights). Disable if you see coloured specks in space when zoomed out."
        />
      )}
      {visibleLayers.has('atmosphere-tint') && (
        <LayerRow
          label="Atmosphere Tint"
          sublabel={atmosphereTint ? 'Cyan/teal limb + reduced fog' : 'Cesium default atmosphere'}
          enabled={atmosphereTint}
          onToggle={setAtmosphereTint}
          icon={iconFor('atmosphere-tint')}
          tooltip="Shifts the sky-atmosphere limb toward a cyan/teal palette and reduces fog density for a cleaner space view."
        />
      )}
      {visibleLayers.has('imagery-grading') && (
        <LayerRow
          label="Imagery Grading"
          sublabel={
            imageryGrading === 'off'
              ? 'True colour (no grading)'
              : imageryGrading === 'subtle'
                ? 'Subtle — slightly dimmed'
                : 'Strong — dark ops look'
          }
          enabled={imageryGrading !== 'off'}
          onToggle={(on) => setImageryGrading(on ? 'subtle' : 'off')}
          icon={iconFor('imagery-grading')}
          tooltip="Darken and desaturate the base imagery for an operational look. 'Subtle' dims slightly; 'Strong' applies the full dark-ops grade."
        >
          {imageryGrading !== 'off' && (
            <GradingPicker value={imageryGrading} onChange={setImageryGrading} />
          )}
        </LayerRow>
      )}
      {/* Global render/performance preferences (not toggleable layers, so not
          counted in activeLayers/totalLayers). Hidden while the panel search is
          active so a filtered view shows only matching layers. */}
      {!searching && (
        <>
          {/* Load-all-globally is a global performance preference, not a toggleable
              layer — rendered here but NOT counted in activeLayers/totalLayers. */}
          <LayerRow
            label="Load All Globally"
            sublabel={
              loadAllGlobally
                ? 'All flights & ships worldwide — may be slow'
                : 'Viewport only (recommended)'
            }
            enabled={loadAllGlobally}
            onToggle={setLoadAllGlobally}
            icon={Globe}
            tooltip="When ON, fetches and renders every flight and ship worldwide instead of only those in the current view. With tens of thousands of entities this can reduce the frame rate. When OFF (the default), only in-view entities are loaded and drawn for best performance."
          />
          {/* Marker clustering is a global rendering preference, not a toggleable
              layer — not counted in activeLayers/totalLayers. */}
          <LayerRow
            label="Cluster Markers"
            sublabel={
              clusteringEnabled
                ? 'Merge nearby flights & ships when zoomed out'
                : 'Always render individual markers'
            }
            enabled={clusteringEnabled}
            onToggle={setClusteringEnabled}
            icon={Boxes}
            tooltip="When ON (the default), nearby flights and ships are merged into a single count badge at low zoom, then split back into individual markers as you zoom in — dramatically reducing the number of billboards drawn at global view. The selected entity is always shown individually, and your type/speed filters apply before clustering. Click a cluster to zoom toward it. Satellites are never clustered."
          />
          {/* Render quality is a global GPU-cost preference, not a toggleable layer
              — not counted in activeLayers/totalLayers. Framed in the shared
              control-card so it reads consistently with the other unified controls. */}
          <LayerControlShell>
            <RenderQualityPicker value={renderQuality} onChange={setRenderQuality} />
          </LayerControlShell>
          {/* Speed unit is a global preference, not a toggleable layer — not counted in activeLayers. */}
          <div className="border-t border-[--border-subtle]/60 px-0">
            <SpeedUnitPicker value={speedUnit} onChange={setSpeedUnit} />
          </div>
        </>
      )}
    </CollapsibleSection>
  );
}
