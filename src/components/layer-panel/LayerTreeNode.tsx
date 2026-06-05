import type { ComponentType } from 'react';
import { childLayerIds } from './layer-defs';
import { FlightControls } from './FlightControls';
import { QuakeControls } from './QuakeControls';
import { VolcanoControls } from './VolcanoControls';
import { SatelliteControls } from './SatelliteControls';
import { ShipControls } from './ShipControls';
import { WildfireControls } from './WildfireControls';
import { EventControls } from './EventControls';
import { AreaScanControls } from './AreaScanControls';
import { EonetControls } from './EonetControls';
import { NwsControls } from './NwsControls';
import { LaunchControls } from './LaunchControls';
import { LightningControls } from './LightningControls';
import { HeatmapControls } from './HeatmapControls';
import { CycloneControls } from './CycloneControls';
import { EmergencySquawksControls } from './EmergencySquawksControls';
import { SurveillanceControls } from './SurveillanceControls';
import { SanctionsControls } from './SanctionsControls';
import { CablesControls } from './CablesControls';
import { PortsControls } from './PortsControls';
import { MilitaryBasesControls } from './MilitaryBasesControls';
import { PowerPlantsControls } from './PowerPlantsControls';
import { NuclearControls } from './NuclearControls';
import { PeeringDbControls } from './PeeringDbControls';
import { PipelinesControls } from './PipelinesControls';
import { NoFlyControls } from './NoFlyControls';
import { GpsJamControls } from './GpsJamControls';
import { AirspaceControls } from './AirspaceControls';
import { TfrControls } from './TfrControls';
import { AirportsControls } from './AirportsControls';
import { TectonicControls } from './TectonicControls';
import { GibsControls } from './GibsControls';
import { AuroraControls } from './AuroraControls';

/**
 * Registry mapping a layer id to the self-contained control component that
 * renders its row (toggle, badge, and expanded sub-controls).
 *
 * This is the bridge between the declarative {@link LAYER_DEFS} tree model and
 * the concrete bespoke control components. The recursive {@link LayerTreeNode}
 * looks each layer up here, so adding a layer to the tree is purely a matter of
 * (1) declaring it in `layer-defs.ts` and (2) registering its component here —
 * no per-section markup duplication.
 *
 * Terrain & Display layers are intentionally absent: they are simple
 * declarative `LayerRow`s rendered inline by their sections and have no derived
 * children, so routing them through the registry would add indirection without
 * benefit.
 */
export const LAYER_COMPONENTS: Record<string, ComponentType> = {
  flights: FlightControls,
  'emergency-squawks': EmergencySquawksControls,
  'surveillance-aircraft': SurveillanceControls,
  earthquakes: QuakeControls,
  volcanoes: VolcanoControls,
  satellites: SatelliteControls,
  ships: ShipControls,
  'sanctioned-vessels': SanctionsControls,
  wildfires: WildfireControls,
  events: EventControls,
  'area-scan': AreaScanControls,
  eonet: EonetControls,
  'nws-alerts': NwsControls,
  cyclones: CycloneControls,
  launches: LaunchControls,
  lightning: LightningControls,
  'traffic-heatmap': HeatmapControls,
  'submarine-cables': CablesControls,
  seaports: PortsControls,
  'military-bases': MilitaryBasesControls,
  'power-plants': PowerPlantsControls,
  'nuclear-plants': NuclearControls,
  'internet-infrastructure': PeeringDbControls,
  pipelines: PipelinesControls,
  'no-fly-zones': NoFlyControls,
  'restricted-airspace': AirspaceControls,
  tfr: TfrControls,
  airports: AirportsControls,
  'gps-jamming': GpsJamControls,
  'tectonic-plates': TectonicControls,
  'gibs-imagery': GibsControls,
  'aurora-oval': AuroraControls,
};

interface LayerTreeNodeProps {
  /** Layer id to render — must exist in {@link LAYER_COMPONENTS}. */
  layerId: string;
  /** Current search-filter result set; a node renders only if it (or one of its
   *  descendants) is in this set. */
  visibleLayers: Set<string>;
  /** Nesting depth (0 = section root). Used to gate the indentation guide. */
  depth?: number;
}

/**
 * Renders a single layer row and — recursively — any derived child layers
 * nested beneath it.
 *
 * Children are wrapped in an indentation guide (a left-aligned vertical
 * connector "spine" plus left padding) so the panel reads as a file-tree style
 * hierarchy. A node is skipped entirely when neither it nor any visible child
 * matches the active search filter, so filtering never leaves empty parents.
 */
export function LayerTreeNode({ layerId, visibleLayers, depth = 0 }: LayerTreeNodeProps) {
  const Control = LAYER_COMPONENTS[layerId];
  const selfVisible = visibleLayers.has(layerId);
  const visibleChildren = childLayerIds(layerId).filter((id) => visibleLayers.has(id));

  // Nothing to show: this layer is filtered out and has no visible descendants.
  if (!selfVisible && visibleChildren.length === 0) return null;

  return (
    <>
      {selfVisible && Control ? <Control /> : null}
      {visibleChildren.length > 0 && (
        <div
          className="relative ml-[22px] space-y-2 border-l border-[--border-subtle] pl-2"
          role="group"
          aria-label={`${layerId} sub-layers`}
        >
          {visibleChildren.map((childId) => (
            <LayerTreeNode
              key={childId}
              layerId={childId}
              visibleLayers={visibleLayers}
              depth={depth + 1}
            />
          ))}
        </div>
      )}
    </>
  );
}
