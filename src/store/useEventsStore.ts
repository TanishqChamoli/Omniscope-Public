import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { AcledEvent, GdacsEvent, GdeltEvent, AsamEvent, LiveuamapEvent } from '@/lib/events/types';

export interface EventsState {
  /** Master toggle — when false, no event sub-layers render. */
  eventsEnabled: boolean;
  /** Whether to show ACLED conflict event pins. */
  acledEnabled: boolean;
  /** Whether to show GDACS disaster event icons. */
  gdacsEnabled: boolean;
  /** Whether to show GDELT news/conflict event pins. */
  gdeltEnabled: boolean;
  /**
   * Whether to show ASAM maritime-piracy incident icons. ASAM is
   * playback-window only (no live route), so this gates only the playback layer.
   */
  asamEnabled: boolean;
  /**
   * Whether to show Liveuamap conflict-news markers. Liveuamap is
   * playback-window only (no live route), so this gates only the playback
   * layer. Defaults OFF.
   */
  liveuamapEnabled: boolean;
  /** Billboard opacity applied to all sub-layers (0–1). */
  opacity: number;

  acledEvents: AcledEvent[];
  gdacsEvents: GdacsEvent[];
  gdeltEvents: GdeltEvent[];
  /**
   * Currently-resolvable ASAM events. Populated by the playback layer when a
   * piracy incident is clicked (so {@link EventInspector} can resolve it);
   * there is no live ASAM fetch.
   */
  asamEvents: AsamEvent[];
  /**
   * Currently-resolvable Liveuamap events. Populated by the playback layer when
   * a conflict-news marker is clicked (so {@link EventInspector} can resolve
   * it); there is no live Liveuamap fetch.
   */
  liveuamapEvents: LiveuamapEvent[];

  lastAcledFetchAt: number | null;
  lastGdacsFetchAt: number | null;
  lastGdeltFetchAt: number | null;

  isLoading: boolean;

  /**
   * Per-source error messages. These are set on fetch failure and cleared on
   * the next successful fetch for that source. Having data present alongside an
   * error means "stale data, last refresh failed" — the UI should keep showing
   * the cached events and show only a subtle stale indicator, NOT a hard error.
   * A hard error is only shown when there is NO data AND the last fetch failed.
   */
  acledError: string | null;
  gdacsError: string | null;
  gdeltError: string | null;

  /** ID of the currently selected event, or null. */
  selectedEventId: string | null;
}

export interface EventsActions {
  setEventsEnabled: (enabled: boolean) => void;
  setAcledEnabled: (enabled: boolean) => void;
  setGdacsEnabled: (enabled: boolean) => void;
  setGdeltEnabled: (enabled: boolean) => void;
  setAsamEnabled: (enabled: boolean) => void;
  setLiveuamapEnabled: (enabled: boolean) => void;
  setOpacity: (opacity: number) => void;
  setSelectedEventId: (id: string | null) => void;

  _ingestAcled: (events: AcledEvent[]) => void;
  _ingestGdacs: (events: GdacsEvent[]) => void;
  _ingestGdelt: (events: GdeltEvent[]) => void;
  /** Inject resolvable ASAM events (playback-click only — there is no live fetch). */
  _ingestAsam: (events: AsamEvent[]) => void;
  /** Inject resolvable Liveuamap events (playback-click only — there is no live fetch). */
  _ingestLiveuamap: (events: LiveuamapEvent[]) => void;
  /** Record a transient ACLED fetch failure. Does NOT clear acledEvents. */
  _setAcledError: (msg: string | null) => void;
  /** Record a transient GDACS fetch failure. Does NOT clear gdacsEvents. */
  _setGdacsError: (msg: string | null) => void;
  /** Record a transient GDELT fetch failure. Does NOT clear gdeltEvents. */
  _setGdeltError: (msg: string | null) => void;
  _setLoading: (loading: boolean) => void;
}

export type EventsStore = EventsState & EventsActions;

export const useEventsStore = create<EventsStore>()(
  persist(
    (set) => ({
      eventsEnabled: false,
      acledEnabled:  true,
      gdacsEnabled:  true,
      gdeltEnabled:  true,
      asamEnabled:   true,
      liveuamapEnabled: false,
      opacity:       1,

      acledEvents:       [],
      gdacsEvents:       [],
      gdeltEvents:       [],
      asamEvents:        [],
      liveuamapEvents:   [],
      lastAcledFetchAt:  null,
      lastGdacsFetchAt:  null,
      lastGdeltFetchAt:  null,
      isLoading:         false,
      acledError:        null,
      gdacsError:        null,
      gdeltError:        null,
      selectedEventId:   null,

      setEventsEnabled: (enabled) =>
        set({
          eventsEnabled: enabled,
          ...(enabled
            ? { acledError: null, gdacsError: null, gdeltError: null }
            : {
                acledEvents: [],
                gdacsEvents: [],
                gdeltEvents: [],
                asamEvents: [],
                liveuamapEvents: [],
                lastAcledFetchAt: null,
                lastGdacsFetchAt: null,
                lastGdeltFetchAt: null,
                acledError: null,
                gdacsError: null,
                gdeltError: null,
                isLoading: false,
                selectedEventId: null,
              }),
        }),

      setAcledEnabled: (enabled) =>
        set((s) => ({
          acledEnabled: enabled,
          ...(!enabled ? { acledEvents: [], lastAcledFetchAt: null, acledError: null } : {}),
          selectedEventId: !enabled ? null : s.selectedEventId,
        })),

      setGdacsEnabled: (enabled) =>
        set((s) => ({
          gdacsEnabled: enabled,
          ...(!enabled ? { gdacsEvents: [], lastGdacsFetchAt: null, gdacsError: null } : {}),
          selectedEventId: !enabled ? null : s.selectedEventId,
        })),

      setGdeltEnabled: (enabled) =>
        set((s) => ({
          gdeltEnabled: enabled,
          ...(!enabled ? { gdeltEvents: [], lastGdeltFetchAt: null, gdeltError: null } : {}),
          selectedEventId: !enabled ? null : s.selectedEventId,
        })),

      setAsamEnabled: (enabled) =>
        set((s) => ({
          asamEnabled: enabled,
          ...(!enabled ? { asamEvents: [] } : {}),
          selectedEventId: !enabled ? null : s.selectedEventId,
        })),

      setLiveuamapEnabled: (enabled) =>
        set((s) => ({
          liveuamapEnabled: enabled,
          ...(!enabled ? { liveuamapEvents: [] } : {}),
          selectedEventId: !enabled ? null : s.selectedEventId,
        })),

      setOpacity: (opacity) =>
        set({ opacity: Math.max(0, Math.min(1, opacity)) }),

      setSelectedEventId: (id) => set({ selectedEventId: id }),

      _ingestAcled: (events) =>
        set({ acledEvents: events, lastAcledFetchAt: Date.now(), acledError: null, isLoading: false }),

      _ingestGdacs: (events) =>
        set({ gdacsEvents: events, lastGdacsFetchAt: Date.now(), gdacsError: null }),

      _ingestGdelt: (events) =>
        set({ gdeltEvents: events, lastGdeltFetchAt: Date.now(), gdeltError: null }),

      _ingestAsam: (events) => set({ asamEvents: events }),

      _ingestLiveuamap: (events) => set({ liveuamapEvents: events }),

      /**
       * Records an ACLED fetch failure without touching acledEvents — the
       * last-good data remains visible. The UI shows a stale indicator when
       * data exists, or a hard error when data is absent.
       */
      _setAcledError: (msg) => set({ acledError: msg, isLoading: false }),

      /**
       * Records a GDACS fetch failure without touching gdacsEvents.
       */
      _setGdacsError: (msg) => set({ gdacsError: msg }),

      /**
       * Records a GDELT fetch failure without touching gdeltEvents.
       */
      _setGdeltError: (msg) => set({ gdeltError: msg }),

      _setLoading: (loading) => set({ isLoading: loading }),
    }),
    {
      name: 'omniscope-events-prefs',
      partialize: (state) => ({
        eventsEnabled: state.eventsEnabled,
        acledEnabled:  state.acledEnabled,
        gdacsEnabled:  state.gdacsEnabled,
        gdeltEnabled:  state.gdeltEnabled,
        asamEnabled:   state.asamEnabled,
        liveuamapEnabled: state.liveuamapEnabled,
        opacity:       state.opacity,
      }),
    },
  ),
);
