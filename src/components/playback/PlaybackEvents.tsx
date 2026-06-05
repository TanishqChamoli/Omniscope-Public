/**
 * PlaybackEvents — renders ACLED / GDACS / GDELT / ASAM / Liveuamap events at the playback cursor.
 *
 * Active when `mode === 'playback'` AND the Events master toggle is on. The live
 * {@link EventLayer} gates itself OFF in playback (`isPlayback`), so the two never
 * draw simultaneously — this sub-layer owns event rendering while scrubbing.
 *
 * ## Design
 *
 * - **Windowed fetch (not per-frame).** Events are fetched one *day-chunk* at a
 *   time from `GET /api/events/window` via {@link fetchEventsWindow}. A refetch
 *   only happens when the playback cursor crosses into a new UTC day OR the
 *   enabled source-set changes — at most once per simulated day. The chunk is
 *   padded at the start by {@link EVENT_VISIBILITY_WINDOW_MS} so events that are
 *   still "active" at the very start of a day are present.
 * - **Client-side visibility filter.** On each (throttled) cursor advance, the
 *   already-fetched events are filtered by {@link eventFadeAlpha} — an event is
 *   drawn when its `ts` is in `[currentTime - WINDOW, currentTime]`, fading
 *   linearly as it ages out. Future events (ts > cursor) are never shown.
 * - **Throttled rebuild.** Driven by a `usePlaybackStore.subscribe` listener (no
 *   per-frame React re-renders, mirroring how `EventLayer` subscribes to its
 *   store). Billboard rebuilds are throttled to {@link SIM_RENDER_THRESHOLD_MS}
 *   of simulated time — fading over 6 h is silky-smooth at that cadence.
 * - **Visual parity with live.** Reuses the live `getEventIcons` / `gdacsIconKey`
 *   / `gdeltIconKey` and the same scale-by-distance + depth-test settings.
 * - **Selection.** Clicking an event reconstructs the strongly-typed
 *   `OmniscopeEvent`, injects it into `useEventsStore` and calls
 *   `setSelectedEventId`, opening the existing {@link EventInspector} unchanged —
 *   exactly mirroring how `PlaybackLayer` injects synthetic flights/ships.
 * - **Transition guarding.** A mode-flip race guard clears the collection if a
 *   stray tick arrives after switching to live; in-flight fetches are aborted
 *   and sequence-guarded so a late response can never repopulate a torn-down
 *   collection.
 *
 * ## Mount
 *
 * Mounted from inside `PlaybackLayer` (not Globe.tsx directly).
 */

import { useCallback, useEffect, useRef } from 'react';
import { useCesium } from 'resium';
import {
  Billboard,
  BillboardCollection,
  Cartesian3,
  Color,
  NearFarScalar,
  VerticalOrigin,
  HorizontalOrigin,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  Cartesian2,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useEventsStore } from '@/store/useEventsStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import type { EventSource, OmniscopeEvent } from '@/lib/events/types';
import { getEventIcons, gdacsIconKey, gdeltIconKey } from '@/components/events/icons';
import { requestRender, SURFACE_DEPTH_TEST_DISTANCE_M } from '@/lib/cesium';
import {
  fetchEventsWindow,
  windowEventToOmniscope,
  eventFadeAlpha,
  EVENT_VISIBILITY_WINDOW_MS,
  type WindowEvent,
} from '@/lib/events/window';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * Scale by distance — MUST match `EVENT_SCALE_BY_DISTANCE` in EventLayer.tsx so
 * playback events look identical to live ones (EventLayer keeps it private).
 */
const EVENT_SCALE_BY_DISTANCE = new NearFarScalar(2_000_000, 0.7, 25_000_000, 1.2);

/** Fetch granularity: one UTC day per request. */
const CHUNK_MS = 24 * 60 * 60 * 1000;

/**
 * Minimum simulated-time delta (ms) before rebuilding billboards. 60 s simulated
 * = 1 s real at 60×; fading spans 6 h, so the per-step alpha change is <0.3% —
 * imperceptibly smooth while keeping the per-tick cost near-zero.
 */
const SIM_RENDER_THRESHOLD_MS = 60_000;

/** UTC-day-aligned start of the chunk containing `t`. */
function chunkStartOf(t: number): number {
  return Math.floor(t / CHUNK_MS) * CHUNK_MS;
}

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

/**
 * A fetched window event paired with its reconstructed typed form. `we.ts` (epoch
 * ms) drives the visibility filter — the typed `event`'s date strings are
 * day-precision for ACLED, so the raw `ts` must be kept for accurate fading.
 */
interface PlaybackEventEntry {
  we: WindowEvent;
  event: OmniscopeEvent;
}

/** Tagged billboard so a picked primitive maps back to its typed event. */
interface TaggedBillboard {
  billboard: Billboard;
  event: OmniscopeEvent;
}

// ---------------------------------------------------------------------------
// Selection — inject the clicked event into the store + open the inspector
// ---------------------------------------------------------------------------

/**
 * Open the existing {@link EventInspector} for a playback event by injecting the
 * reconstructed event into `useEventsStore` (so the inspector's array lookup
 * finds it) then selecting it. Mirrors `PlaybackLayer`'s synthetic-entity
 * injection. Safe in playback: events polling is gated to live mode, so this
 * never races real fetches, and returning to live re-populates the arrays.
 */
function selectPlaybackEvent(event: OmniscopeEvent): void {
  const store = useEventsStore.getState();
  if (event.source === 'acled') store._ingestAcled([event]);
  else if (event.source === 'gdacs') store._ingestGdacs([event]);
  else if (event.source === 'asam') store._ingestAsam([event]);
  else if (event.source === 'liveuamap') store._ingestLiveuamap([event]);
  else store._ingestGdelt([event]);
  store.setSelectedEventId(event.id);
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function PlaybackEvents() {
  const { viewer } = useCesium();

  const mode = usePlaybackStore((s) => s.mode);

  const eventsEnabled = useEventsStore((s) => s.eventsEnabled);
  const acledEnabled  = useEventsStore((s) => s.acledEnabled);
  const gdacsEnabled  = useEventsStore((s) => s.gdacsEnabled);
  const gdeltEnabled  = useEventsStore((s) => s.gdeltEnabled);
  const asamEnabled   = useEventsStore((s) => s.asamEnabled);
  const liveuamapEnabled = useEventsStore((s) => s.liveuamapEnabled);
  const opacity       = useEventsStore((s) => s.opacity);

  const active = mode === 'playback' && eventsEnabled;

  // Cesium rendering state
  const collectionRef   = useRef<BillboardCollection | null>(null);
  const taggedRef       = useRef<TaggedBillboard[]>([]);
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const unsubscribeRef  = useRef<(() => void) | null>(null);

  // Fetched-chunk state
  const entriesRef        = useRef<PlaybackEventEntry[]>([]);
  const chunkKeyRef       = useRef<string | null>(null);
  const abortRef          = useRef<AbortController | null>(null);
  const fetchSeqRef       = useRef(0);
  const lastRenderTimeRef = useRef<number | null>(null);

  // Stable handle to the latest sync() so the source-toggle effect can poke it
  // without re-subscribing.
  const syncRef = useRef<(() => void) | null>(null);

  // ---------------------------------------------------------------------------
  // Teardown — also covers events-disabled and the playback→live transition.
  // Aborts in-flight fetches and bumps the sequence so a late response is a
  // no-op against the destroyed collection.
  // ---------------------------------------------------------------------------
  const cleanup = useCallback(() => {
    const v = viewer as CesiumViewer | undefined;

    fetchSeqRef.current++;
    abortRef.current?.abort();
    abortRef.current = null;

    if (unsubscribeRef.current) {
      unsubscribeRef.current();
      unsubscribeRef.current = null;
    }
    syncRef.current = null;

    if (clickHandlerRef.current && !clickHandlerRef.current.isDestroyed()) {
      clickHandlerRef.current.destroy();
      clickHandlerRef.current = null;
    }

    if (collectionRef.current && v && !v.isDestroyed()) {
      v.scene.primitives.remove(collectionRef.current);
      if (!collectionRef.current.isDestroyed()) collectionRef.current.destroy();
      collectionRef.current = null;
    }

    taggedRef.current = [];
    entriesRef.current = [];
    chunkKeyRef.current = null;
    lastRenderTimeRef.current = null;
    requestRender(v);
  }, [viewer]);

  // ---------------------------------------------------------------------------
  // Setup: collection + click handler + throttled playback subscription
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;

    if (!active) {
      cleanup();
      return;
    }

    const icons = getEventIcons();
    const collection = new BillboardCollection({ scene: v.scene });
    v.scene.primitives.add(collection);
    collectionRef.current = collection;

    const commonProps = {
      scaleByDistance:          EVENT_SCALE_BY_DISTANCE,
      verticalOrigin:           VerticalOrigin.CENTER,
      horizontalOrigin:         HorizontalOrigin.CENTER,
      disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
    };

    // Rebuild billboards for the events active at `currentTime`, fading by age.
    const renderVisible = (currentTime: number) => {
      if (v.isDestroyed()) return;
      const col = collectionRef.current;
      if (!col || col.isDestroyed()) return;

      const { acledEnabled, gdacsEnabled, gdeltEnabled, asamEnabled, liveuamapEnabled, opacity } = useEventsStore.getState();

      col.removeAll();
      taggedRef.current = [];

      for (const { we, event } of entriesRef.current) {
        if (event.source === 'acled' && !acledEnabled) continue;
        if (event.source === 'gdacs' && !gdacsEnabled) continue;
        if (event.source === 'gdelt' && !gdeltEnabled) continue;
        if (event.source === 'asam' && !asamEnabled) continue;
        if (event.source === 'liveuamap' && !liveuamapEnabled) continue;

        const alpha = eventFadeAlpha(we.ts, currentTime);
        if (alpha <= 0) continue;

        let image: string;
        if (event.source === 'acled') image = icons.acledPin;
        else if (event.source === 'gdacs') image = icons[gdacsIconKey(event.alertLevel)];
        else if (event.source === 'asam') image = icons.asamPiracy;
        else if (event.source === 'liveuamap') image = icons.liveuamapMarker;
        else image = icons[gdeltIconKey(event.quadClass)];

        const bb = col.add({
          position: Cartesian3.fromDegrees(event.lon, event.lat, 0),
          image,
          color:    new Color(1, 1, 1, alpha * opacity),
          ...commonProps,
        });
        taggedRef.current.push({ billboard: bb, event });
      }

      requestRender(v);
    };

    // Fetch one day-chunk for the enabled sources, reconstruct typed events.
    const fetchChunk = async (chunkStart: number, sources: EventSource[]) => {
      const seq = ++fetchSeqRef.current;
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;

      const start = chunkStart - EVENT_VISIBILITY_WINDOW_MS;
      const end   = chunkStart + CHUNK_MS;
      const rows  = await fetchEventsWindow(start, end, sources, ac.signal);

      // Stale-guard: superseded by a newer fetch, or we left playback / torn down.
      if (seq !== fetchSeqRef.current) return;
      if (usePlaybackStore.getState().mode !== 'playback') return;
      const col = collectionRef.current;
      if (!col || col.isDestroyed()) return;

      const entries: PlaybackEventEntry[] = [];
      for (const we of rows) {
        const event = windowEventToOmniscope(we);
        if (event) entries.push({ we, event });
      }
      entriesRef.current = entries;
      lastRenderTimeRef.current = null; // force the next render
      renderVisible(usePlaybackStore.getState().currentTime);
    };

    // Throttled driver: fetch on chunk/source change, re-render on cursor advance.
    const sync = () => {
      if (v.isDestroyed()) return;
      const col = collectionRef.current;
      if (!col || col.isDestroyed()) return;

      // Mode-flip race guard: a tick can arrive between the live switch and this
      // effect's teardown — clear and bail so playback events don't linger.
      const pb = usePlaybackStore.getState();
      if (pb.mode !== 'playback') {
        col.removeAll();
        taggedRef.current = [];
        requestRender(v);
        return;
      }

      const { eventsEnabled, acledEnabled, gdacsEnabled, gdeltEnabled, asamEnabled, liveuamapEnabled } = useEventsStore.getState();
      const sources: EventSource[] = [];
      if (acledEnabled) sources.push('acled');
      if (gdacsEnabled) sources.push('gdacs');
      if (gdeltEnabled) sources.push('gdelt');
      if (asamEnabled) sources.push('asam');
      if (liveuamapEnabled) sources.push('liveuamap');

      if (!eventsEnabled || sources.length === 0) {
        chunkKeyRef.current = null;
        entriesRef.current = [];
        col.removeAll();
        taggedRef.current = [];
        requestRender(v);
        return;
      }

      const currentTime = pb.currentTime;

      // Fetch trigger — keyed on (chunk, source-set) so crossing a day boundary
      // or toggling a sub-source pulls fresh data; otherwise we reuse the chunk.
      const chunkStart = chunkStartOf(currentTime);
      const key = `${chunkStart}:${sources.join(',')}`;
      if (key !== chunkKeyRef.current) {
        chunkKeyRef.current = key;
        void fetchChunk(chunkStart, sources);
      }

      // Render throttle — re-filter visibility at most once per simulated minute.
      const last = lastRenderTimeRef.current;
      if (last !== null && Math.abs(currentTime - last) < SIM_RENDER_THRESHOLD_MS) return;
      lastRenderTimeRef.current = currentTime;
      renderVisible(currentTime);
    };

    syncRef.current = sync;

    // Initial pass + subscribe to playback ticks (currentTime advances drive it).
    sync();
    unsubscribeRef.current = usePlaybackStore.subscribe(sync);

    // Click handler — select the picked playback event (mirrors EventLayer).
    const clickHandler = new ScreenSpaceEventHandler(v.scene.canvas);
    clickHandler.setInputAction((movement: { position: Cartesian2 }) => {
      if (!collectionRef.current) return;
      try {
        const picked = v.scene.pick(movement.position);
        if (picked?.primitive instanceof Billboard) {
          const entry = taggedRef.current.find((t) => t.billboard === picked.primitive);
          if (entry) {
            selectPlaybackEvent(entry.event);
            return;
          }
        }
        // Blank space — clear only if an events inspector is currently open.
        const current = useEventsStore.getState().selectedEventId;
        if (current !== null) useEventsStore.getState().setSelectedEventId(null);
      } catch {
        // Ignore pick errors during scene morphs.
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => { cleanup(); };
  }, [viewer, active, cleanup]);

  // ---------------------------------------------------------------------------
  // Sub-source toggles + opacity: re-sync immediately (covers the PAUSED case
  // where no tick fires). The chunk key embeds the source-set, so toggling a
  // source naturally triggers a refetch inside sync(); opacity only re-renders.
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (!active) return;
    lastRenderTimeRef.current = null;
    syncRef.current?.();
  }, [active, acledEnabled, gdacsEnabled, gdeltEnabled, asamEnabled, liveuamapEnabled, opacity]);

  return null;
}
