// proxy/lightningRelay.mjs
//
// Server-side WebSocket RELAY for real-time global lightning, backed by the
// Blitzortung.org community network — the only free real-time global lightning
// feed. ONE shared upstream WebSocket (server-side) fans out to all browser
// clients via a pollable HTTP endpoint, so we are a polite single-connection
// consumer rather than N browser connections.
//
//   upstream: wss://ws{1..8}.blitzortung.org/   (no auth)
//   handshake: after connect, send {"a":111} to start the strike stream
//   payload: each pushed message is an OBFUSCATED string (a dictionary/LZW-style
//            compression of a JSON strike object). decodeBlitzortung() reverses
//            it; the decoded JSON looks like:
//              { time: <ns>, lat, lon, alt, pol, mds, mcg, status, region,
//                sig: [ …detecting stations… ], delay }
//            Confirmed against the live feed (see proxy/db/__tests__/fixtures/
//            blitzortung_strike*.bin — REAL captured on-wire messages).
//
// ⚠  UNOFFICIAL / COMMUNITY-REVERSE-ENGINEERED protocol. There is no published
//    spec; the handshake and obfuscation were derived from community clients
//    (gkbrk.com/blitzortung, github.com/Ottitsch/lightning-stream) and VERIFIED
//    live from this host. The format can change without notice — the relay is
//    fail-safe: it keeps retrying on any error and serves an empty buffer until
//    connected, and decode/parse failures drop the single message (never crash).
//
// ⚠  TERMS OF SERVICE: Blitzortung data is for NON-COMMERCIAL use only. This is
//    a personal project (acceptable). Politeness measures: exactly ONE upstream
//    connection shared by all users, exponential-backoff reconnect, and node
//    rotation (ws1→ws2→…→ws8) on disconnect to spread load. Attribution is due
//    to Blitzortung.org and its volunteer station operators.
//
// Architecture mirrors the always-on collectors in this codebase (shipsCollector
// AIS WebSocket + the launches in-memory cache read): a module-level RING BUFFER
// of recent strikes, populated by the upstream WS, read with no upstream touch by
// GET /api/lightning/recent. The buffer is bounded by BOTH a time window
// (LIGHTNING_WINDOW_MS) and a hard count cap (LIGHTNING_MAX_STRIKES).

import { WebSocket as WS } from 'ws';

// ---------------------------------------------------------------------------
// Named constants (windows / caps / nodes / handshake / backoff)
// ---------------------------------------------------------------------------

/**
 * Rolling time window (ms) of strikes retained in the ring buffer and served by
 * the endpoint. Default 12 min (within the 10–15 min spec). Strikes older than
 * `now - LIGHTNING_WINDOW_MS` are evicted and never served. Override via the
 * LIGHTNING_WINDOW_MS env var.
 */
const _envWindowMs = Number(process.env.LIGHTNING_WINDOW_MS);
export const LIGHTNING_WINDOW_MS =
  Number.isFinite(_envWindowMs) && _envWindowMs > 0 ? _envWindowMs : 12 * 60 * 1000;

/**
 * Hard upper bound on ring-buffer size — a safety cap independent of the time
 * window. During intense global activity Blitzortung can emit dozens of strikes
 * per second; the window is the primary bound, this prevents unbounded memory if
 * the rate spikes. Each entry is a tiny {ts,lat,lon}. Override via the
 * LIGHTNING_MAX_STRIKES env var.
 */
const _envMaxStrikes = Number(process.env.LIGHTNING_MAX_STRIKES);
export const LIGHTNING_MAX_STRIKES =
  Number.isFinite(_envMaxStrikes) && _envMaxStrikes > 0 ? Math.trunc(_envMaxStrikes) : 50_000;

/**
 * Upstream node URLs (ws1..ws8). On every disconnect the relay rotates to the
 * next node so reconnect load is spread across the network rather than hammering
 * a single host. All nodes serve the identical global stream.
 *
 * @type {string[]}
 */
export const LIGHTNING_NODES = Array.from(
  { length: 8 },
  (_, i) => `wss://ws${i + 1}.blitzortung.org/`,
);

/**
 * The subscribe/handshake frame sent immediately after the socket opens. This
 * `{"a":111}` message is the community-reverse-engineered trigger that starts
 * the strike stream; without it the server stays silent.
 */
export const LIGHTNING_SUBSCRIBE_MESSAGE = JSON.stringify({ a: 111 });

// Reconnect backoff for the persistent upstream WebSocket (mirrors shipsCollector).
const MIN_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 30_000;
const BACKOFF_FACTOR = 2;

// Abort a hung TLS/WS handshake so a silently-dropped connection still triggers
// the reconnect path rather than wedging forever in CONNECTING.
const WS_HANDSHAKE_TIMEOUT_MS = 10_000;

// Cadence of the self-owned eviction sweep. Eviction also happens on every push
// and on every read, so this only matters when the stream is connected but idle
// (no strikes arriving) — it keeps the buffer from serving stale strikes.
const EVICT_INTERVAL_MS = 60_000;

// ---------------------------------------------------------------------------
// Pure decode + normalize (no network, no module state — unit-tested directly)
// ---------------------------------------------------------------------------

/**
 * Reverse Blitzortung's payload obfuscation: a dictionary/LZW-style decompression
 * of the pushed message string back into its original JSON text.
 *
 * This is the standard LZW decompression used by the community clients and the
 * Blitzortung live map: input characters with a code point < 256 are literals;
 * code points ≥ 256 are references into a dictionary that is rebuilt on the fly
 * (the classic `oldPhrase + firstChar` rule, including the self-referential
 * edge case where a code is used the moment it is defined).
 *
 * Indexed by UTF-16 code unit (`charCodeAt`) to match the reference encoder.
 * Per-strike messages keep dictionary codes well under U+FFFF, so no surrogate
 * pairs arise; a pathological oversized message would at worst produce invalid
 * JSON which the caller drops (never throws here on normal input).
 *
 * @param {string} input - The raw obfuscated message string.
 * @returns {string} The de-obfuscated string (expected to be JSON text).
 */
export function decodeBlitzortung(input) {
  if (typeof input !== 'string' || input.length === 0) return '';

  /** @type {Record<number, string>} */
  const dict = {};
  let currChar = input[0];
  let oldPhrase = currChar;
  const out = [currChar];
  let code = 256;

  for (let i = 1; i < input.length; i++) {
    const charCode = input.charCodeAt(i);
    const phrase = charCode < 256
      ? input[i]
      : (dict[charCode] !== undefined ? dict[charCode] : oldPhrase + currChar);
    out.push(phrase);
    currChar = phrase.charAt(0);
    dict[code] = oldPhrase + currChar;
    code++;
    oldPhrase = phrase;
  }

  return out.join('');
}

/**
 * Normalize a Blitzortung strike timestamp to epoch milliseconds.
 *
 * The live feed emits `time` in NANOSECONDS since the Unix epoch (≈1.78e18 in
 * 2026). That magnitude exceeds Number.MAX_SAFE_INTEGER, but dividing by 1e6
 * discards exactly the sub-millisecond low-order digits we don't need, so the
 * resulting millisecond value is precise. Other plausible units (µs / ms / s)
 * are accepted defensively so a format tweak doesn't silently break ingestion.
 *
 * @param {number|string} time - Raw `time` field from a decoded strike.
 * @returns {number|null} Epoch milliseconds, or null when not a plausible time.
 */
export function toEpochMs(time) {
  const t = typeof time === 'number'
    ? time
    : (typeof time === 'string' && time.trim() !== '' ? Number(time) : NaN);
  if (!Number.isFinite(t) || t <= 0) return null;
  if (t >= 1e17) return Math.round(t / 1e6); // nanoseconds (Blitzortung native)
  if (t >= 1e14) return Math.round(t / 1e3); // microseconds
  if (t >= 1e11) return Math.round(t);       // milliseconds
  if (t >= 1e8) return Math.round(t * 1e3);  // seconds
  return null;                                // implausibly small → reject
}

/**
 * Normalize one decoded strike object into the compact `{ts, lat, lon}` shape
 * the endpoint serves. Returns null (dropped by the caller) when lat/lon are
 * missing/out-of-range or the timestamp is unusable — this is what filters out
 * the handshake echo and any non-strike control frames.
 *
 * @param {any} raw - One decoded strike object.
 * @param {number} nowMs - Fallback arrival time if `time` is absent/invalid.
 * @returns {{ts:number, lat:number, lon:number}|null}
 */
function normalizeStrike(raw, nowMs) {
  if (!raw || typeof raw !== 'object') return null;

  const lat = typeof raw.lat === 'number' && Number.isFinite(raw.lat) ? raw.lat : null;
  const lon = typeof raw.lon === 'number' && Number.isFinite(raw.lon) ? raw.lon : null;
  if (lat === null || lon === null) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  if (lat === 0 && lon === 0) return null; // null-island sentinel

  // A real strike always carries a time; fall back to arrival time only when a
  // lat/lon-bearing record somehow lacks a usable one (keeps a valid strike).
  const ts = toEpochMs(raw.time) ?? nowMs;

  return { ts, lat, lon };
}

/**
 * Parse a raw upstream message string into an array of normalized strikes.
 *
 * Tries plain JSON first (robust to any un-obfuscated control/strike frame),
 * then falls back to {@link decodeBlitzortung} before parsing. Accepts either a
 * single strike object or an array of them. NEVER throws — any malformed input
 * yields `[]` so a bad frame can never crash the relay.
 *
 * Pure (apart from the injectable `nowMs`); exercised directly by unit tests
 * with REAL captured obfuscated fixtures.
 *
 * @param {string} raw - Raw message text from the upstream WebSocket.
 * @param {number} [nowMs] - Arrival time used as a timestamp fallback.
 * @returns {Array<{ts:number, lat:number, lon:number}>}
 */
export function parseStrikeMessage(raw, nowMs = Date.now()) {
  if (typeof raw !== 'string' || raw.length === 0) return [];

  let parsed = tryParseJson(raw);
  if (parsed === undefined) {
    let decoded;
    try {
      decoded = decodeBlitzortung(raw);
    } catch {
      return [];
    }
    parsed = tryParseJson(decoded);
  }
  if (parsed === undefined || parsed === null) return [];

  const list = Array.isArray(parsed) ? parsed : [parsed];
  const out = [];
  for (const item of list) {
    const strike = normalizeStrike(item, nowMs);
    if (strike) out.push(strike);
  }
  return out;
}

/** JSON.parse that returns `undefined` (instead of throwing) on invalid input. */
function tryParseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Pure ring-buffer ops (operate on a passed-in array — unit-tested directly)
// ---------------------------------------------------------------------------

/**
 * Evict strikes that fall outside the retention window OR overflow the count cap.
 * Mutates `buffer` in place (kept newest-last). Time eviction drops entries with
 * `ts < nowMs - windowMs`; the count cap then trims the oldest (front) entries.
 *
 * @param {Array<{ts:number, lat:number, lon:number}>} buffer
 * @param {number} nowMs - Current epoch ms.
 * @param {number} [windowMs=LIGHTNING_WINDOW_MS] - Retention window.
 * @param {number} [maxCount=LIGHTNING_MAX_STRIKES] - Hard size cap.
 * @returns {number} Count of strikes evicted.
 */
export function evictStrikeBuffer(
  buffer,
  nowMs,
  windowMs = LIGHTNING_WINDOW_MS,
  maxCount = LIGHTNING_MAX_STRIKES,
) {
  const cutoff = nowMs - windowMs;
  let evicted = 0;

  // In-place compaction keeping only ts >= cutoff (preserves order).
  let write = 0;
  for (let read = 0; read < buffer.length; read++) {
    if (buffer[read].ts >= cutoff) {
      buffer[write++] = buffer[read];
    } else {
      evicted++;
    }
  }
  buffer.length = write;

  // Count cap: drop the oldest (front) overflow.
  if (buffer.length > maxCount) {
    const excess = buffer.length - maxCount;
    buffer.splice(0, excess);
    evicted += excess;
  }

  return evicted;
}

/**
 * Append a batch of strikes to the ring buffer, then evict by window + count.
 * Mutates `buffer` in place. Exported for unit testing without a live socket.
 *
 * @param {Array<{ts:number, lat:number, lon:number}>} buffer
 * @param {Array<{ts:number, lat:number, lon:number}>} strikes - New strikes.
 * @param {number} nowMs - Current epoch ms (drives eviction).
 * @param {number} [windowMs=LIGHTNING_WINDOW_MS] - Retention window.
 * @param {number} [maxCount=LIGHTNING_MAX_STRIKES] - Hard size cap.
 * @returns {{added:number, evicted:number}}
 */
export function pushStrikesIntoBuffer(
  buffer,
  strikes,
  nowMs,
  windowMs = LIGHTNING_WINDOW_MS,
  maxCount = LIGHTNING_MAX_STRIKES,
) {
  let added = 0;
  for (const s of strikes ?? []) {
    buffer.push(s);
    added++;
  }
  const evicted = evictStrikeBuffer(buffer, nowMs, windowMs, maxCount);
  return { added, evicted };
}

/**
 * Return strikes strictly newer than `sinceMs`. When `sinceMs` is null/undefined
 * or non-finite, returns a shallow copy of the whole buffer. Pure (no mutation).
 *
 * @param {Array<{ts:number, lat:number, lon:number}>} buffer
 * @param {number|null} [sinceMs] - Epoch ms lower bound (exclusive).
 * @returns {Array<{ts:number, lat:number, lon:number}>}
 */
export function strikesSince(buffer, sinceMs = null) {
  if (typeof sinceMs !== 'number' || !Number.isFinite(sinceMs)) return buffer.slice();
  return buffer.filter((s) => s.ts > sinceMs);
}

// ---------------------------------------------------------------------------
// Module state (the in-memory ring buffer + connection status singleton)
// ---------------------------------------------------------------------------

/** @type {Array<{ts:number, lat:number, lon:number}>} */
const strikeBuffer = [];

/** Upstream connection state, surfaced for status/diagnostics. */
let wsConnected = false;
let currentNode = null;

/**
 * Read recent strikes for the HTTP endpoint. Applies the retention window FIRST
 * (so a stale buffer can never serve strikes older than the window even if the
 * eviction sweep has not run), then the optional `since` lower bound. NEVER
 * touches the upstream and NEVER throws — returns an empty array before the
 * first strike or while disconnected.
 *
 * @param {number|null} [sinceMs] - Only strikes with `ts > sinceMs` (clamped to
 *   the window). Omit/null to get the whole window.
 * @param {number} [nowMs] - Current epoch ms (injectable for tests).
 * @returns {{strikes: Array<{ts:number, lat:number, lon:number}>, now: number}}
 */
export function getRecentStrikes(sinceMs = null, nowMs = Date.now()) {
  const windowCutoff = nowMs - LIGHTNING_WINDOW_MS;
  const effectiveSince = (typeof sinceMs === 'number' && Number.isFinite(sinceMs))
    ? Math.max(sinceMs, windowCutoff)
    : windowCutoff;
  const strikes = strikeBuffer.filter((s) => s.ts > effectiveSince);
  return { strikes, now: nowMs };
}

/**
 * Current relay status for admin/diagnostics.
 *
 * @returns {{connected: boolean, bufferSize: number, node: string|null}}
 */
export function getLightningStatus() {
  return { connected: wsConnected, bufferSize: strikeBuffer.length, node: currentNode };
}

// ---------------------------------------------------------------------------
// Upstream WebSocket relay (single shared connection, rotation + backoff)
// ---------------------------------------------------------------------------

/**
 * Create and start the Blitzortung lightning relay.
 *
 * Opens ONE persistent upstream WebSocket (rotating ws1..ws8 on each disconnect,
 * exponential-backoff reconnect), sends the `{"a":111}` handshake on open, and
 * feeds decoded strikes into the shared ring buffer that
 * {@link getRecentStrikes} serves. Also runs a self-owned eviction sweep so the
 * buffer self-maintains even when the stream is idle.
 *
 * Fail-safe: any decode/parse error drops a single message; any socket error
 * triggers reconnect. The relay has NO database dependency, so it runs (and the
 * endpoint serves) regardless of DB health.
 *
 * @param {object} [options]
 * @param {boolean} [options.autoConnect=true] - Open the socket immediately
 *   (set false in tests to avoid real network).
 * @param {(url: string) => import('ws').WebSocket} [options.wsFactory] - Socket
 *   factory seam for tests; defaults to the real `ws` client.
 * @returns {{ stop: () => void }}
 */
export function createLightningRelay(options = {}) {
  const { autoConnect = true, wsFactory = (url) => new WS(url, { handshakeTimeout: WS_HANDSHAKE_TIMEOUT_MS }) } = options;

  let ws = null;
  let nodeIndex = 0;
  let backoffMs = MIN_BACKOFF_MS;
  let reconnectTimer = null;
  let evictTimer = null;
  let stopped = false;

  function ingest(data) {
    const raw = typeof data === 'string' ? data : data.toString('utf8');
    const nowMs = Date.now();
    const strikes = parseStrikeMessage(raw, nowMs);
    if (strikes.length > 0) {
      pushStrikesIntoBuffer(strikeBuffer, strikes, nowMs, LIGHTNING_WINDOW_MS, LIGHTNING_MAX_STRIKES);
    }
  }

  function connect() {
    if (stopped) return;
    const url = LIGHTNING_NODES[nodeIndex % LIGHTNING_NODES.length];
    currentNode = url;
    console.log(`[lightning] connecting to ${url} ...`);

    try {
      ws = wsFactory(url);
    } catch (err) {
      console.error('[lightning] socket construction failed:', err.message);
      scheduleReconnect();
      return;
    }

    ws.on('open', () => {
      backoffMs = MIN_BACKOFF_MS;
      wsConnected = true;
      console.log(`[lightning] connected to ${url} — sending handshake ${LIGHTNING_SUBSCRIBE_MESSAGE}`);
      try {
        ws.send(LIGHTNING_SUBSCRIBE_MESSAGE);
      } catch (err) {
        console.error('[lightning] handshake send failed:', err.message);
      }
    });

    ws.on('message', (data) => {
      try {
        ingest(data);
      } catch (err) {
        console.error('[lightning] message handler error:', err.message);
      }
    });

    ws.on('error', (err) => {
      wsConnected = false;
      console.error(`[lightning] WS error on ${url}:`, err.message);
    });

    ws.on('close', (code) => {
      ws = null;
      wsConnected = false;
      if (stopped) return;
      nodeIndex++; // rotate to the next node on disconnect (failover)
      console.log(`[lightning] WS closed (code ${code}) — reconnecting in ${backoffMs}ms (next node)`);
      scheduleReconnect();
    });
  }

  function scheduleReconnect() {
    if (stopped) return;
    reconnectTimer = setTimeout(() => {
      backoffMs = Math.min(backoffMs * BACKOFF_FACTOR, MAX_BACKOFF_MS);
      connect();
    }, backoffMs);
  }

  if (autoConnect) {
    connect();
    evictTimer = setInterval(() => {
      evictStrikeBuffer(strikeBuffer, Date.now(), LIGHTNING_WINDOW_MS, LIGHTNING_MAX_STRIKES);
    }, EVICT_INTERVAL_MS);
    if (typeof evictTimer.unref === 'function') evictTimer.unref();
  }

  return {
    stop() {
      stopped = true;
      wsConnected = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (evictTimer) clearInterval(evictTimer);
      if (ws) {
        try {
          ws.terminate();
        } catch {
          /* already closed */
        }
      }
      ws = null;
    },
  };
}

// ---------------------------------------------------------------------------
// Test-only seams (no production caller)
// ---------------------------------------------------------------------------

/** Reset the shared ring buffer + connection status so tests start clean. */
export function __resetLightningStateForTest() {
  strikeBuffer.length = 0;
  wsConnected = false;
  currentNode = null;
}

/**
 * Drive the REAL ingest path (decode → normalize → push into the shared buffer)
 * from a raw message string, exactly as the live `message` handler does. Lets
 * tests exercise the end-to-end raw→buffer→endpoint flow with real fixtures and
 * a controlled `nowMs`, with no network.
 *
 * @param {string} raw - Raw (obfuscated or plain-JSON) message string.
 * @param {number} [nowMs] - Arrival time driving timestamp fallback + eviction.
 * @returns {number} Number of strikes ingested from this message.
 */
export function __ingestRawForTest(raw, nowMs = Date.now()) {
  const strikes = parseStrikeMessage(raw, nowMs);
  if (strikes.length > 0) {
    pushStrikesIntoBuffer(strikeBuffer, strikes, nowMs, LIGHTNING_WINDOW_MS, LIGHTNING_MAX_STRIKES);
  }
  return strikes.length;
}
