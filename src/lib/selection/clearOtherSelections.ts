/**
 * Single-panel selection invariant helper.
 *
 * Omniscope enforces that AT MOST ONE inspector panel is open at a time: picking
 * an entity in any layer must clear the selection in EVERY other selectable
 * layer (otherwise two inspector panels overlap). Rather than hand-maintaining N
 * cross-clears in N inspector files (which drifts every time a layer is added —
 * exactly how the infra layers ended up not clearing each other), every inspector
 * calls {@link clearOtherSelections} with its own layer key.
 *
 * Stores are read lazily via `useXStore.getState()` so this module imports the
 * store singletons but never their React hooks at render time, and the stores do
 * NOT import this module — no circular dependency.
 *
 * NOTE: the Sanctions layer is intentionally absent — it is a highlight-only
 * layer with no per-entity selection setter, so there is nothing to clear.
 */

import { useFlightsStore } from '@/store/useFlightsStore';
import { useShipsStore } from '@/store/useShipsStore';
import { useQuakesStore } from '@/store/useQuakesStore';
import { useSatellitesStore } from '@/store/useSatellitesStore';
import { useVolcanoesStore } from '@/store/useVolcanoesStore';
import { useWildfiresStore } from '@/store/useWildfiresStore';
import { useGpsJamStore } from '@/store/useGpsJamStore';
import { useCablesStore } from '@/store/useCablesStore';
import { useNoFlyStore } from '@/store/useNoFlyStore';
import { useEventsStore } from '@/store/useEventsStore';
import { useEonetStore } from '@/store/useEonetStore';
import { useNwsStore } from '@/store/useNwsStore';
import { useLaunchesStore } from '@/store/useLaunchesStore';
import { useCyclonesStore } from '@/store/useCyclonesStore';
import { useAirspaceStore } from '@/store/useAirspaceStore';
import { useTfrStore } from '@/store/useTfrStore';
import { usePortsStore } from '@/store/usePortsStore';
import { useMilitaryBasesStore } from '@/store/useMilitaryBasesStore';
import { usePowerPlantsStore } from '@/store/usePowerPlantsStore';
import { useNuclearStore } from '@/store/useNuclearStore';
import { usePeeringDbStore } from '@/store/usePeeringDbStore';
import { usePipelinesStore } from '@/store/usePipelinesStore';
import { useAirportsStore } from '@/store/useAirportsStore';

/** Stable per-layer key an inspector passes to exclude its own store from the clear. */
export type SelectionLayerKey =
  | 'flights'
  | 'ships'
  | 'quakes'
  | 'satellites'
  | 'volcanoes'
  | 'wildfires'
  | 'gpsjam'
  | 'cables'
  | 'nofly'
  | 'events'
  | 'eonet'
  | 'nws'
  | 'launches'
  | 'cyclones'
  | 'airspace'
  | 'tfr'
  | 'ports'
  | 'military-bases'
  | 'power-plants'
  | 'nuclear'
  | 'peeringdb'
  | 'pipelines'
  | 'airports';

/**
 * Map of every selectable layer to a thunk that clears ITS selection (sets the
 * store's selected-entity field to `null`). All setters accept `null` safely.
 */
const SELECTION_CLEARERS: Record<SelectionLayerKey, () => void> = {
  flights:          () => useFlightsStore.getState().setSelectedAircraft(null),
  ships:            () => useShipsStore.getState().setSelectedMmsi(null),
  quakes:           () => useQuakesStore.getState().setSelectedQuake(null),
  satellites:       () => useSatellitesStore.getState().setSelectedSatellite(null),
  volcanoes:        () => useVolcanoesStore.getState().setSelectedVolcano(null),
  wildfires:        () => useWildfiresStore.getState().setSelectedFire(null),
  gpsjam:           () => useGpsJamStore.getState().setSelectedHex(null),
  cables:           () => useCablesStore.getState().setSelectedCable(null),
  nofly:            () => useNoFlyStore.getState().setSelectedZone(null),
  events:           () => useEventsStore.getState().setSelectedEventId(null),
  eonet:            () => useEonetStore.getState().setSelectedEventId(null),
  nws:              () => useNwsStore.getState().setSelectedAlertId(null),
  launches:         () => useLaunchesStore.getState().setSelectedLaunch(null),
  cyclones:         () => useCyclonesStore.getState().setSelectedStorm(null),
  airspace:         () => useAirspaceStore.getState().setSelectedId(null),
  tfr:              () => useTfrStore.getState().setSelectedId(null),
  ports:            () => usePortsStore.getState().setSelectedPortId(null),
  'military-bases': () => useMilitaryBasesStore.getState().setSelectedBaseId(null),
  'power-plants':   () => usePowerPlantsStore.getState().setSelectedPlantId(null),
  nuclear:          () => useNuclearStore.getState().setSelectedNuclearId(null),
  peeringdb:        () => usePeeringDbStore.getState().setSelectedFacilityId(null),
  pipelines:        () => usePipelinesStore.getState().setSelectedPipeline(null),
  airports:         () => useAirportsStore.getState().setSelectedAirportId(null),
};

/**
 * Clear the selection in every selectable layer except the one named by `except`.
 *
 * Call this from an inspector when its own selection becomes non-null, passing
 * the inspector's own {@link SelectionLayerKey} so it does not clear itself. Omit
 * `except` to clear ALL layers (e.g. an explicit "deselect everything" action).
 *
 * @param except - Layer key to preserve (the caller's own layer), or omitted to clear all.
 */
export function clearOtherSelections(except?: SelectionLayerKey): void {
  for (const key of Object.keys(SELECTION_CLEARERS) as SelectionLayerKey[]) {
    if (key === except) continue;
    SELECTION_CLEARERS[key]();
  }
}
