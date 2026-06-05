import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  type ActiveStrike,
  type LightningResponse,
  LIGHTNING_FADE_MS,
  LIGHTNING_RATE_WINDOW_MS,
  computeBornAt,
} from '@/lib/lightning/types';

export interface LightningState {
  /** Master toggle. Default OFF — a live-only, high-churn ephemeral layer. */
  lightningEnabled: boolean;
  /** Flash opacity (0–1), multiplied into the per-frame fade alpha. */
  opacity: number;
  /**
   * Rolling list of currently-fading strikes, newest last. Capped to the fade
   * window on every ingest (expired flashes are dropped), so it never grows
   * unbounded — only a handful are live at once under normal activity.
   */
  strikes: ActiveStrike[];
  /**
   * Client receive-times (epoch ms) of strikes seen within the last
   * {@link LIGHTNING_RATE_WINDOW_MS}, pruned on ingest. Its length is the live
   * "strikes/min" figure shown in the LayerPanel.
   */
  rateTimestamps: number[];
  /** Epoch ms of the last successful poll, or null. */
  lastFetchAt: number | null;
  isLoading: boolean;
  /** Last poll error message, or null. Flashes keep fading regardless. */
  lastError: string | null;
}

export interface LightningActions {
  setLightningEnabled: (enabled: boolean) => void;
  setOpacity: (opacity: number) => void;
  /** Ingest a poll response: back-date fade origins, dedupe, append, prune. */
  _ingest: (resp: LightningResponse) => void;
  /** Drop all live flashes + the rate window (used on disable / entering playback). */
  _clearFlashes: () => void;
  _setError: (msg: string | null) => void;
  _setLoading: (loading: boolean) => void;
}

export type LightningStore = LightningState & LightningActions;

export const useLightningStore = create<LightningStore>()(
  persist(
    (set) => ({
      lightningEnabled: false,
      opacity: 1,
      strikes: [],
      rateTimestamps: [],
      lastFetchAt: null,
      isLoading: false,
      lastError: null,

      setLightningEnabled: (enabled) =>
        set(
          enabled
            ? { lightningEnabled: true, lastError: null }
            : {
                lightningEnabled: false,
                strikes: [],
                rateTimestamps: [],
                lastFetchAt: null,
                lastError: null,
                isLoading: false,
              },
        ),

      setOpacity: (opacity) => set({ opacity: Math.max(0, Math.min(1, opacity)) }),

      _ingest: (resp) =>
        set((state) => {
          const clientNow = Date.now();
          const existingIds = new Set(state.strikes.map((s) => s.id));

          const incoming: ActiveStrike[] = [];
          for (const s of resp.strikes) {
            if (existingIds.has(s.id)) continue; // strict-> cursor + defensive dedup
            existingIds.add(s.id);
            incoming.push({ ...s, bornAt: computeBornAt(s.ts, resp.now, clientNow) });
          }

          // Keep only flashes still within their fade window (drops first-poll
          // history that is born already-expired, and ages out prior strikes).
          const merged = [...state.strikes, ...incoming].filter(
            (s) => clientNow - s.bornAt < LIGHTNING_FADE_MS,
          );

          // Rate window: count fresh strikes (those that actually flash) over the
          // last minute. Re-uses the bornAt freshness test so historical first-poll
          // strikes don't inflate the rate.
          const rateCutoff = clientNow - LIGHTNING_RATE_WINDOW_MS;
          const freshReceiveTimes = incoming
            .filter((s) => clientNow - s.bornAt < LIGHTNING_FADE_MS)
            .map(() => clientNow);
          const rateTimestamps = [...state.rateTimestamps, ...freshReceiveTimes].filter(
            (t) => t >= rateCutoff,
          );

          return {
            strikes: merged,
            rateTimestamps,
            lastFetchAt: clientNow,
            lastError: null,
            isLoading: false,
          };
        }),

      _clearFlashes: () => set({ strikes: [], rateTimestamps: [] }),

      _setError: (msg) => set({ lastError: msg, isLoading: false }),

      _setLoading: (loading) => set({ isLoading: loading }),
    }),
    {
      name: 'omniscope-lightning-prefs',
      partialize: (state) => ({
        lightningEnabled: state.lightningEnabled,
        opacity: state.opacity,
      }),
    },
  ),
);
