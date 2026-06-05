import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { LatLon, CrossingSide } from '@/lib/draw/geometry';

/** Maximum number of recent crossing events retained in the rolling log. */
export const MAX_CROSSING_LOG = 100;

/** Entity kind that triggered a crossing. */
export type CrossingEntityType = 'ship' | 'flight';

/** A single recorded tripwire crossing event. */
export interface Crossing {
  /** Unique id for React keys — `${entityId}@${ts}`. */
  id: string;
  /** Source entity id (MMSI for ships, ICAO24 for flights). */
  entityId: string;
  /** Human-readable label (vessel name / callsign, falling back to the id). */
  entityLabel: string;
  /** Entity kind. */
  type: CrossingEntityType;
  /** Wall-clock time of detection (ms since epoch). */
  ts: number;
  /** Side-to-side direction relative to the directed wire (left→right / right→left). */
  direction: CrossingSide;
  /** Compass bearing of the entity's actual movement at the crossing (degrees). */
  bearingDeg: number;
  /**
   * Latitude of the crossing point (decimal degrees). Logged so a click on the
   * crossing row can fly the camera there and show a snapshot even after the
   * entity has panned out of view / aged out of the live store.
   */
  lat: number;
  /** Longitude of the crossing point (decimal degrees). */
  lon: number;
}

export interface TripwireState {
  /** The drawn tripwire vertices (≥ 2 = active), or `null` when none is set. Persisted. */
  line: LatLon[] | null;
  /** Rolling log of recent crossings, newest first, capped at {@link MAX_CROSSING_LOG}. Persisted. */
  crossings: Crossing[];
  /** Total crossings by ships (authoritative tally; survives log truncation). Persisted. */
  totalShip: number;
  /** Total crossings by flights. Persisted. */
  totalFlight: number;
  /** Total left→right crossings. Persisted. */
  totalLR: number;
  /** Total right→left crossings. Persisted. */
  totalRL: number;
}

export interface TripwireActions {
  /**
   * Set (or replace) the tripwire line. A new line ALWAYS resets the tally and
   * log — counting starts fresh for the new geometry. Pass a path with ≥ 2
   * vertices; shorter paths clear the tripwire entirely.
   */
  setLine: (line: LatLon[]) => void;
  /** Append a detected crossing and bump the running tallies. */
  recordCrossing: (crossing: Omit<Crossing, 'id'>) => void;
  /** Zero the counters + clear the log but KEEP the line in place. */
  resetCounts: () => void;
  /** Remove the tripwire entirely (line + counts + log). */
  clearTripwire: () => void;
}

export type TripwireStore = TripwireState & TripwireActions;

const ZERO_COUNTS = {
  crossings: [] as Crossing[],
  totalShip: 0,
  totalFlight: 0,
  totalLR: 0,
  totalRL: 0,
};

export const useTripwireStore = create<TripwireStore>()(
  persist(
    (set) => ({
      line: null,
      ...ZERO_COUNTS,

      setLine: (line) =>
        set(line.length >= 2 ? { line, ...ZERO_COUNTS } : { line: null, ...ZERO_COUNTS }),

      recordCrossing: (crossing) =>
        set((state) => {
          const entry: Crossing = { ...crossing, id: `${crossing.entityId}@${crossing.ts}` };
          const crossings = [entry, ...state.crossings].slice(0, MAX_CROSSING_LOG);
          return {
            crossings,
            totalShip: state.totalShip + (crossing.type === 'ship' ? 1 : 0),
            totalFlight: state.totalFlight + (crossing.type === 'flight' ? 1 : 0),
            totalLR: state.totalLR + (crossing.direction === 'LR' ? 1 : 0),
            totalRL: state.totalRL + (crossing.direction === 'RL' ? 1 : 0),
          };
        }),

      resetCounts: () => set({ ...ZERO_COUNTS }),

      clearTripwire: () => set({ line: null, ...ZERO_COUNTS }),
    }),
    {
      name: 'omniscope-tripwire',
      version: 1,
      // Persist the line + tallies + recent log so a reload restores the wire on
      // the globe and resumes counting (the detector re-seeds entity positions on
      // mount, then counts new crossings on top of the restored totals).
      partialize: (state) => ({
        line: state.line,
        crossings: state.crossings,
        totalShip: state.totalShip,
        totalFlight: state.totalFlight,
        totalLR: state.totalLR,
        totalRL: state.totalRL,
      }),
    },
  ),
);
