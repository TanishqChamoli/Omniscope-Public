/**
 * Tests for the single-panel selection invariant helper.
 *
 * `clearOtherSelections(except?)` must set the selected-entity field to `null`
 * on EVERY selectable layer store except the one named by `except`. These tests
 * drive every store directly (`setState` to seed, `getState` to read) and assert
 * the invariant holds for the all-clear case and for each layer key in turn.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { clearOtherSelections, type SelectionLayerKey } from '../clearOtherSelections';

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

/** Minimal structural view of a Zustand store for dynamic field probing. */
type LooseStore = {
  setState: (partial: Record<string, unknown>) => void;
  getState: () => Record<string, unknown>;
};

/** One probe per selectable layer: which store + selection field + a sample id. */
interface LayerProbe {
  key: SelectionLayerKey;
  store: LooseStore;
  field: string;
  sample: string | number;
}

const PROBES: LayerProbe[] = [
  { key: 'flights',        store: useFlightsStore        as unknown as LooseStore, field: 'selectedIcao24',     sample: 'abc123' },
  { key: 'ships',          store: useShipsStore          as unknown as LooseStore, field: 'selectedMmsi',       sample: '111222333' },
  { key: 'quakes',         store: useQuakesStore         as unknown as LooseStore, field: 'selectedQuakeId',    sample: 'us6000abcd' },
  { key: 'satellites',     store: useSatellitesStore     as unknown as LooseStore, field: 'selectedNoradId',    sample: 25544 },
  { key: 'volcanoes',      store: useVolcanoesStore      as unknown as LooseStore, field: 'selectedVolcanoId',  sample: 'volc-1' },
  { key: 'wildfires',      store: useWildfiresStore      as unknown as LooseStore, field: 'selectedFireIndex',  sample: 7 },
  { key: 'gpsjam',         store: useGpsJamStore         as unknown as LooseStore, field: 'selectedHexId',      sample: '8a2a1072b59ffff' },
  { key: 'cables',         store: useCablesStore         as unknown as LooseStore, field: 'selectedCableSlug',  sample: 'atlantic-crossing-1' },
  { key: 'nofly',          store: useNoFlyStore          as unknown as LooseStore, field: 'selectedZoneId',     sample: 'zone-1' },
  { key: 'events',         store: useEventsStore         as unknown as LooseStore, field: 'selectedEventId',    sample: 'evt-1' },
  { key: 'eonet',          store: useEonetStore          as unknown as LooseStore, field: 'selectedEventId',    sample: 'EONET_123' },
  { key: 'nws',            store: useNwsStore            as unknown as LooseStore, field: 'selectedAlertId',    sample: 'urn:oid:2.49.0.1.840.0.abc' },
  { key: 'launches',       store: useLaunchesStore       as unknown as LooseStore, field: 'selectedLaunchId',   sample: 'launch-1' },
  { key: 'cyclones',       store: useCyclonesStore       as unknown as LooseStore, field: 'selectedStormId',    sample: 'storm-1' },
  { key: 'airspace',       store: useAirspaceStore       as unknown as LooseStore, field: 'selectedId',         sample: 'asp-1' },
  { key: 'tfr',            store: useTfrStore            as unknown as LooseStore, field: 'selectedId',         sample: 'tfr-1' },
  { key: 'ports',          store: usePortsStore          as unknown as LooseStore, field: 'selectedPortId',     sample: 'port-1' },
  { key: 'military-bases', store: useMilitaryBasesStore  as unknown as LooseStore, field: 'selectedBaseId',     sample: 'base-1' },
  { key: 'power-plants',   store: usePowerPlantsStore    as unknown as LooseStore, field: 'selectedPlantId',    sample: 'plant-1' },
  { key: 'nuclear',        store: useNuclearStore        as unknown as LooseStore, field: 'selectedNuclearId',  sample: 'nuke-1' },
  { key: 'peeringdb',      store: usePeeringDbStore      as unknown as LooseStore, field: 'selectedFacilityId', sample: 'fac-1' },
];

function seed(p: LayerProbe): void {
  p.store.setState({ [p.field]: p.sample });
}
function read(p: LayerProbe): unknown {
  return p.store.getState()[p.field];
}
function seedAll(): void {
  for (const p of PROBES) seed(p);
}

beforeEach(() => {
  // Reset every probe's selection to null so each test starts clean.
  for (const p of PROBES) p.store.setState({ [p.field]: null });
});

describe('clearOtherSelections', () => {
  it('covers every selectable layer key exactly once', () => {
    const keys = PROBES.map((p) => p.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toHaveLength(21);
  });

  it('clears ALL layers when called with no argument', () => {
    seedAll();
    // Sanity: everything is non-null before the clear.
    for (const p of PROBES) expect(read(p)).not.toBeNull();

    clearOtherSelections();

    for (const p of PROBES) expect(read(p)).toBeNull();
  });

  it('preserves only the excepted layer and clears all others', () => {
    seedAll();

    clearOtherSelections('flights');

    expect(read(PROBES[0]!)).toBe('abc123'); // flights preserved
    for (const p of PROBES.slice(1)) expect(read(p)).toBeNull();
  });

  // The strongest assertion: for EVERY layer key, excepting that key must keep
  // exactly that one selection and null out the other eighteen.
  for (const target of PROBES) {
    it(`keeps only "${target.key}" when excepting it`, () => {
      seedAll();

      clearOtherSelections(target.key);

      for (const p of PROBES) {
        if (p.key === target.key) {
          expect(read(p)).toBe(p.sample);
        } else {
          expect(read(p)).toBeNull();
        }
      }
    });
  }

  it('is a no-op-safe call when nothing is selected', () => {
    // All null from beforeEach; calling must not throw and must leave all null.
    expect(() => clearOtherSelections('ports')).not.toThrow();
    for (const p of PROBES) expect(read(p)).toBeNull();
  });
});
