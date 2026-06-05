/**
 * React hook that manages the ship data lifecycle.
 *
 * Previously opened a WebSocket to /api/ais per browser tab, which caused the
 * ship set to reset to ~49 on every reload (each tab got its own cold-start
 * AIS stream). This hook now polls GET /api/ships/global — the server-side
 * in-memory cache — every 5 seconds instead. The cache is populated by a
 * single always-on server-side AIS WebSocket, so its content survives browser
 * reloads and grows continuously over time.
 *
 * Poll interval: 5 s (server cache updates every 2–10 min per vessel, but
 * newly-arrived ships appear within the next 5 s poll cycle).
 */

import { useEffect, useRef } from 'react';
import { useShipsStore } from '@/store/useShipsStore';
import { fetchShipsGlobal } from './aisStream';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { useViewportStore } from '@/store/useViewportStore';
import { useDisplaySettingsStore } from '@/store/useDisplaySettingsStore';
import { useDebouncedValue } from '@/lib/hooks/useDebouncedValue';
import { isDegenerateBbox } from '@/lib/viewport/bbox';
import { SHIP_FETCH_LIMIT, VIEWPORT_REFETCH_DEBOUNCE_MS } from '@/lib/viewport/constants';

/** How often to poll /api/ships/global (ms). */
const POLL_INTERVAL_MS = 5_000;

/**
 * Whether the AIS Stream feature is available.
 *
 * The API key is server-side only (injected by the /api/ais proxy), so this
 * always returns `true`. Kept for UI compatibility with ShipControls.tsx.
 */
export function hasAisStreamKey(): boolean {
  return true;
}

/**
 * Hook that polls /api/ships/global when the ships layer is enabled.
 *
 * Viewport-scoped: when the camera is zoomed in (not whole-globe) and a valid
 * in-view bbox is known, the poll sends the margin-expanded viewport bbox + a
 * high server-side limit so only vessels near the visible area are fetched,
 * then prunes the store to that box. When the whole globe is visible, the
 * viewport isn't resolved yet, or the user enabled "load all globally", no bbox
 * is sent (full set) and nothing is pruned — the in-view geographic cull in
 * ShipLayer is the sole limiter on what is drawn. A debounced refetch fires
 * shortly after the camera settles so panning/zooming reflects the new area
 * without spamming the API.
 *
 * Automatically stops polling on disable, playback, or unmount, and pauses when
 * the tab is hidden (visibilitychange).
 */
export function useAisStream(): void {
  const shipsEnabled = useShipsStore((s) => s.shipsEnabled);
  // Pause AIS polling while in playback mode
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');
  // Bumped on every camera settle; drives the debounced viewport refetch below.
  const viewportRevision = useViewportStore((s) => s.revision);
  const debouncedViewportRevision = useDebouncedValue(
    viewportRevision,
    VIEWPORT_REFETCH_DEBOUNCE_MS,
  );
  // Opt-in: load every ship globally regardless of viewport. Toggling it
  // triggers an immediate refetch (effect below).
  const loadAllGlobally = useDisplaySettingsStore((s) => s.loadAllGlobally);

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pausedRef = useRef(false);
  /** Latest poll closure, so the viewport effect can trigger an extra fetch. */
  const pollRef = useRef<(() => void) | null>(null);
  /** Skip the very first debounced-revision run (initial mount, already polled). */
  const viewportPrimedRef = useRef(false);
  /** Skip the load-all refetch on initial mount (initial poll covers it). */
  const loadAllPrimedRef = useRef(false);

  useEffect(() => {
    if (!shipsEnabled || isPlayback) {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      pollRef.current = null;
      useShipsStore.getState().setConnectionState('idle');
      return;
    }

    useShipsStore.getState().setConnectionState('connecting');
    let firstSucceeded = false;

    async function poll() {
      if (pausedRef.current) return;
      try {
        // Decide the fetch scope, FAIL-SAFE: only constrain to an in-view bbox
        // when we have a genuine, usable one. Otherwise fetch the full global
        // set and never prune — so an unknown/whole-globe/degenerate viewport
        // (e.g. on first load, before the camera resolves) shows ALL ships
        // rather than dropping every vessel out of the store.
        //   • loadAllGlobally  → global, no prune (user opted in)
        //   • wholeGlobe       → global, no prune (zoomed out)
        //   • degenerate bbox  → global, no prune (viewport not ready yet)
        //   • valid in-view bbox → bbox fetch + prune to that box
        const vp = useViewportStore.getState();
        const loadAll = useDisplaySettingsStore.getState().loadAllGlobally;
        const inViewBbox = !loadAll && !vp.wholeGlobe ? vp.fetchBbox : null;
        const bbox = inViewBbox && !isDegenerateBbox(inViewBbox) ? inViewBbox : null;
        const ships = bbox
          ? await fetchShipsGlobal({ bbox, limit: SHIP_FETCH_LIMIT })
          : await fetchShipsGlobal();
        const store = useShipsStore.getState();
        store.upsertShips(ships);
        // Prune ONLY with a valid in-view bbox; never on a global fetch.
        if (bbox) store.pruneShips(bbox, store.selectedMmsi);
        if (!firstSucceeded) {
          firstSucceeded = true;
          store.setConnectionState('open');
        }
      } catch (err) {
        useShipsStore.getState().setConnectionState('error');
        if (import.meta.env.DEV) {
          console.error('[ships] poll failed:', (err as Error).message);
        }
      }
    }

    pollRef.current = poll;

    // Immediate first poll so ships appear without waiting 5 s.
    poll();
    pollTimerRef.current = setInterval(poll, POLL_INTERVAL_MS);

    const handleVisibility = () => {
      pausedRef.current = document.hidden;
      // Resume immediately when tab becomes visible again.
      if (!document.hidden) poll();
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      pollRef.current = null;
    };
  }, [shipsEnabled, isPlayback]);

  // Debounced viewport-driven refetch: after the camera settles, fetch the new
  // visible area once (the burst of moveEnd events collapses into one call).
  useEffect(() => {
    if (!viewportPrimedRef.current) {
      viewportPrimedRef.current = true;
      return;
    }
    if (!useShipsStore.getState().shipsEnabled) return;
    if (usePlaybackStore.getState().mode === 'playback') return;
    pollRef.current?.();
  }, [debouncedViewportRevision]);

  // Load-all-globally toggle: refetch immediately when the user flips it so the
  // global ↔ in-view set swaps without waiting for the next 5 s poll tick.
  useEffect(() => {
    if (!loadAllPrimedRef.current) {
      loadAllPrimedRef.current = true;
      return;
    }
    if (!useShipsStore.getState().shipsEnabled) return;
    if (usePlaybackStore.getState().mode === 'playback') return;
    pollRef.current?.();
  }, [loadAllGlobally]);
}
