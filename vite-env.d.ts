/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_CESIUM_ION_TOKEN: string;
  readonly VITE_DEFAULT_IMAGERY_ASSET_ID?: string;
  readonly VITE_FLIGHTS_API_BASE?: string;
  readonly VITE_CABLES_BASE_URL?: string;
  readonly VITE_EONET_BASE_URL?: string;
  readonly VITE_USGS_VOLCANO_BASE_URL?: string;
  readonly VITE_FIRMS_API_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** Custom Omniscope events for camera control */
interface OmniscopeFlyToPresetDetail {
  presetId: string;
}

interface OmniscopeFlyToCoordsDetail {
  longitude: number;
  latitude: number;
  height: number;
  heading?: number;
  pitch?: number;
  durationSeconds?: number;
}

interface OmniscopeCameraFollowCoordsDetail {
  lat: number;
  lon: number;
  height?: number;
  pitch?: number;
}

interface WindowEventMap {
  'omniscope:flyToPreset':           CustomEvent<OmniscopeFlyToPresetDetail>;
  'omniscope:flyToCoords':           CustomEvent<OmniscopeFlyToCoordsDetail>;
  'omniscope:aircraftSelected':      CustomEvent<{ icao24: string }>;
  'omniscope:selectSatellite':       CustomEvent<{ noradId: number }>;
  /** Toggle or set orbit mode. Omit `enabled` to toggle. */
  'omniscope:cameraOrbit':           CustomEvent<{ enabled?: boolean }>;
  /** Adjust camera pitch by `delta` degrees (+up / −down). */
  'omniscope:cameraTilt':            CustomEvent<{ delta: number }>;
  /** Adjust camera heading by `delta` degrees (clockwise). */
  'omniscope:cameraHeading':         CustomEvent<{ delta: number }>;
  /** Zoom in (+) or out (−). Magnitude doesn't matter, sign does. */
  'omniscope:cameraZoom':            CustomEvent<{ delta: number }>;
  /** Snap camera pitch to −90° (straight down / nadir view). */
  'omniscope:cameraLookDown':        CustomEvent<Record<string, never>>;
  /** Snap camera pitch to −15° (oblique horizon view). */
  'omniscope:cameraHorizon':         CustomEvent<Record<string, never>>;
  /** Capture current camera position into the bookmarks store. */
  'omniscope:cameraBookmarkSave':    CustomEvent<Record<string, never>>;
  /** Fly back to the previously saved bookmark. */
  'omniscope:cameraBookmarkRestore': CustomEvent<Record<string, never>>;
  /** Start follow mode — camera continuously tracks these coordinates. */
  'omniscope:cameraFollowCoords':    CustomEvent<OmniscopeCameraFollowCoordsDetail>;
  /** Stop follow mode and release the camera. */
  'omniscope:cameraFollowStop':      CustomEvent<Record<string, never>>;
  /** Toggle the unified search spotlight overlay. */
  'omniscope:toggleSearch':          CustomEvent<Record<string, never>>;
}
