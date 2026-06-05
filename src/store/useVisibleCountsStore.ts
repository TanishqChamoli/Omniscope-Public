/**
 * useVisibleCountsStore — Tracks how many entities each layer is actually
 * rendering after its active filters have been applied.
 *
 * Each layer's sync function calls the appropriate setter once per sync cycle
 * after it has decided which entities to show.  The total (raw store size) is
 * read directly from each entity store; this store only holds the VISIBLE
 * (post-filter) subset.
 *
 * No persistence — counts are ephemeral and re-populated from the first sync
 * after the app loads.
 */
import { create } from 'zustand';

interface VisibleCountsState {
  visibleFlights: number;
  visibleShips: number;
  visibleSatellites: number;
}

interface VisibleCountsActions {
  setVisibleFlights: (n: number) => void;
  setVisibleShips: (n: number) => void;
  setVisibleSatellites: (n: number) => void;
}

export type VisibleCountsStore = VisibleCountsState & VisibleCountsActions;

export const useVisibleCountsStore = create<VisibleCountsStore>()((set) => ({
  visibleFlights: 0,
  visibleShips: 0,
  visibleSatellites: 0,

  setVisibleFlights: (n) => set({ visibleFlights: n }),
  setVisibleShips: (n) => set({ visibleShips: n }),
  setVisibleSatellites: (n) => set({ visibleSatellites: n }),
}));
