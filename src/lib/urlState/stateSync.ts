/**
 * Shareable URL state — impure glue between the pure {@link codec} and the live
 * Zustand stores / Cesium camera / `window.location`.
 *
 * Responsibilities:
 *  - {@link captureShareState}: read the current scene into a {@link ShareState}
 *  - {@link applyShareState}: write a decoded {@link ShareState} back into stores
 *  - {@link restoreCamera}: fly the camera to a shared pose (via the event bus)
 *  - {@link subscribeToShareSources}: observe every store slice we serialize
 *  - read/write the URL hash and build a full share URL
 */
import { useAppStore } from '@/store/useAppStore';
import { useCablesStore } from '@/store/useCablesStore';
import { useDisplaySettingsStore } from '@/store/useDisplaySettingsStore';
import { useEonetStore } from '@/store/useEonetStore';
import { useEventsStore } from '@/store/useEventsStore';
import { useFlightsStore } from '@/store/useFlightsStore';
import { useGpsJamStore } from '@/store/useGpsJamStore';
import { useHeatmapStore } from '@/store/useHeatmapStore';
import { useLaunchesStore } from '@/store/useLaunchesStore';
import { useLightningStore } from '@/store/useLightningStore';
import { useNoFlyStore } from '@/store/useNoFlyStore';
import { useNwsStore } from '@/store/useNwsStore';
import { useQuakesStore } from '@/store/useQuakesStore';
import { useSatellitesStore } from '@/store/useSatellitesStore';
import { useShipsStore } from '@/store/useShipsStore';
import { useVolcanoesStore } from '@/store/useVolcanoesStore';
import { useWildfiresStore } from '@/store/useWildfiresStore';
import { encodeShareState } from './codec';
import { getCameraPose, setPendingCameraRestore } from './cameraBridge';
import {
  SHAREABLE_LAYER_IDS,
  type CameraPose,
  type ShareableLayerId,
  type ShareState,
} from './types';

/** Animation duration (seconds) when flying to a restored shared camera view. */
export const SHARE_RESTORE_FLY_SECONDS = 1.5;

interface LayerAccessor {
  get: () => boolean;
  set: (enabled: boolean) => void;
}

/**
 * Maps each shareable layer id to its store's enabled getter/setter. The
 * `Record<ShareableLayerId, …>` type guarantees (at compile time) that every
 * id in {@link SHAREABLE_LAYER_IDS} has an accessor here.
 *
 * Note the `no-fly-zones` outlier: its store uses the bare `enabled`/`setEnabled`
 * names rather than the `<name>Enabled`/`set<Name>Enabled` convention.
 */
const LAYER_ACCESSORS: Record<ShareableLayerId, LayerAccessor> = {
  flights: {
    get: () => useFlightsStore.getState().flightsEnabled,
    set: (v) => useFlightsStore.getState().setFlightsEnabled(v),
  },
  earthquakes: {
    get: () => useQuakesStore.getState().quakesEnabled,
    set: (v) => useQuakesStore.getState().setQuakesEnabled(v),
  },
  satellites: {
    get: () => useSatellitesStore.getState().satellitesEnabled,
    set: (v) => useSatellitesStore.getState().setSatellitesEnabled(v),
  },
  ships: {
    get: () => useShipsStore.getState().shipsEnabled,
    set: (v) => useShipsStore.getState().setShipsEnabled(v),
  },
  wildfires: {
    get: () => useWildfiresStore.getState().wildfiresEnabled,
    set: (v) => useWildfiresStore.getState().setWildfiresEnabled(v),
  },
  volcanoes: {
    get: () => useVolcanoesStore.getState().volcanoesEnabled,
    set: (v) => useVolcanoesStore.getState().setVolcanoesEnabled(v),
  },
  events: {
    get: () => useEventsStore.getState().eventsEnabled,
    set: (v) => useEventsStore.getState().setEventsEnabled(v),
  },
  eonet: {
    get: () => useEonetStore.getState().eonetEnabled,
    set: (v) => useEonetStore.getState().setEonetEnabled(v),
  },
  'nws-alerts': {
    get: () => useNwsStore.getState().nwsEnabled,
    set: (v) => useNwsStore.getState().setNwsEnabled(v),
  },
  launches: {
    get: () => useLaunchesStore.getState().launchesEnabled,
    set: (v) => useLaunchesStore.getState().setLaunchesEnabled(v),
  },
  lightning: {
    get: () => useLightningStore.getState().lightningEnabled,
    set: (v) => useLightningStore.getState().setLightningEnabled(v),
  },
  'traffic-heatmap': {
    get: () => useHeatmapStore.getState().heatmapEnabled,
    set: (v) => useHeatmapStore.getState().setHeatmapEnabled(v),
  },
  'submarine-cables': {
    get: () => useCablesStore.getState().cablesEnabled,
    set: (v) => useCablesStore.getState().setCablesEnabled(v),
  },
  'no-fly-zones': {
    get: () => useNoFlyStore.getState().enabled,
    set: (v) => useNoFlyStore.getState().setEnabled(v),
  },
  'gps-jamming': {
    get: () => useGpsJamStore.getState().gpsJamEnabled,
    set: (v) => useGpsJamStore.getState().setGpsJamEnabled(v),
  },
};

/**
 * The canonical, ordered set of toggleable data-layer ids — the universe every
 * "which layers are on" snapshot is built against (shared by the URL-state
 * share links AND the Saved Views feature). Re-exported from {@link SHAREABLE_LAYER_IDS}
 * so consumers have a single import site for the layer get/set helpers below.
 */
export const TOGGLEABLE_LAYER_IDS: readonly ShareableLayerId[] = SHAREABLE_LAYER_IDS;

/**
 * Read the ids of every toggleable layer whose enabled flag is currently ON,
 * in canonical order. The single source of truth for "which layers are on",
 * used by both the share-link capture and the Saved Views capture.
 */
export function getEnabledLayerIds(): ShareableLayerId[] {
  return SHAREABLE_LAYER_IDS.filter((id) => LAYER_ACCESSORS[id].get());
}

/**
 * Set a single toggleable layer's enabled flag via its store. Unknown ids
 * (not in {@link TOGGLEABLE_LAYER_IDS}) are ignored, so applying a persisted
 * snapshot that references a layer this build doesn't know is a safe no-op.
 *
 * @param id      Layer id to drive.
 * @param enabled Desired enabled state.
 */
export function setLayerEnabled(id: string, enabled: boolean): void {
  const accessor = LAYER_ACCESSORS[id as ShareableLayerId];
  if (accessor) accessor.set(enabled);
}

/** Read the current scene (stores + live camera) into a {@link ShareState}. */
export function captureShareState(): ShareState {
  const layers = SHAREABLE_LAYER_IDS.filter((id) => LAYER_ACCESSORS[id].get());

  const display = useDisplaySettingsStore.getState();
  const app = useAppStore.getState();
  const flights = useFlightsStore.getState();
  const ships = useShipsStore.getState();
  const events = useEventsStore.getState();

  const camera = getCameraPose() ?? undefined;

  const state: ShareState = {
    layers,
    globeMode: display.globeMode,
    renderQuality: display.renderQuality,
    sceneMode: app.sceneMode,
    loadAll: display.loadAllGlobally,
    flightMinKts: flights.minGroundSpeedKts,
    shipMinKts: ships.minSpeedKnots,
  };

  if (camera) state.camera = camera;

  if (events.eventsEnabled) {
    state.events = {
      acled: events.acledEnabled,
      gdacs: events.gdacsEnabled,
      gdelt: events.gdeltEnabled,
    };
  }

  return state;
}

/**
 * Apply a decoded {@link ShareState} to the live stores. Because a decoded
 * state represents an *exact view*, this is authoritative: layers not present
 * are turned off, and the cheap filters fall back to their defaults when the
 * (omitted-when-default) param is absent. Appearance presets are only applied
 * when present so a corrupt enum leaves the recipient's preference intact.
 *
 * Camera restore is handled separately by {@link restoreCamera} once the globe
 * is ready.
 */
export function applyShareState(state: ShareState): void {
  const enabled = new Set<ShareableLayerId>(state.layers);
  for (const id of SHAREABLE_LAYER_IDS) {
    LAYER_ACCESSORS[id].set(enabled.has(id));
  }

  // Event sub-sources: only meaningful (and only applied) when the master
  // Events layer is on and the link actually carried sub-source flags.
  if (state.events && enabled.has('events')) {
    const ev = useEventsStore.getState();
    ev.setAcledEnabled(state.events.acled);
    ev.setGdacsEnabled(state.events.gdacs);
    ev.setGdeltEnabled(state.events.gdelt);
  }

  const display = useDisplaySettingsStore.getState();
  if (state.globeMode) display.setGlobeMode(state.globeMode);
  if (state.renderQuality) display.setRenderQuality(state.renderQuality);
  display.setLoadAllGlobally(state.loadAll ?? false);

  if (state.sceneMode) useAppStore.getState().setSceneMode(state.sceneMode);

  useFlightsStore.getState().setMinGroundSpeedKts(state.flightMinKts ?? 0);
  useShipsStore.getState().setMinSpeedKnots(state.shipMinKts ?? 0);
}

/** Fly the camera to a restored shared pose via the camera event bus. */
export function restoreCamera(camera: CameraPose): void {
  setPendingCameraRestore(false);
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('omniscope:flyToCoords', {
      detail: {
        longitude: camera.longitude,
        latitude: camera.latitude,
        height: camera.height,
        heading: camera.heading,
        pitch: camera.pitch,
        durationSeconds: SHARE_RESTORE_FLY_SECONDS,
      },
    }),
  );
}

/**
 * Subscribe `listener` to every store slice that contributes to the share
 * state. Returns a single unsubscribe that detaches all of them. The camera is
 * observed separately (via the camera bridge) by the caller.
 */
export function subscribeToShareSources(listener: () => void): () => void {
  const unsubs = [
    useAppStore.subscribe(listener),
    useDisplaySettingsStore.subscribe(listener),
    useFlightsStore.subscribe(listener),
    useShipsStore.subscribe(listener),
    useQuakesStore.subscribe(listener),
    useSatellitesStore.subscribe(listener),
    useWildfiresStore.subscribe(listener),
    useVolcanoesStore.subscribe(listener),
    useEventsStore.subscribe(listener),
    useEonetStore.subscribe(listener),
    useNwsStore.subscribe(listener),
    useLaunchesStore.subscribe(listener),
    useLightningStore.subscribe(listener),
    useHeatmapStore.subscribe(listener),
    useCablesStore.subscribe(listener),
    useNoFlyStore.subscribe(listener),
    useGpsJamStore.subscribe(listener),
  ];
  return () => {
    for (const u of unsubs) u();
  };
}

/** Current URL hash fragment (without the leading `#`), or `''`. */
export function readLocationHash(): string {
  if (typeof window === 'undefined') return '';
  return window.location.hash.replace(/^#/, '');
}

/**
 * Write `state` to the URL hash via `history.replaceState` (no new history
 * entry). No-op when the encoded hash is unchanged, to avoid redundant writes.
 */
export function writeLocationHash(state: ShareState): void {
  if (typeof window === 'undefined') return;
  const hash = encodeShareState(state);
  const current = window.location.hash.replace(/^#/, '');
  if (current === hash) return;
  const { pathname, search } = window.location;
  const url = pathname + search + (hash ? `#${hash}` : '');
  window.history.replaceState(window.history.state, '', url);
}

/** Build a full, absolute share URL reflecting the current scene. */
export function buildShareUrl(): string {
  const hash = encodeShareState(captureShareState());
  if (typeof window === 'undefined') return `#${hash}`;
  const { origin, pathname, search } = window.location;
  return `${origin}${pathname}${search}#${hash}`;
}

/**
 * Copy `text` to the clipboard. Tries the async Clipboard API first, then falls
 * back to a hidden `<textarea>` + `execCommand('copy')` for insecure contexts /
 * older browsers. Returns whether the copy succeeded.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the legacy path.
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
