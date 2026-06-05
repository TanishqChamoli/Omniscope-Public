import { useRef, useEffect, useState, useCallback } from 'react';
import { Home } from 'lucide-react';
import { Viewer as ResiumViewer } from 'resium';
import {
  Cartesian3,
  Cartesian2,
  Cesium3DTileStyle,
  EllipsoidTerrainProvider,
  KeyboardEventModifier,
  Math as CesiumMath,
  SceneMode,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  Ellipsoid,
  type Viewer as CesiumViewer,
  type Cesium3DTileset,
} from 'cesium';
import {
  viewerConfig,
  hasCesiumToken,
  getTerrainProvider,
  getImageryProvider,
  togglePhotoreal3DTiles,
  applyImageryGrading,
  resolveGlobeModeGrading,
  globeModeForcesLighting,
  globeModeForcesTerrain,
  applyRenderQuality,
  requestRender,
} from '@/lib/cesium';
import { useAppStore } from '@/store/useAppStore';
import { useDisplaySettingsStore } from '@/store/useDisplaySettingsStore';
import { useFlightsStore } from '@/store/useFlightsStore';
import { useViewportStore } from '@/store/useViewportStore';
import { computeViewportGeometry } from '@/lib/viewport/cameraViewport';
import { publishCameraPose, hasPendingCameraRestore } from '@/lib/urlState';
import { useAreaScanStore } from '@/store/useAreaScanStore';
import { useDrawStore } from '@/store/useDrawStore';
import { useContextMenuStore } from '@/store/useContextMenuStore';
import { CameraController } from '@/components/camera/CameraController';
import { FlightLayer, FlightTrails, SelectedFlightTrail } from '@/components/flights';
import { SatelliteLayer, SatelliteFootprint, OrbitPath } from '@/components/satellites';
import { QuakeLayer } from '@/components/quakes';
import { VolcanoLayer } from '@/components/volcanoes';
import { NoFlyLayer } from '@/components/nofly';
import { AirspaceLayer } from '@/components/airspace';
import { TfrLayer } from '@/components/tfr';
import { GpsJamLayer } from '@/components/gpsjam';
import { EmergencySquawksLayer } from '@/components/emergency-squawks';
import { SurveillanceLayer } from '@/components/surveillance-aircraft';
import { CableLayer } from '@/components/cables';
import { PortsLayer } from '@/components/ports';
import { AirportsLayer } from '@/components/airports';
import { MilitaryBasesLayer } from '@/components/military-bases';
import { PowerPlantsLayer, NuclearLayer } from '@/components/power-plants';
import { PeeringDbLayer } from '@/components/peeringdb';
import { PipelinesLayer } from '@/components/pipelines';
import { WildfireLayer } from '@/components/wildfires';
import { ShipLayer, ShipTrails, SelectedShipTrail } from '@/components/ships';
import { SanctionsLayer } from '@/components/sanctions';
import { PlaybackLayer } from '@/components/playback';
import { EventLayer } from '@/components/events';
import { EonetLayer } from '@/components/eonet';
import { NwsAlertLayer } from '@/components/nws';
import { LaunchesLayer } from '@/components/launches';
import { CyclonesLayer } from '@/components/cyclones';
import { LightningLayer } from '@/components/lightning';
import { HeatmapLayer } from '@/components/heatmap';
import { AreaScanRadiusRing } from '@/components/area-scan';
import { DrawLayer } from '@/components/draw';
import { TectonicLayer } from '@/components/tectonic/TectonicLayer';
import { GibsLayer } from '@/components/gibs/GibsLayer';
import { AuroraLayer } from '@/components/aurora/AuroraLayer';

export function Globe() {
  const viewerRef = useRef<{ cesiumElement?: CesiumViewer }>(null);
  const [creditContainer, setCreditContainer] = useState<HTMLDivElement | null>(null);
  const setGlobeReady = useAppStore((s) => s.setGlobeReady);
  const globeReady = useAppStore((s) => s.globeReady);
  const photorealEnabled = useAppStore((s) => s.photorealEnabled);
  const setPhotorealLoading = useAppStore((s) => s.setPhotorealLoading);
  const terrainEnabled = useAppStore((s) => s.terrainEnabled);
  const imageryEnabled = useAppStore((s) => s.imageryEnabled);
  const lightingEnabled = useAppStore((s) => s.lightingEnabled);
  const sceneMode = useAppStore((s) => s.sceneMode);
  const imageryOpacity = useAppStore((s) => s.layerOpacity['imagery'] ?? 1);
  const photorealOpacity = useAppStore((s) => s.layerOpacity['photoreal'] ?? 1);
  const showPlaceLabels = useAppStore((s) => s.showPlaceLabels);

  // Area Scan: subscribe to mode flag so we can install/uninstall the Shift+Click handler
  const areaScanEnabled = useAreaScanStore((s) => s.areaScanEnabled);
  const setScanPoint = useAreaScanStore((s) => s.setScanPoint);

  // Draw tools (MEASURE / TRIPWIRE / GEOFENCE): subscribe to the active draw
  // mode so we can install/uninstall the globe click+move+key handlers while
  // drawing.
  const drawMode = useDrawStore((s) => s.mode);

  // Display settings — bloom, imagery grading, atmosphere tint
  const bloomEnabled = useDisplaySettingsStore((s) => s.bloomEnabled);
  const imageryGrading = useDisplaySettingsStore((s) => s.imageryGrading);
  const atmosphereTint = useDisplaySettingsStore((s) => s.atmosphereTint);
  // Globe appearance preset — drives imagery grading / terrain / lighting.
  const globeMode = useDisplaySettingsStore((s) => s.globeMode);
  // GPU render-quality preset — drives MSAA + resolutionScale via applyRenderQuality.
  const renderQuality = useDisplaySettingsStore((s) => s.renderQuality);

  const viewerInstanceRef = useRef<CesiumViewer | null>(null);
  const tilesetRef = useRef<Cesium3DTileset | null>(null);
  const initialTerrainApplied = useRef(false);
  const initialImageryApplied = useRef(false);
  // Tracks whether the camera is mid-move so the render-quality effect (and any
  // re-apply) honours the active "in-motion" downgrade instead of snapping to
  // full quality while the user is still panning/zooming.
  const cameraMovingRef = useRef(false);

  const handleReady = useCallback(
    async (viewer: CesiumViewer) => {
      viewerInstanceRef.current = viewer;

      viewer.scene.globe.showGroundAtmosphere = true;

      // Show atmosphere; hue/saturation/brightness shifts are applied reactively
      // via the atmosphereTint effect — start at Cesium defaults (all 0).
      if (viewer.scene.skyAtmosphere) {
        viewer.scene.skyAtmosphere.show = true;
      }

      viewer.scene.highDynamicRange = true;

      // Bloom starts disabled; the bloomEnabled reactive effect configures and
      // enables it when the user opts in.
      viewer.scene.postProcessStages.bloom.enabled = false;

      // ── GPU render quality (MSAA + HiDPI resolution scale) ───────────────
      // Driven by the user's render-quality preset (default 'balanced' = 2×
      // MSAA, resolutionScale capped at 1.5×). applyRenderQuality guards
      // msaaSupported (WebGL1 has no MSAA) and is re-invoked while the camera
      // moves to temporarily drop to the cheapest settings (see moveStart/
      // moveEnd below) and on preset change (reactive effect further down).
      applyRenderQuality(viewer, useDisplaySettingsStore.getState().renderQuality, false);

      // Fog enabled; density/minimumBrightness are applied reactively via the
      // atmosphereTint effect — start at Cesium defaults.
      viewer.scene.fog.enabled = true;

      viewer.camera.setView({
        destination: Cartesian3.fromDegrees(10.0, 45.0, 20_000_000),
        orientation: {
          heading: CesiumMath.toRadians(0),
          pitch: CesiumMath.toRadians(-90),
          roll: 0,
        },
      });

      if (hasCesiumToken) {
        const {
          terrainEnabled: initTerrain,
          imageryEnabled: initImagery,
          lightingEnabled: initLighting,
          showPlaceLabels: initShowPlaceLabels,
        } = useAppStore.getState();
        const { globeMode: initGlobeMode, imageryGrading: initGrading } =
          useDisplaySettingsStore.getState();

        // Terrain ON if the user enabled it OR the active mode forces elevation.
        // Request the dramatic mesh (vertex normals + water mask) whenever
        // lighting is (or will be) on, so hillshade/terminator shadows render.
        const wantTerrain = initTerrain || globeModeForcesTerrain(initGlobeMode);
        const wantDramatic =
          initLighting ||
          globeModeForcesLighting(initGlobeMode) ||
          globeModeForcesTerrain(initGlobeMode);

        if (wantTerrain) {
          const terrain = await getTerrainProvider(wantDramatic);
          if (viewer.isDestroyed()) return;
          if (terrain) {
            viewer.terrainProvider = terrain;
          }
        }
        initialTerrainApplied.current = true;

        if (initImagery) {
          const imageryProvider = await getImageryProvider(initShowPlaceLabels);
          if (viewer.isDestroyed()) return;
          if (imageryProvider) {
            viewer.imageryLayers.removeAll();
            viewer.imageryLayers.addImageryProvider(imageryProvider);
            applyImageryGrading(
              viewer.imageryLayers.get(0),
              resolveGlobeModeGrading(initGlobeMode, initGrading),
            );
          }
        } else {
          viewer.imageryLayers.removeAll();
        }
        initialImageryApplied.current = true;
      }

      // Skip the default fly-in when a shared link is restoring a camera view —
      // the URL-state hook flies to the shared pose once globeReady flips,
      // avoiding a competing double animation.
      if (!hasPendingCameraRestore()) {
        viewer.camera.flyTo({
          destination: Cartesian3.fromDegrees(12.0, 48.0, 12_000_000),
          orientation: {
            heading: CesiumMath.toRadians(355),
            pitch: CesiumMath.toRadians(-85),
            roll: 0,
          },
          duration: 3.5,
        });
      }

      setGlobeReady(true);

      // Update camera-derived state. Two consumers:
      //  1. flights store cameraCenter (legacy point-query center)
      //  2. viewport store bbox/center/radius — the single source of truth for
      //     viewport-bounded fetching + render culling (flights + ships).
      const updateCameraCenter = () => {
        if (viewer.isDestroyed()) return;
        const carto = viewer.camera.positionCartographic;
        if (carto) {
          const lat = CesiumMath.toDegrees(carto.latitude);
          const lon = CesiumMath.toDegrees(carto.longitude);
          useFlightsStore.getState().setCameraCenter(lat, lon);
          // Publish the live camera pose to the URL-state bridge so the
          // shareable-link writer can debounce-encode the current view.
          publishCameraPose({
            longitude: lon,
            latitude: lat,
            height: carto.height,
            heading: CesiumMath.toDegrees(viewer.camera.heading),
            pitch: CesiumMath.toDegrees(viewer.camera.pitch),
          });
        }
        useViewportStore.getState().setViewport(computeViewportGeometry(viewer));
      };

      // Publish the viewport on every settle (after inertia) AND on any
      // significant camera change. The `changed` listener is critical for the
      // initial 3.5 s fly-in: `moveEnd` does NOT fire until the camera finally
      // settles, so without `changed` the viewport store would hold a single
      // stale geometry for the whole fly-in — long enough for the first
      // flight/ship poll to cull/prune against the wrong view (ships, which are
      // pruned out of their store, then stay gone until a later reset). Tracking
      // `changed` keeps bbox/wholeGlobe current the entire time. Downstream
      // refetches are debounced, so this never spams the upstream APIs.
      viewer.camera.moveEnd.addEventListener(updateCameraCenter);
      viewer.camera.changed.addEventListener(updateCameraCenter);
      // Fire more readily than the 50%-change default so the fly-in is tracked.
      viewer.camera.percentageChanged = 0.1;
      updateCameraCenter();

      // ── Dynamic resolution ───────────────────────────────────────────────
      // Drop GPU quality to the cheapest tier (MSAA off, native resolution)
      // while the camera is actively moving — pan, zoom, drag, or fly — then
      // restore the user's render-quality preset when it settles. This removes
      // the per-frame fill-rate heaviness felt during interaction while keeping
      // crisp stills. moveStart/moveEnd also bracket the initial 3.5 s fly-in.
      viewer.camera.moveStart.addEventListener(() => {
        cameraMovingRef.current = true;
        applyRenderQuality(viewer, useDisplaySettingsStore.getState().renderQuality, true);
      });
      viewer.camera.moveEnd.addEventListener(() => {
        cameraMovingRef.current = false;
        applyRenderQuality(viewer, useDisplaySettingsStore.getState().renderQuality, false);
      });

      // Safety retry: on the very first frames the camera may not yet resolve a
      // finite view rectangle (globe/tiles still initializing). Re-publish on a
      // short timer until `computeViewRectangle` returns a defined rectangle (or
      // a bounded number of attempts elapse), guaranteeing the store holds a
      // sane viewport before the first poll runs even if no camera event fired.
      let viewportRetries = 0;
      const MAX_VIEWPORT_RETRIES = 40; // ~6 s @ 150 ms
      const viewportRetryTimer = setInterval(() => {
        if (viewer.isDestroyed()) {
          clearInterval(viewportRetryTimer);
          return;
        }
        updateCameraCenter();
        viewportRetries += 1;
        const resolved = !!viewer.camera.computeViewRectangle(viewer.scene.globe.ellipsoid);
        if (resolved || viewportRetries >= MAX_VIEWPORT_RETRIES) {
          clearInterval(viewportRetryTimer);
        }
      }, 150);
    },
    [setGlobeReady]
  );

  // Poll for viewer readiness (resium populates cesiumElement asynchronously)
  useEffect(() => {
    let frame = 0;
    let cancelled = false;

    const waitForViewer = () => {
      if (cancelled) return;
      const viewer = viewerRef.current?.cesiumElement;
      if (viewer && !viewer.isDestroyed()) {
        handleReady(viewer);
        return;
      }
      frame = requestAnimationFrame(waitForViewer);
    };

    frame = requestAnimationFrame(waitForViewer);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [handleReady]);

  // Reactive terrain toggle. Terrain is ON when the user enables it OR the
  // active globe mode forces elevation ('terrain'). The dramatic mesh (vertex
  // normals + water mask) is requested whenever lighting is on (user toggle,
  // 'dayNight' mode) or 'terrain' mode is active, so hillshade/terminator
  // shadows render. ELEVATION (this effect) stays decoupled from LIGHTING
  // (the effect below) so the two compose.
  useEffect(() => {
    if (!globeReady) return;
    if (!initialTerrainApplied.current) return;
    const viewer = viewerInstanceRef.current;
    if (!viewer || viewer.isDestroyed()) return;

    let cancelled = false;

    const wantTerrain = terrainEnabled || globeModeForcesTerrain(globeMode);
    const wantDramatic =
      lightingEnabled || globeModeForcesLighting(globeMode) || globeModeForcesTerrain(globeMode);

    const applyTerrain = async () => {
      if (wantTerrain) {
        const terrain = await getTerrainProvider(wantDramatic);
        if (cancelled || viewer.isDestroyed()) return;
        if (terrain) {
          viewer.terrainProvider = terrain;
        }
      } else {
        viewer.terrainProvider = new EllipsoidTerrainProvider();
      }
      if (!cancelled) requestRender(viewer);
    };

    applyTerrain();
    return () => { cancelled = true; };
  }, [terrainEnabled, lightingEnabled, globeMode, globeReady]);

  // Reactive lighting toggle (day/night terminator). Lighting is ON when the
  // user enables it OR the active globe mode forces it ('dayNight'). Terrain
  // shadows depend on the terrain provider's vertex normals, which the terrain
  // effect above re-applies whenever lighting/mode changes.
  useEffect(() => {
    if (!globeReady) return;
    const viewer = viewerInstanceRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    viewer.scene.globe.enableLighting = lightingEnabled || globeModeForcesLighting(globeMode);
    requestRender(viewer);
  }, [lightingEnabled, globeMode, globeReady]);

  // Reactive imagery toggle
  useEffect(() => {
    if (!globeReady) return;
    if (!initialImageryApplied.current) return;
    const viewer = viewerInstanceRef.current;
    if (!viewer || viewer.isDestroyed()) return;

    let cancelled = false;

    const applyImagery = async () => {
      if (imageryEnabled) {
        const imageryProvider = await getImageryProvider(showPlaceLabels);
        if (cancelled || viewer.isDestroyed()) return;
        if (imageryProvider) {
          viewer.imageryLayers.removeAll();
          viewer.imageryLayers.addImageryProvider(imageryProvider);
          const { globeMode: gm, imageryGrading: ig } = useDisplaySettingsStore.getState();
          applyImageryGrading(
            viewer.imageryLayers.get(0),
            resolveGlobeModeGrading(gm, ig),
          );
        }
      } else {
        viewer.imageryLayers.removeAll();
      }
    };

    applyImagery();
    return () => { cancelled = true; };
  }, [imageryEnabled, showPlaceLabels, globeReady]);

  // Handle photoreal 3D tiles toggle (waits for viewer readiness via globeReady)
  useEffect(() => {
    if (!globeReady) return;
    const viewer = viewerInstanceRef.current;
    if (!viewer || viewer.isDestroyed()) return;

    // Skip the loading flash for the initial no-op (off + nothing loaded)
    if (!photorealEnabled && !tilesetRef.current) return;

    let cancelled = false;

    const toggle = async () => {
      setPhotorealLoading(true);
      const result = await togglePhotoreal3DTiles(viewer, photorealEnabled, tilesetRef.current);
      if (cancelled) {
        // A newer toggle superseded this one. If we loaded a tileset anyway,
        // remove the orphan so it doesn't render/leak with no reference.
        if (result && !viewer.isDestroyed()) {
          viewer.scene.primitives.remove(result);
          if (!result.isDestroyed()) result.destroy();
        }
        return;
      }
      tilesetRef.current = result;
      setPhotorealLoading(false);
    };

    toggle();

    return () => {
      cancelled = true;
    };
  }, [photorealEnabled, globeReady, setPhotorealLoading]);

  // Reactive scene mode morph
  useEffect(() => {
    if (!globeReady) return;
    const viewer = viewerInstanceRef.current;
    if (!viewer || viewer.isDestroyed()) return;

    const duration = 1.0;
    const currentMode = viewer.scene.mode;

    if (sceneMode === '3D' && currentMode !== SceneMode.SCENE3D) {
      viewer.scene.morphTo3D(duration);
    } else if (sceneMode === '2.5D' && currentMode !== SceneMode.COLUMBUS_VIEW) {
      viewer.scene.morphToColumbusView(duration);
    } else if (sceneMode === '2D' && currentMode !== SceneMode.SCENE2D) {
      viewer.scene.morphTo2D(duration);
    }
  }, [sceneMode, globeReady]);

  // Reactive imagery opacity
  useEffect(() => {
    if (!globeReady) return;
    const viewer = viewerInstanceRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    const layers = viewer.imageryLayers;
    if (layers.length > 0) {
      layers.get(0).alpha = imageryOpacity;
    }
  }, [imageryOpacity, globeReady]);

  // Reactive photoreal 3D tiles opacity
  useEffect(() => {
    if (!globeReady) return;
    const tileset = tilesetRef.current;
    if (!tileset || tileset.isDestroyed()) return;

    if (photorealOpacity < 0.05) {
      tileset.show = false;
    } else {
      tileset.show = true;
      tileset.style = new Cesium3DTileStyle({
        color: `color('#ffffff', ${photorealOpacity})`,
      });
    }
  }, [photorealOpacity, globeReady]);

  // ── Area Scan globe click handler ──────────────────────────────────────────
  // When Area Scan mode is active, SHIFT+LEFT_CLICK on the globe surface places
  // or moves the scan center. Plain LEFT_CLICK remains free for entity selection.
  // Handler is installed/uninstalled whenever areaScanEnabled changes.
  useEffect(() => {
    if (!globeReady) return;
    if (!areaScanEnabled) return;

    const viewer = viewerInstanceRef.current;
    if (!viewer || viewer.isDestroyed()) return;

    const handler = new ScreenSpaceEventHandler(viewer.scene.canvas);
    handler.setInputAction((click: { position: Cartesian2 }) => {
      try {
        // pickEllipsoid: ignores terrain height, returns WGS-84 surface point.
        const earthPos = viewer.camera.pickEllipsoid(click.position, Ellipsoid.WGS84);
        if (!earthPos) return;

        const carto = Ellipsoid.WGS84.cartesianToCartographic(earthPos);
        const lat = CesiumMath.toDegrees(carto.latitude);
        const lon = CesiumMath.toDegrees(carto.longitude);
        setScanPoint({ lat, lon });
      } catch {
        // Ignore pick errors (e.g., during scene morphs)
      }
    }, ScreenSpaceEventType.LEFT_CLICK, KeyboardEventModifier.SHIFT);

    return () => {
      if (!handler.isDestroyed()) handler.destroy();
    };
  }, [globeReady, areaScanEnabled, setScanPoint]);

  // ── Draw tools globe interaction (MEASURE / TRIPWIRE / GEOFENCE) ────────────
  // While a draw mode is active this installs a modal click/move/key handler:
  //   • LEFT_CLICK        → pick the ellipsoid point and append a vertex
  //   • MOUSE_MOVE        → update the rubber-band cursor preview
  //   • LEFT_DOUBLE_CLICK → finish (drops the duplicate vertex the double-click
  //                          adds, then commits the path / closes the polygon)
  //   • Enter finish · Backspace undo · Esc cancel (window keydown)
  // The handler is tool-agnostic: commitDraft routes the finished path to the
  // active tool's store and enforces its own minimum vertex count
  // (MIN_VERTICES — 2 for the line tools, 3 for the geofence polygon).
  // The handler ONLY exists while drawMode !== 'none', so normal entity
  // selection (each layer's own LEFT_CLICK) is untouched when not drawing —
  // the same self-guarding approach Area Scan uses for its Shift+Click.
  useEffect(() => {
    if (!globeReady) return;
    if (drawMode === 'none') return;

    const viewer = viewerInstanceRef.current;
    if (!viewer || viewer.isDestroyed()) return;

    const pickLatLon = (pos: Cartesian2): { lat: number; lon: number } | null => {
      const earth = viewer.camera.pickEllipsoid(pos, Ellipsoid.WGS84);
      if (!earth) return null;
      const carto = Ellipsoid.WGS84.cartesianToCartographic(earth);
      return {
        lat: CesiumMath.toDegrees(carto.latitude),
        lon: CesiumMath.toDegrees(carto.longitude),
      };
    };

    const handler = new ScreenSpaceEventHandler(viewer.scene.canvas);

    handler.setInputAction((click: { position: Cartesian2 }) => {
      try {
        const ll = pickLatLon(click.position);
        if (ll) useDrawStore.getState().addVertex(ll);
      } catch {
        // Ignore pick errors (e.g., during scene morphs)
      }
    }, ScreenSpaceEventType.LEFT_CLICK);

    handler.setInputAction((move: { endPosition: Cartesian2 }) => {
      try {
        useDrawStore.getState().setCursor(pickLatLon(move.endPosition));
      } catch {
        // Ignore pick errors
      }
    }, ScreenSpaceEventType.MOUSE_MOVE);

    handler.setInputAction(() => {
      const { draft, undoVertex, commitDraft } = useDrawStore.getState();
      // A double-click fires two LEFT_CLICKs first; drop the near-duplicate
      // trailing vertex (only when ≥ 3 so ≥ 2 remain) before committing.
      if (draft.length >= 3) undoVertex();
      commitDraft();
    }, ScreenSpaceEventType.LEFT_DOUBLE_CLICK);

    const onKeyDown = (e: KeyboardEvent) => {
      const { undoVertex, commitDraft, setMode } = useDrawStore.getState();
      if (e.key === 'Escape') {
        setMode('none');
      } else if (e.key === 'Enter') {
        commitDraft();
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        undoVertex();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    document.body.classList.add('draw-mode-active');

    return () => {
      if (!handler.isDestroyed()) handler.destroy();
      window.removeEventListener('keydown', onKeyDown);
      document.body.classList.remove('draw-mode-active');
      // Drop any dangling rubber-band cursor when leaving draw mode.
      useDrawStore.getState().setCursor(null);
    };
  }, [globeReady, drawMode]);

  // ── Right-click context menu ────────────────────────────────────────────────
  // RIGHT_CLICK on the globe pops a small action menu at the cursor (Copy
  // coords / Fly here / Drop tripwire / Start geofence / Eyes on this point).
  // The handler is ALWAYS active once the globe is ready — RIGHT_CLICK is a
  // distinct event type from the LEFT_CLICK handlers used by per-layer entity
  // selection, Area Scan's Shift+Click, and the Draw tools, so they coexist
  // freely.
  //
  // Picking strategy: prefer `scene.pickPosition` so the menu reports the true
  // terrain / 3D-tile height under the cursor; fall back to `camera.pickEllipsoid`
  // when the right-click lands on the sky beyond the limb (pickPosition returns
  // undefined there) so the menu still opens with a usable lat/lon.
  //
  // We also install a `contextmenu` listener on the canvas to suppress the
  // browser's native right-click menu over the globe.
  useEffect(() => {
    if (!globeReady) return;
    const viewer = viewerInstanceRef.current;
    if (!viewer || viewer.isDestroyed()) return;

    const canvas = viewer.scene.canvas;
    const handler = new ScreenSpaceEventHandler(canvas);

    handler.setInputAction((click: { position: Cartesian2 }) => {
      try {
        // Try terrain-aware pick first; fall back to ellipsoid if it misses.
        let cartesian = viewer.scene.pickPosition(click.position) as Cartesian3 | undefined;
        let height: number | null = null;
        if (!cartesian) {
          const fallback = viewer.camera.pickEllipsoid(click.position, Ellipsoid.WGS84);
          if (!fallback) {
            // Click on empty sky: nothing to act on, leave any open menu untouched.
            return;
          }
          cartesian = fallback;
        } else {
          // pickPosition succeeded — height is meaningful (terrain / tileset top).
          const c = Ellipsoid.WGS84.cartesianToCartographic(cartesian);
          height = c.height;
        }

        const carto = Ellipsoid.WGS84.cartesianToCartographic(cartesian);
        const lat = CesiumMath.toDegrees(carto.latitude);
        const lon = CesiumMath.toDegrees(carto.longitude);

        // Convert canvas-relative pick coords to viewport (clientX/Y) so the
        // menu component can position itself with `position: fixed` directly.
        const rect = canvas.getBoundingClientRect();
        const clientX = rect.left + click.position.x;
        const clientY = rect.top + click.position.y;

        useContextMenuStore.getState().openMenu({
          x: clientX,
          y: clientY,
          lat,
          lon,
          height,
        });
      } catch {
        // Pick errors during scene morphs — no-op; the menu stays as it was.
      }
    }, ScreenSpaceEventType.RIGHT_CLICK);

    // Suppress the browser's native context menu over the globe canvas, so the
    // popup we just opened isn't immediately covered by the OS menu.
    const onCanvasContextMenu = (e: Event) => e.preventDefault();
    canvas.addEventListener('contextmenu', onCanvasContextMenu);

    return () => {
      if (!handler.isDestroyed()) handler.destroy();
      canvas.removeEventListener('contextmenu', onCanvasContextMenu);
    };
  }, [globeReady]);

  // Reactive bloom toggle
  useEffect(() => {
    if (!globeReady) return;
    const viewer = viewerInstanceRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    const bloom = viewer.scene.postProcessStages.bloom;
    if (bloomEnabled) {
      bloom.uniforms.glowOnly = false;
      bloom.uniforms.contrast = 64;
      bloom.uniforms.brightness = 0.3;
      bloom.uniforms.delta = 1.0;
      bloom.uniforms.sigma = 3.78;
      bloom.uniforms.stepSize = 1.0;
      bloom.enabled = true;
    } else {
      bloom.enabled = false;
    }
    requestRender(viewer);
  }, [bloomEnabled, globeReady]);

  // Reactive render-quality preset. Re-applies MSAA + resolutionScale (and the
  // FXAA pass) when the user changes the Display-panel quality picker. Honours
  // the current camera-moving state so a mid-pan change doesn't snap the scene
  // to full quality while the user is still interacting. applyRenderQuality
  // calls requestRender so the change is visible under requestRenderMode.
  useEffect(() => {
    if (!globeReady) return;
    const viewer = viewerInstanceRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    applyRenderQuality(viewer, renderQuality, cameraMovingRef.current);
  }, [renderQuality, globeReady]);

  // Reactive basemap grading — SINGLE writer of imagery-layer grading. The
  // effective grade composes the active globe mode's floor ('dark' → strong,
  // 'midnight' → midnight) with the user's Display-panel imageryGrading, so
  // switching modes re-grades the existing layer (no provider reload needed).
  // The imagery effect above re-applies the same resolved grade on reload.
  useEffect(() => {
    if (!globeReady) return;
    const viewer = viewerInstanceRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    const layers = viewer.imageryLayers;
    if (layers.length > 0) {
      applyImageryGrading(layers.get(0), resolveGlobeModeGrading(globeMode, imageryGrading));
      requestRender(viewer);
    }
  }, [globeMode, imageryGrading, globeReady]);

  // Reactive atmosphere tint — applies/reverts cyan-teal shift + fog tuning.
  useEffect(() => {
    if (!globeReady) return;
    const viewer = viewerInstanceRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    if (atmosphereTint) {
      if (viewer.scene.skyAtmosphere) {
        viewer.scene.skyAtmosphere.hueShift = -0.05;
        viewer.scene.skyAtmosphere.saturationShift = 0.15;
        viewer.scene.skyAtmosphere.brightnessShift = 0.15;
      }
      viewer.scene.fog.density = 0.0001;
      viewer.scene.fog.minimumBrightness = 0.0;
    } else {
      // Restore Cesium defaults
      if (viewer.scene.skyAtmosphere) {
        viewer.scene.skyAtmosphere.hueShift = 0.0;
        viewer.scene.skyAtmosphere.saturationShift = 0.0;
        viewer.scene.skyAtmosphere.brightnessShift = 0.0;
      }
      viewer.scene.fog.density = 2e-4;
      viewer.scene.fog.minimumBrightness = 0.03;
    }
    requestRender(viewer);
  }, [atmosphereTint, globeReady]);

  return (
    <>
      {/* Off-screen container so Cesium renders credits without an on-screen overlay */}
      <div
        ref={setCreditContainer}
        style={{ position: 'absolute', left: '-9999px', top: '-9999px' }}
      />
      {creditContainer && (
        <ResiumViewer
          ref={viewerRef as React.RefObject<never>}
          full
          {...viewerConfig}
          creditContainer={creditContainer}
        >
          <CameraController />
          <FlightLayer />
          <FlightTrails />
          <SelectedFlightTrail />
          <SatelliteLayer />
          <SatelliteFootprint />
          <OrbitPath />
          <QuakeLayer />
          <VolcanoLayer />
          <NoFlyLayer />
          <AirspaceLayer />
          <TfrLayer />
          <GpsJamLayer />
          <EmergencySquawksLayer />
          <SurveillanceLayer />
          <SanctionsLayer />
          <CableLayer />
          <PortsLayer />
          <AirportsLayer />
          <MilitaryBasesLayer />
          <PowerPlantsLayer />
          <NuclearLayer />
          <PeeringDbLayer />
          <PipelinesLayer />
          <WildfireLayer />
          <TectonicLayer />
          <GibsLayer />
          <AuroraLayer />
          <EventLayer />
          <EonetLayer />
          <NwsAlertLayer />
          <CyclonesLayer />
          <LaunchesLayer />
          <LightningLayer />
          <HeatmapLayer />
          <ShipLayer />
          <ShipTrails />
          <SelectedShipTrail />
          <PlaybackLayer />
          <AreaScanRadiusRing />
          <DrawLayer />
        </ResiumViewer>
      )}
      {/* Reset-view button — flies camera back to the default globe overview */}
      {globeReady && (
        <button
          onClick={() =>
            window.dispatchEvent(
              new CustomEvent('omniscope:flyToPreset', {
                detail: { presetId: 'globe-overview' },
              }),
            )
          }
          className="fixed right-4 top-[58px] z-40 flex h-8 w-8 items-center justify-center rounded border border-[--border-subtle] bg-[--bg-panel]/90 text-[--text-muted] backdrop-blur-sm transition-colors hover:border-[--accent-amber] hover:text-[--accent-amber]"
          title="Reset view to globe overview (R)"
          aria-label="Reset camera to globe overview"
        >
          <Home size={14} />
        </button>
      )}
      {!hasCesiumToken && (
        <div className="fixed bottom-4 right-4 z-50 rounded border border-[--border-subtle] bg-[--bg-panel]/90 px-3 py-2 font-mono text-xs text-[--text-muted] backdrop-blur-sm">
          ⚠ No Cesium Ion token — terrain disabled.{' '}
          <a
            href="https://ion.cesium.com/tokens"
            target="_blank"
            rel="noreferrer"
            className="text-[--accent-cyan] underline"
          >
            Get one free
          </a>
        </div>
      )}
    </>
  );
}
