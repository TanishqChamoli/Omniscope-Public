import { lazy, Suspense, type ComponentType } from 'react';

/**
 * Lazy-loaded overlay panels, inspectors, and playback chrome.
 *
 * Each of these components only renders meaningful UI in a specific mode —
 * when an entity is selected, while an area scan is active (
 * {@link AreaScanPanel}), or while playback mode is engaged (
 * {@link PlaybackHUD}, {@link PlaybackBanner}). They are otherwise idle (render
 * `null`), so their code is split into separate chunks via `React.lazy` and
 * excluded from the initial entry chunk — shrinking time-to-interactive for the
 * globe.
 *
 * Each export is wrapped in its own `<Suspense fallback={null}>` boundary so a
 * still-loading panel never blocks its siblings (e.g. a restored flight
 * selection can populate the InspectorPanel as soon as its chunk arrives,
 * independent of the other panels). Drop-in compatible with the previous
 * static imports: callers mount them with no props, exactly as before.
 *
 * NOTE: {@link PlaybackModeToggle} is intentionally NOT lazy-loaded — it is
 * always-visible HUD chrome (the LIVE | PLAYBACK switch), so deferring it would
 * make it pop in after first paint.
 */

function lazyPanel(
  loader: () => Promise<{ default: ComponentType }>,
): ComponentType {
  const Inner = lazy(loader);
  return function LazyPanel() {
    return (
      <Suspense fallback={null}>
        <Inner />
      </Suspense>
    );
  };
}

export const InspectorPanel = lazyPanel(() =>
  import('@/components/inspector/InspectorPanel').then((m) => ({ default: m.InspectorPanel })),
);

export const SatelliteInspector = lazyPanel(() =>
  import('@/components/satellites/SatelliteInspector').then((m) => ({ default: m.SatelliteInspector })),
);

export const AreaScanPanel = lazyPanel(() =>
  import('@/components/area-scan/AreaScanPanel').then((m) => ({ default: m.AreaScanPanel })),
);

export const QuakeInspector = lazyPanel(() =>
  import('@/components/quakes/QuakeInspector').then((m) => ({ default: m.QuakeInspector })),
);

export const GpsJamInspector = lazyPanel(() =>
  import('@/components/gpsjam/GpsJamInspector').then((m) => ({ default: m.GpsJamInspector })),
);

export const VolcanoInspector = lazyPanel(() =>
  import('@/components/volcanoes/VolcanoInspector').then((m) => ({ default: m.VolcanoInspector })),
);

export const WildfireInspector = lazyPanel(() =>
  import('@/components/wildfires/WildfireInspector').then((m) => ({ default: m.WildfireInspector })),
);

export const NoFlyInspector = lazyPanel(() =>
  import('@/components/nofly/NoFlyInspector').then((m) => ({ default: m.NoFlyInspector })),
);

export const AirspaceInspector = lazyPanel(() =>
  import('@/components/airspace/AirspaceInspector').then((m) => ({
    default: m.AirspaceInspector,
  })),
);

export const TfrInspector = lazyPanel(() =>
  import('@/components/tfr/TfrInspector').then((m) => ({ default: m.TfrInspector })),
);

export const AirportInspector = lazyPanel(() =>
  import('@/components/airports/AirportInspector').then((m) => ({ default: m.AirportInspector })),
);

export const ShipInspector = lazyPanel(() =>
  import('@/components/ships/ShipInspector').then((m) => ({ default: m.ShipInspector })),
);

export const CableInspector = lazyPanel(() =>
  import('@/components/cables/CableInspector').then((m) => ({ default: m.CableInspector })),
);

export const PortsInspector = lazyPanel(() =>
  import('@/components/ports/PortsInspector').then((m) => ({ default: m.PortsInspector })),
);

export const MilitaryBasesInspector = lazyPanel(() =>
  import('@/components/military-bases/MilitaryBasesInspector').then((m) => ({
    default: m.MilitaryBasesInspector,
  })),
);

export const PowerPlantsInspector = lazyPanel(() =>
  import('@/components/power-plants/PowerPlantsInspector').then((m) => ({
    default: m.PowerPlantsInspector,
  })),
);

export const NuclearInspector = lazyPanel(() =>
  import('@/components/power-plants/NuclearInspector').then((m) => ({
    default: m.NuclearInspector,
  })),
);

export const PeeringDbInspector = lazyPanel(() =>
  import('@/components/peeringdb/PeeringDbInspector').then((m) => ({
    default: m.PeeringDbInspector,
  })),
);

export const PipelineInspector = lazyPanel(() =>
  import('@/components/pipelines/PipelineInspector').then((m) => ({
    default: m.PipelineInspector,
  })),
);

export const EventInspector = lazyPanel(() =>
  import('@/components/events/EventInspector').then((m) => ({ default: m.EventInspector })),
);

export const LaunchInspector = lazyPanel(() =>
  import('@/components/launches/LaunchInspector').then((m) => ({ default: m.LaunchInspector })),
);

export const CycloneInspector = lazyPanel(() =>
  import('@/components/cyclones/CycloneInspector').then((m) => ({ default: m.CycloneInspector })),
);

export const EonetInspector = lazyPanel(() =>
  import('@/components/eonet/EonetInspector').then((m) => ({ default: m.EonetInspector })),
);

export const NwsInspector = lazyPanel(() =>
  import('@/components/nws/NwsInspector').then((m) => ({ default: m.NwsInspector })),
);

// --- Playback chrome (only mounts UI while playback mode is engaged) ---

export const PlaybackHUD = lazyPanel(() =>
  import('@/components/playback/PlaybackHUD').then((m) => ({ default: m.PlaybackHUD })),
);

export const PlaybackBanner = lazyPanel(() =>
  import('@/components/playback/PlaybackBanner').then((m) => ({ default: m.PlaybackBanner })),
);
