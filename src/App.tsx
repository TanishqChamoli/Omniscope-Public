import './styles/globals.css';
import { Globe } from '@/components/Globe';
import { HudShell } from '@/components/HudShell';
import {
  InspectorPanel,
  SatelliteInspector,
  AreaScanPanel,
  QuakeInspector,
  GpsJamInspector,
  VolcanoInspector,
  WildfireInspector,
  NoFlyInspector,
  AirspaceInspector,
  TfrInspector,
  ShipInspector,
  CableInspector,
  PortsInspector,
  AirportInspector,
  MilitaryBasesInspector,
  PowerPlantsInspector,
  NuclearInspector,
  PeeringDbInspector,
  PipelineInspector,
  EventInspector,
  LaunchInspector,
  CycloneInspector,
  EonetInspector,
  NwsInspector,
} from '@/components/lazyPanels';
import { LoadingSplash } from '@/components/LoadingSplash';
import { CameraPalette } from '@/components/camera/CameraPalette';
import { CommandPalette } from '@/components/CommandPalette';
import { SearchBox } from '@/components/search';
import { KeyboardShortcutsOverlay } from '@/components/KeyboardShortcutsOverlay';
import { Toaster } from '@/components/Toaster';
import { FirstRunHint } from '@/components/FirstRunHint';
import { Legend } from '@/components/Legend';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useGlobalKeyboard } from '@/hooks/useGlobalKeyboard';
import { useUrlState } from '@/hooks/useUrlState';
import { useFlightsPolling } from '@/lib/flights/usePolling';
import { useSatellitePropagator } from '@/lib/satellites/usePropagator';
import { useQuakePolling } from '@/lib/quakes/usePolling';
import { useVolcanoPolling } from '@/lib/volcanoes/usePolling';
import { useWildfirePolling } from '@/lib/wildfires/usePolling';
import { useGpsJamPolling } from '@/lib/gpsjam/usePolling';
import { useEventsPolling } from '@/lib/events/usePolling';
import { useEonetPolling } from '@/lib/eonet/usePolling';
import { useNwsPolling } from '@/lib/nws/usePolling';
import { useLaunchesPolling } from '@/lib/launches/usePolling';
import { useLightningPolling } from '@/lib/lightning/usePolling';
import { useCyclonesPolling } from '@/lib/cyclones/usePolling';
import { useAuroraPolling } from '@/lib/aurora/usePolling';
import { useTfrPolling } from '@/lib/tfr';

export default function App() {
  useFlightsPolling();
  useSatellitePropagator();
  useQuakePolling();
  useVolcanoPolling();
  useWildfirePolling();
  useGpsJamPolling();
  useEventsPolling();
  useEonetPolling();
  useNwsPolling();
  useLaunchesPolling();
  useLightningPolling();
  useCyclonesPolling();
  useAuroraPolling();
  useTfrPolling();
  useGlobalKeyboard();
  useUrlState();

  return (
    <TooltipProvider>
      <div className="relative h-screen w-screen overflow-hidden bg-[--bg-base]">
        <Globe />
        <HudShell />
        <InspectorPanel />
        <SatelliteInspector />
        <AreaScanPanel />
        <QuakeInspector />
        <GpsJamInspector />
        <VolcanoInspector />
        <WildfireInspector />
        <NoFlyInspector />
        <AirspaceInspector />
        <TfrInspector />
        <ShipInspector />
        <CableInspector />
        <PortsInspector />
        <AirportInspector />
        <MilitaryBasesInspector />
        <PowerPlantsInspector />
        <NuclearInspector />
        <PeeringDbInspector />
        <PipelineInspector />
        <EventInspector />
        <LaunchInspector />
        <CycloneInspector />
        <EonetInspector />
        <NwsInspector />
        <CameraPalette />
        <CommandPalette />
        <SearchBox />
        <KeyboardShortcutsOverlay />
        <Toaster />
        <LoadingSplash />
        <FirstRunHint />
        <Legend />
      </div>
    </TooltipProvider>
  );
}
