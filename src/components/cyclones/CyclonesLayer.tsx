import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  Cartesian3,
  Cartesian2,
  Color,
  ColorMaterialProperty,
  ConstantProperty,
  Entity,
  BillboardGraphics,
  LabelGraphics,
  LabelStyle,
  PolygonGraphics,
  PolygonHierarchy,
  PolylineGraphics,
  PolylineDashMaterialProperty,
  NearFarScalar,
  VerticalOrigin,
  HorizontalOrigin,
  HeightReference,
  ClassificationType,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useCyclonesStore } from '@/store/useCyclonesStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import {
  type Storm,
  categoryMeta,
  shortCategoryLabel,
  formatIntensity,
  formatMovement,
} from '@/lib/cyclones/types';
import { getCycloneIcon } from './icons';
import { requestRender, SURFACE_DEPTH_TEST_DISTANCE_M } from '@/lib/cesium';

/** Markers stay readable: slightly smaller up close, larger when zoomed out. */
const MARKER_SCALE_BY_DISTANCE = new NearFarScalar(2_000_000, 0.85, 25_000_000, 1.25);
/** Extra scale boost for the selected (inspected) storm's marker. */
const SELECTED_BOOST = 1.3;
const TRACK_WIDTH = 2;
const TRACK_DASH_LENGTH = 16;

// Cone-of-uncertainty colours (amber, low opacity) — conventional NHC styling
// reads well as a translucent amber wash over the dark globe.
const CONE_FILL = Color.fromCssColorString('#f59e0b'); // amber-500
const CONE_OUTLINE = Color.fromCssColorString('#fbbf24'); // amber-400
const CONE_FILL_ALPHA = 0.16;
const CONE_OUTLINE_ALPHA = 0.7;

/** Per-category marker scale, with a boost for the selected storm. */
function markerScale(storm: Storm, selected: boolean): number {
  return categoryMeta(storm.saffirSimpson).scale * (selected ? SELECTED_BOOST : 1);
}

/** Marker label, e.g. `"Helene · Cat 4"` or `"Unnamed · TS"`. */
function labelText(storm: Storm): string {
  return `${storm.name ?? 'Unnamed'} · ${shortCategoryLabel(storm)}`;
}

/**
 * Data signature for a storm's *geometry* (position, cone, track, category).
 * When it changes (a new advisory moved the storm or reshaped its cone), the
 * entity is rebuilt; when only selection/opacity change, we cheaply restyle.
 */
function stormSig(storm: Storm): string {
  const coneLen = storm.cone?.coordinates[0]?.length ?? 0;
  return [
    storm.advisoryTime ?? '',
    storm.lat.toFixed(3),
    storm.lon.toFixed(3),
    storm.saffirSimpson,
    coneLen,
    storm.forecastTrack.length,
    storm.name ?? '',
  ].join('|');
}

function tooltipLine(storm: Storm): string {
  const meta = categoryMeta(storm.saffirSimpson);
  const cat = shortCategoryLabel(storm);
  return (
    `<strong style="color:${meta.color}">🌀 ${storm.name ?? 'Unnamed'}</strong><br/>` +
    `<span style="color:#94a3b8">${cat} · ${formatIntensity(storm.intensityKt)}</span><br/>` +
    `<span style="color:#64748b">${formatMovement(storm.movement)}</span>`
  );
}

export function CyclonesLayer() {
  const { viewer } = useCesium();
  const entityMapRef = useRef<Map<string, { entity: Entity; sig: string }>>(new Map());
  const tooltipElRef = useRef<HTMLDivElement | null>(null);
  const hoverHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  const cyclonesEnabled = useCyclonesStore((s) => s.cyclonesEnabled);
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');

  const hideTooltip = useCallback(() => {
    if (tooltipElRef.current) tooltipElRef.current.style.display = 'none';
  }, []);

  const destroyTooltip = useCallback(() => {
    if (tooltipElRef.current) {
      tooltipElRef.current.remove();
      tooltipElRef.current = null;
    }
  }, []);

  const showTooltip = useCallback((data: { storm: Storm; screenX: number; screenY: number }) => {
    let el = tooltipElRef.current;
    if (!el) {
      el = document.createElement('div');
      el.style.cssText = `
        position: fixed;
        pointer-events: none;
        z-index: 9999;
        background: rgba(15, 23, 42, 0.92);
        border: 1px solid rgba(245, 158, 11, 0.5);
        border-radius: 4px;
        padding: 6px 10px;
        font-family: ui-monospace, monospace;
        font-size: 10px;
        color: #e2e8f0;
        white-space: nowrap;
        backdrop-filter: blur(4px);
        max-width: 340px;
        overflow: hidden;
        text-overflow: ellipsis;
      `;
      document.body.appendChild(el);
      tooltipElRef.current = el;
    }

    el.innerHTML = tooltipLine(data.storm);
    el.style.display = 'block';
    el.style.left = `${data.screenX + 12}px`;
    el.style.top = `${data.screenY - 20}px`;
  }, []);

  const cleanup = useCallback(() => {
    const v = viewer as CesiumViewer | undefined;

    if (unsubscribeRef.current) {
      unsubscribeRef.current();
      unsubscribeRef.current = null;
    }

    if (hoverHandlerRef.current && !hoverHandlerRef.current.isDestroyed()) {
      hoverHandlerRef.current.destroy();
      hoverHandlerRef.current = null;
    }

    if (clickHandlerRef.current && !clickHandlerRef.current.isDestroyed()) {
      clickHandlerRef.current.destroy();
      clickHandlerRef.current = null;
    }

    if (v && !v.isDestroyed()) {
      entityMapRef.current.forEach(({ entity }) => v.entities.remove(entity));
    }

    entityMapRef.current.clear();
    hideTooltip();
    requestRender(v);
  }, [viewer, hideTooltip]);

  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;

    // Live-only: storms are a real-time snapshot with no historical backfill.
    if (!cyclonesEnabled || isPlayback) {
      cleanup();
      return;
    }

    const entityMap = entityMapRef.current;

    const syncStorms = () => {
      if (v.isDestroyed()) return;

      const { storms, opacity, selectedStormId } = useCyclonesStore.getState();
      const currentIds = new Set<string>();

      for (const storm of storms) {
        currentIds.add(storm.id);
        const selected = storm.id === selectedStormId;
        const sig = stormSig(storm);
        const existing = entityMap.get(storm.id);

        if (!existing) {
          entityMap.set(storm.id, { entity: createStormEntity(v, storm, opacity, selected), sig });
        } else if (existing.sig !== sig) {
          // Advisory moved/reshaped the storm — rebuild geometry.
          v.entities.remove(existing.entity);
          entityMap.set(storm.id, { entity: createStormEntity(v, storm, opacity, selected), sig });
        } else {
          applyStormStyle(existing.entity, storm, opacity, selected);
        }
      }

      const toRemove: string[] = [];
      entityMap.forEach((_rec, id) => {
        if (!currentIds.has(id)) toRemove.push(id);
      });
      for (const id of toRemove) {
        const rec = entityMap.get(id);
        if (rec) v.entities.remove(rec.entity);
        entityMap.delete(id);
      }

      requestRender(v);
    };

    syncStorms();
    unsubscribeRef.current = useCyclonesStore.subscribe(syncStorms);

    const hoverHandler = new ScreenSpaceEventHandler(v.scene.canvas);
    hoverHandler.setInputAction((movement: { endPosition: Cartesian2 }) => {
      try {
        const picked = v.scene.pick(movement.endPosition);
        if (picked?.id instanceof Entity) {
          const storm = useCyclonesStore.getState().storms.find((s) => s.id === picked.id.id);
          if (storm) {
            showTooltip({
              storm,
              screenX: movement.endPosition.x,
              screenY: movement.endPosition.y,
            });
            return;
          }
        }
        hideTooltip();
      } catch {
        hideTooltip();
      }
    }, ScreenSpaceEventType.MOUSE_MOVE);
    hoverHandlerRef.current = hoverHandler;

    // Click handler — only selects; the inspector owns fly-to / external links.
    const clickHandler = new ScreenSpaceEventHandler(v.scene.canvas);
    clickHandler.setInputAction((movement: { position: Cartesian2 }) => {
      try {
        const picked = v.scene.pick(movement.position);
        if (picked?.id instanceof Entity) {
          const storm = useCyclonesStore.getState().storms.find((s) => s.id === picked.id.id);
          if (storm) {
            useCyclonesStore.getState().setSelectedStorm(storm.id);
            return;
          }
        }
      } catch {
        // Ignore pick errors (e.g. during scene morphs).
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => {
      cleanup();
    };
  }, [viewer, cyclonesEnabled, isPlayback, cleanup, showTooltip, hideTooltip]);

  useEffect(() => {
    return () => {
      destroyTooltip();
    };
  }, [destroyTooltip]);

  return null;
}

function buildConeGraphics(storm: Storm, opacity: number): PolygonGraphics | undefined {
  const ring = storm.cone?.coordinates[0];
  if (!ring || ring.length < 3) return undefined;
  const flat: number[] = [];
  for (const pt of ring) {
    const lon = pt[0];
    const lat = pt[1];
    if (lon === undefined || lat === undefined) continue;
    flat.push(lon, lat);
  }
  if (flat.length < 6) return undefined; // need ≥3 positions
  const positions = Cartesian3.fromDegreesArray(flat);
  return new PolygonGraphics({
    hierarchy: new PolygonHierarchy(positions),
    material: new ColorMaterialProperty(CONE_FILL.withAlpha(CONE_FILL_ALPHA * opacity)),
    outline: true,
    outlineColor: CONE_OUTLINE.withAlpha(CONE_OUTLINE_ALPHA * opacity),
    outlineWidth: 2,
    heightReference: HeightReference.CLAMP_TO_GROUND,
  });
}

function buildTrackGraphics(storm: Storm, opacity: number): PolylineGraphics | undefined {
  // Draw from the current center through each forecast position (skipping a
  // forecast point that coincides with the current center, e.g. hour 0).
  const coords: number[] = [storm.lon, storm.lat];
  for (const p of storm.forecastTrack) {
    if (p.lon === storm.lon && p.lat === storm.lat) continue;
    coords.push(p.lon, p.lat);
  }
  if (coords.length < 4) return undefined; // need ≥2 points for a line
  const trackColor = Color.fromCssColorString(categoryMeta(storm.saffirSimpson).color);
  return new PolylineGraphics({
    positions: Cartesian3.fromDegreesArray(coords),
    width: TRACK_WIDTH,
    material: new PolylineDashMaterialProperty({
      color: trackColor.withAlpha(0.9 * opacity),
      dashLength: TRACK_DASH_LENGTH,
    }),
    clampToGround: true,
    classificationType: ClassificationType.BOTH,
  });
}

function createStormEntity(
  viewer: CesiumViewer,
  storm: Storm,
  opacity: number,
  selected: boolean,
): Entity {
  const cat = storm.saffirSimpson;
  const catColor = Color.fromCssColorString(categoryMeta(cat).color);

  return viewer.entities.add({
    id: storm.id,
    position: Cartesian3.fromDegrees(storm.lon, storm.lat, 0),
    billboard: new BillboardGraphics({
      image: getCycloneIcon(cat, selected),
      color: new Color(1, 1, 1, opacity),
      scale: markerScale(storm, selected),
      scaleByDistance: MARKER_SCALE_BY_DISTANCE,
      verticalOrigin: VerticalOrigin.CENTER,
      horizontalOrigin: HorizontalOrigin.CENTER,
      heightReference: HeightReference.CLAMP_TO_GROUND,
      // Finite threshold (not Infinity) so far-side storms are occluded by the
      // globe's bulk, while near markers float above terrain.
      disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
    }),
    label: new LabelGraphics({
      text: labelText(storm),
      font: '600 12px Inter, sans-serif',
      fillColor: catColor,
      outlineColor: Color.fromCssColorString('#0f172a').withAlpha(0.9),
      outlineWidth: 3,
      style: LabelStyle.FILL_AND_OUTLINE,
      verticalOrigin: VerticalOrigin.CENTER,
      horizontalOrigin: HorizontalOrigin.LEFT,
      pixelOffset: new Cartesian2(14, 0),
      heightReference: HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
    }),
    polygon: buildConeGraphics(storm, opacity),
    polyline: buildTrackGraphics(storm, opacity),
  });
}

function applyStormStyle(entity: Entity, storm: Storm, opacity: number, selected: boolean): void {
  const cat = storm.saffirSimpson;
  const catColor = Color.fromCssColorString(categoryMeta(cat).color);

  if (entity.billboard) {
    entity.billboard.image = new ConstantProperty(getCycloneIcon(cat, selected));
    entity.billboard.scale = new ConstantProperty(markerScale(storm, selected));
    entity.billboard.color = new ConstantProperty(new Color(1, 1, 1, opacity));
  }
  if (entity.polygon) {
    entity.polygon.material = new ColorMaterialProperty(CONE_FILL.withAlpha(CONE_FILL_ALPHA * opacity));
    entity.polygon.outlineColor = new ConstantProperty(CONE_OUTLINE.withAlpha(CONE_OUTLINE_ALPHA * opacity));
  }
  if (entity.polyline) {
    entity.polyline.material = new PolylineDashMaterialProperty({
      color: catColor.withAlpha(0.9 * opacity),
      dashLength: TRACK_DASH_LENGTH,
    });
  }
}
