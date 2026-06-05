/**
 * AIS Stream WebSocket client with auto-reconnect and exponential backoff.
 *
 * Connects to our backend proxy at `/api/ais` which relays to
 * `wss://stream.aisstream.io/v0/stream` and injects the server-side API key.
 * The client never sees the key — it only sends bounding-box subscriptions.
 *
 * This file also exposes the HTTP polling client (`fetchShipsGlobal`) used by
 * `useAisStream` to read the server-side in-memory cache at `/api/ships/global`.
 * The WS relay is kept for backwards compatibility; the frontend now uses HTTP
 * polling instead so the server-side cache survives browser reloads.
 *
 * @see https://aisstream.io/documentation
 */

import type { AisStreamMessage, Ship, ShipType } from './types';
import type { Bbox } from '@/lib/viewport/bbox';

const MIN_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;
const BACKOFF_FACTOR = 2;

/**
 * Build the WebSocket URL for our AIS proxy, derived from the page origin so
 * it works on both http (dev) and https (prod) automatically.
 */
function getProxyWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/api/ais`;
}

/**
 * Build the subscription message sent to the AIS proxy.
 *
 * The API key is intentionally absent — the proxy injects it server-side.
 * Callers may supply custom bounding boxes; the default is global coverage.
 *
 * @param boundingBoxes - Array of `[[minLat, minLon], [maxLat, maxLon]]` boxes
 * @returns JSON string ready to send over the WebSocket
 */
export function buildSubscribeMessage(
  boundingBoxes: number[][][] = [[[-90, -180], [90, 180]]],
): string {
  return JSON.stringify({
    BoundingBoxes: boundingBoxes,
    FilterMessageTypes: ['PositionReport'],
  });
}

export interface AisStreamClientOptions {
  onMessage: (msg: AisStreamMessage) => void;
  onStateChange: (state: 'connecting' | 'open' | 'closed' | 'error') => void;
}

export interface AisStreamClient {
  connect: () => void;
  disconnect: () => void;
  isConnected: () => boolean;
}

/**
 * Create an AIS Stream WebSocket client with auto-reconnect.
 *
 * Connects to the local `/api/ais` proxy (not the upstream directly).
 * The proxy is responsible for injecting the API key and relaying messages.
 *
 * @param options - Message handler and state change callback
 * @returns Client instance with connect/disconnect methods
 */
export function createAisStreamClient(options: AisStreamClientOptions): AisStreamClient {
  const { onMessage, onStateChange } = options;

  let ws: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let backoffMs = MIN_BACKOFF_MS;
  let intentionalClose = false;

  const textDecoder = new TextDecoder();

  function handleText(text: string) {
    try {
      const data = JSON.parse(text) as AisStreamMessage;
      if (data.MessageType === 'PositionReport' && data.MetaData && data.Message?.PositionReport) {
        onMessage(data);
      }
    } catch {
      // Ignore malformed messages
    }
  }

  function clearReconnectTimer() {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function scheduleReconnect() {
    if (intentionalClose) return;
    clearReconnectTimer();
    reconnectTimer = setTimeout(() => {
      connect();
    }, backoffMs);
    backoffMs = Math.min(backoffMs * BACKOFF_FACTOR, MAX_BACKOFF_MS);
  }

  function connect() {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    intentionalClose = false;
    onStateChange('connecting');

    try {
      ws = new WebSocket(getProxyWsUrl());
      // AIS Stream delivers messages as binary frames. Request ArrayBuffers so
      // they can be decoded to text synchronously (the default "blob" type would
      // make JSON.parse(event.data) produce "[object Blob]" and silently fail).
      ws.binaryType = 'arraybuffer';
    } catch {
      onStateChange('error');
      scheduleReconnect();
      return;
    }

    ws.onopen = () => {
      backoffMs = MIN_BACKOFF_MS;
      onStateChange('open');
      // The proxy injects APIKey before forwarding — we only send bounding boxes.
      ws!.send(buildSubscribeMessage());
    };

    ws.onmessage = (event: MessageEvent) => {
      const raw = event.data as unknown;
      if (typeof raw === 'string') {
        handleText(raw);
      } else if (raw instanceof ArrayBuffer) {
        handleText(textDecoder.decode(raw));
      } else if (typeof Blob !== 'undefined' && raw instanceof Blob) {
        // Fallback if the environment ignored binaryType and delivered a Blob.
        raw.text().then(handleText).catch(() => {});
      }
    };

    ws.onerror = () => {
      onStateChange('error');
    };

    ws.onclose = () => {
      ws = null;
      if (!intentionalClose) {
        onStateChange('closed');
        scheduleReconnect();
      } else {
        onStateChange('closed');
      }
    };
  }

  function disconnect() {
    intentionalClose = true;
    clearReconnectTimer();
    if (ws) {
      ws.onclose = null;
      ws.onerror = null;
      ws.onmessage = null;
      ws.close();
      ws = null;
    }
    onStateChange('closed');
  }

  function isConnected(): boolean {
    return ws !== null && ws.readyState === WebSocket.OPEN;
  }

  return { connect, disconnect, isConnected };
}

// ---------------------------------------------------------------------------
// HTTP polling client — /api/ships/global
// ---------------------------------------------------------------------------

/** Shape of a single vessel entry in the /api/ships/global response. */
export interface ShipsGlobalEntry {
  mmsi: string;
  name: string;
  lat: number;
  lon: number;
  sog: number;
  cog: number;
  heading: number;
  navStatus: number;
  shipType: string;
  /** Provenance tag — `'ais'` (live) or `'vesselfinder'` (supplementary snapshot). */
  source?: 'ais' | 'vesselfinder';
  /** Epoch ms of the vessel's last AIS position report (server-side). */
  lastUpdate: number;
  // Static enrichment — only present when received via ShipStaticData messages.
  flag?: string;
  imo?: number;
  callSign?: string;
  lengthM?: number;
  widthM?: number;
  draughtM?: number;
  destination?: string;
  eta?: string;
  // Anomaly flags — only present when the server flagged the vessel.
  impossibleSpeed?: boolean;
  impliedSpeedKn?: number;
  wentDark?: boolean;
}

/** Shape of the /api/ships/global response envelope. */
export interface ShipsGlobalResponse {
  ships: ShipsGlobalEntry[];
  total: number;
  updatedAt: string | null;
  queriedAt: number;
}

const VALID_SHIP_TYPES: ReadonlySet<ShipType> = new Set([
  'cargo', 'tanker', 'passenger', 'fishing', 'tug',
  'military', 'sailing', 'pleasure', 'hsc', 'other',
]);

function toShipType(v: unknown): ShipType {
  return (typeof v === 'string' && VALID_SHIP_TYPES.has(v as ShipType))
    ? (v as ShipType)
    : 'other';
}

/**
 * Parse the raw JSON from `/api/ships/global` into a typed `Ship[]`.
 *
 * Validates each field defensively — the server is co-located and trusted,
 * but invalid entries (e.g. if the cache is partially written) are skipped
 * rather than crashing the store update.
 *
 * @param data - Raw parsed JSON from the API (unknown shape)
 * @returns Array of normalized `Ship` objects ready for `useShipsStore.upsertShips`
 */
export function parseShipsGlobalResponse(data: unknown): Ship[] {
  if (!data || typeof data !== 'object') return [];
  const d = data as { ships?: unknown };
  if (!Array.isArray(d.ships)) return [];

  const now = Date.now();
  const result: Ship[] = [];

  for (const item of d.ships) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;

    const mmsi = typeof s.mmsi === 'string' ? s.mmsi : String(s.mmsi ?? '');
    if (!mmsi) continue;

    const lat = Number(s.lat);
    const lon = Number(s.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    result.push({
      mmsi,
      name: typeof s.name === 'string' ? s.name : '',
      lat,
      lon,
      sog: Number.isFinite(Number(s.sog)) ? Number(s.sog) : 0,
      cog: Number.isFinite(Number(s.cog)) ? Number(s.cog) : 0,
      heading: Number.isFinite(Number(s.heading)) ? Number(s.heading) : 0,
      lastUpdate: typeof s.lastUpdate === 'number' ? s.lastUpdate : now,
      shipType: toShipType(s.shipType),
      navStatus: typeof s.navStatus === 'number' ? s.navStatus : 15,
      // Provenance tag — pass through when the server marks the vessel as a
      // VesselFinder gap-fill; otherwise default to live AIS.
      source: s.source === 'vesselfinder' ? 'vesselfinder' : 'ais',
      // Optional static fields — pass through when present and valid.
      ...(typeof s.flag === 'string' && s.flag ? { flag: s.flag } : {}),
      ...(typeof s.imo === 'number' && Number.isFinite(s.imo) && s.imo > 0 ? { imo: s.imo } : {}),
      ...(typeof s.callSign === 'string' && s.callSign ? { callSign: s.callSign } : {}),
      ...(typeof s.lengthM === 'number' && s.lengthM > 0 ? { lengthM: s.lengthM } : {}),
      ...(typeof s.widthM === 'number' && s.widthM > 0 ? { widthM: s.widthM } : {}),
      ...(typeof s.draughtM === 'number' && s.draughtM > 0 ? { draughtM: s.draughtM } : {}),
      ...(typeof s.destination === 'string' && s.destination ? { destination: s.destination } : {}),
      ...(typeof s.eta === 'string' && s.eta ? { eta: s.eta } : {}),
      // Anomaly flags — pass through when the server flagged the vessel.
      ...(s.impossibleSpeed === true ? { impossibleSpeed: true } : {}),
      ...(typeof s.impliedSpeedKn === 'number' && Number.isFinite(s.impliedSpeedKn) ? { impliedSpeedKn: s.impliedSpeedKn } : {}),
      ...(s.wentDark === true ? { wentDark: true } : {}),
    });
  }

  return result;
}

/** Options for {@link fetchShipsGlobal}. All optional — absent = full global set. */
export interface FetchShipsGlobalOptions {
  /**
   * Viewport bounding box to scope the query. When provided, the server filters
   * its cache to this box (antimeridian-aware) before serializing, cutting the
   * payload dramatically. Omit for a whole-globe fetch.
   */
  bbox?: Bbox | null;
  /** Server-side cap on the number of vessels returned (payload safety bound). */
  limit?: number;
  /** Abort signal to cancel an in-flight request. */
  signal?: AbortSignal;
}

/**
 * Fetch the current ship list from `/api/ships/global`.
 *
 * Resolves with a `Ship[]` on success. Rejects with an `Error` on network
 * failure or a non-OK HTTP status.
 *
 * @param opts - Optional viewport `bbox`, `limit`, and abort `signal`. With no
 *   options the request is backward-compatible (full global set, no query params).
 * @returns Promise resolving to the normalized ship array
 */
export async function fetchShipsGlobal(opts: FetchShipsGlobalOptions = {}): Promise<Ship[]> {
  const { bbox, limit, signal } = opts;
  const params = new URLSearchParams();
  if (bbox) {
    params.set('minLat', String(bbox.minLat));
    params.set('maxLat', String(bbox.maxLat));
    params.set('minLon', String(bbox.minLon));
    params.set('maxLon', String(bbox.maxLon));
  }
  if (limit != null && limit > 0) params.set('limit', String(Math.trunc(limit)));
  const qs = params.toString();
  const url = qs ? `/api/ships/global?${qs}` : '/api/ships/global';
  const resp = await fetch(url, signal ? { signal } : undefined);
  if (!resp.ok) throw new Error(`/api/ships/global HTTP ${resp.status}`);
  const data: unknown = await resp.json();
  return parseShipsGlobalResponse(data);
}
