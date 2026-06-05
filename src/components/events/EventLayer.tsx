import { useEffect, useRef, useCallback } from 'react';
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
import type { GdacsEvent } from '@/lib/events/types';
import { getEventIcons, gdacsIconKey, gdeltIconKey } from './icons';
import { requestRender, SURFACE_DEPTH_TEST_DISTANCE_M } from '@/lib/cesium';

/** Scale by distance: full-size at close-to-medium range, slightly smaller at max zoom-out. */
const EVENT_SCALE_BY_DISTANCE = new NearFarScalar(2_000_000, 0.7, 25_000_000, 1.2);

/** Internal tagged wrapper so we can map a picked billboard back to an event id. */
interface TaggedBillboard {
  billboard: Billboard;
  eventId: string;
}

export function EventLayer() {
  const { viewer } = useCesium();

  const collectionRef  = useRef<BillboardCollection | null>(null);
  const taggedRef      = useRef<TaggedBillboard[]>([]);
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const unsubscribeRef  = useRef<(() => void) | null>(null);

  const eventsEnabled = useEventsStore((s) => s.eventsEnabled);
  const isPlayback    = usePlaybackStore((s) => s.mode === 'playback');

  const cleanup = useCallback(() => {
    const v = viewer as CesiumViewer | undefined;

    if (unsubscribeRef.current) {
      unsubscribeRef.current();
      unsubscribeRef.current = null;
    }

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
    requestRender(v);
  }, [viewer]);

  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;

    // Gate: disable in playback mode or when master toggle is off
    if (!eventsEnabled || isPlayback) {
      cleanup();
      return;
    }

    const icons = getEventIcons();
    const collection = new BillboardCollection({ scene: v.scene });
    v.scene.primitives.add(collection);
    collectionRef.current = collection;

    const syncEvents = () => {
      if (v.isDestroyed()) return;
      const col = collectionRef.current;
      if (!col || col.isDestroyed()) return;

      const { acledEvents, gdacsEvents, gdeltEvents, acledEnabled, gdacsEnabled, gdeltEnabled, opacity } = useEventsStore.getState();

      col.removeAll();
      taggedRef.current = [];

      const commonProps = {
        scaleByDistance:          EVENT_SCALE_BY_DISTANCE,
        verticalOrigin:           VerticalOrigin.CENTER,
        horizontalOrigin:         HorizontalOrigin.CENTER,
        disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
      };

      // ACLED conflict events — red pins
      if (acledEnabled) {
        for (const ev of acledEvents) {
          const bb = col.add({
            position: Cartesian3.fromDegrees(ev.lon, ev.lat, 0),
            image:    icons.acledPin,
            color:    new Color(1, 1, 1, opacity),
            ...commonProps,
          });
          taggedRef.current.push({ billboard: bb, eventId: ev.id });
        }
      }

      // GDACS disaster events — alert-level colored icons
      if (gdacsEnabled) {
        for (const ev of gdacsEvents) {
          const iconKey = gdacsIconKey((ev as GdacsEvent).alertLevel);
          const bb = col.add({
            position: Cartesian3.fromDegrees(ev.lon, ev.lat, 0),
            image:    icons[iconKey],
            color:    new Color(1, 1, 1, opacity),
            ...commonProps,
          });
          taggedRef.current.push({ billboard: bb, eventId: ev.id });
        }
      }

      // GDELT news/conflict events — QuadClass-colored diamonds
      if (gdeltEnabled) {
        for (const ev of gdeltEvents) {
          const bb = col.add({
            position: Cartesian3.fromDegrees(ev.lon, ev.lat, 0),
            image:    icons[gdeltIconKey(ev.quadClass)],
            color:    new Color(1, 1, 1, opacity),
            ...commonProps,
          });
          taggedRef.current.push({ billboard: bb, eventId: ev.id });
        }
      }

      // ASAM piracy is playback-window only (no live /api/events/asam route),
      // so it is rendered exclusively by PlaybackEvents — never here in live mode.
      requestRender(v);
    };

    syncEvents();

    // Re-sync whenever the store changes (toggling sub-layers, new data, opacity)
    unsubscribeRef.current = useEventsStore.subscribe(syncEvents);

    // Click handler — selects the nearest tagged billboard
    const clickHandler = new ScreenSpaceEventHandler(v.scene.canvas);
    clickHandler.setInputAction((movement: { position: Cartesian2 }) => {
      if (!collectionRef.current) return;
      try {
        const picked = v.scene.pick(movement.position);
        if (picked?.primitive instanceof Billboard) {
          const entry = taggedRef.current.find((t) => t.billboard === picked.primitive);
          if (entry) {
            useEventsStore.getState().setSelectedEventId(entry.eventId);
            return;
          }
        }
        // Clicked on blank space — only clear if currently showing an events inspector
        const current = useEventsStore.getState().selectedEventId;
        if (current !== null) useEventsStore.getState().setSelectedEventId(null);
      } catch {
        // Ignore pick errors during scene morphs
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => { cleanup(); };
  }, [viewer, eventsEnabled, isPlayback, cleanup]);

  return null;
}
