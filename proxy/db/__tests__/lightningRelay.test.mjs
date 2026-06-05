// @vitest-environment node
//
// Tests for the Blitzortung lightning relay (proxy/lightningRelay.mjs):
//
//   • decodeBlitzortung / parseStrikeMessage — the PURE de-obfuscation + parse,
//     exercised against THREE REAL captured on-wire messages
//     (./fixtures/blitzortung_strike{1,2,3}.bin — the actual obfuscated bytes
//     pushed by wss://ws1.blitzortung.org, saved verbatim). NO mocks, NO network.
//   • decodeBlitzortung round-trip — against a reference LZW compressor (defined
//     in this file) over arbitrary strings + the classic self-referential
//     (kWkWk) edge case, proving the decoder is a correct LZW inverse.
//   • toEpochMs — nanosecond (Blitzortung native) / µs / ms / s normalization.
//   • pushStrikesIntoBuffer / evictStrikeBuffer — the ring-buffer time-window AND
//     count-cap eviction (deterministic synthetic inputs + explicit nowMs).
//   • strikesSince — the `?since=` filter (strictly-newer; whole window when absent).
//   • getRecentStrikes — the endpoint read driven through the REAL ingest path
//     (__ingestRawForTest with real fixtures + a controlled nowMs), proving
//     window-clamp + since-filter + the { strikes, now } contract end-to-end.
//   • createLightningRelay + constants — polite-client invariants (single shared
//     connection, ws1..ws8 rotation set, {"a":111} handshake, 10–15 min window).

import { readFileSync } from 'node:fs';
import { describe, expect, it, beforeEach } from 'vitest';

import {
  decodeBlitzortung,
  toEpochMs,
  parseStrikeMessage,
  evictStrikeBuffer,
  pushStrikesIntoBuffer,
  strikesSince,
  getRecentStrikes,
  getLightningStatus,
  createLightningRelay,
  LIGHTNING_WINDOW_MS,
  LIGHTNING_MAX_STRIKES,
  LIGHTNING_NODES,
  LIGHTNING_SUBSCRIBE_MESSAGE,
  __resetLightningStateForTest,
  __ingestRawForTest,
} from '../../lightningRelay.mjs';

// ---------------------------------------------------------------------------
// Fixtures — REAL obfuscated messages captured live from wss://ws1.blitzortung.org
// (saved as the raw UTF-8 on-wire bytes). Read back as the original message string.
// ---------------------------------------------------------------------------

const FIXTURE = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url)).toString('utf8');

const RAW_STRIKE_1 = FIXTURE('blitzortung_strike1.bin');
const RAW_STRIKE_2 = FIXTURE('blitzortung_strike2.bin');
const RAW_STRIKE_3 = FIXTURE('blitzortung_strike3.bin');

// Known decoded values for the captured fixtures (verified at capture time):
//   strike1: time=1780308190436265000 ns → 1780308190436 ms, lat 39.318878, lon -92.04549
//   strike2: time=1780308193487693300 ns → 1780308193488 ms, lat 31.704933, lon -77.990723
//   strike3: same strike as #2, refined (identical time/lat/lon)
const EXPECT_1 = { ts: 1780308190436, lat: 39.318878, lon: -92.04549 };
const EXPECT_2 = { ts: 1780308193488, lat: 31.704933, lon: -77.990723 };

// ---------------------------------------------------------------------------
// Reference LZW compressor — the inverse of decodeBlitzortung, used ONLY to
// generate obfuscated inputs for round-trip tests. Mirrors the standard LZW the
// decoder reverses: single chars emit as literals (<256), multi-char phrases as
// a single char at their assigned dictionary code (≥256).
// ---------------------------------------------------------------------------

function lzwCompress(input) {
  const dict = new Map();
  let next = 256;
  let w = '';
  const out = [];
  const emit = (phrase) => {
    out.push(phrase.length === 1 ? phrase : String.fromCharCode(dict.get(phrase)));
  };
  for (const ch of input) {
    const wc = w + ch;
    if (wc.length === 1 || dict.has(wc)) {
      w = wc;
    } else {
      emit(w);
      dict.set(wc, next++);
      w = ch;
    }
  }
  if (w.length > 0) emit(w);
  return out.join('');
}

// ---------------------------------------------------------------------------
// decodeBlitzortung — real fixtures + round-trip
// ---------------------------------------------------------------------------

describe('decodeBlitzortung — de-obfuscation', () => {
  it('decodes a REAL captured message into valid strike JSON', () => {
    const json = decodeBlitzortung(RAW_STRIKE_1);
    const obj = JSON.parse(json); // must not throw
    expect(obj.lat).toBeCloseTo(39.318878, 6);
    expect(obj.lon).toBeCloseTo(-92.04549, 6);
    expect(obj.time).toBe(1780308190436265000);
    expect(Array.isArray(obj.sig)).toBe(true);
  });

  it('the captured fixtures are genuinely obfuscated (NOT plain JSON)', () => {
    // Proves parseStrikeMessage exercises the de-obfuscation fallback path.
    expect(() => JSON.parse(RAW_STRIKE_1)).toThrow();
    expect(() => JSON.parse(RAW_STRIKE_2)).toThrow();
  });

  it('round-trips arbitrary strings (decode ∘ compress === identity)', () => {
    const samples = [
      'TOBEORNOTTOBEORTOBEORNOT',     // classic LZW self-reference (kWkWk) case
      'ABABABABABABABABA',
      'aaaaaaaaaaaaaaaaaaaa',
      '{"time":123,"lat":1.5,"lon":-2.5,"sig":[{"sta":1},{"sta":2}]}',
      'the quick brown fox jumps over the lazy dog 0123456789',
    ];
    for (const s of samples) {
      expect(decodeBlitzortung(lzwCompress(s)), `round-trip: ${s.slice(0, 20)}`).toBe(s);
    }
  });

  it('round-trips a full real strike JSON through compress→decode', () => {
    const original = decodeBlitzortung(RAW_STRIKE_2); // a real JSON string
    expect(decodeBlitzortung(lzwCompress(original))).toBe(original);
  });

  it('returns empty string for empty/invalid input (never throws)', () => {
    expect(decodeBlitzortung('')).toBe('');
    expect(decodeBlitzortung(null)).toBe('');
    expect(decodeBlitzortung(undefined)).toBe('');
  });
});

// ---------------------------------------------------------------------------
// toEpochMs — timestamp unit normalization
// ---------------------------------------------------------------------------

describe('toEpochMs — normalize Blitzortung time to epoch ms', () => {
  it('converts nanoseconds (Blitzortung native) to ms', () => {
    expect(toEpochMs(1780308190436265000)).toBe(1780308190436);
  });

  it('converts microseconds to ms', () => {
    expect(toEpochMs(1780308190436265)).toBe(1780308190436);
  });

  it('passes through milliseconds', () => {
    expect(toEpochMs(1780308190436)).toBe(1780308190436);
  });

  it('converts seconds to ms', () => {
    expect(toEpochMs(1780308190)).toBe(1780308190000);
  });

  it('accepts numeric strings', () => {
    expect(toEpochMs('1780308190436265000')).toBe(1780308190436);
  });

  it('rejects non-finite / non-positive / garbage', () => {
    expect(toEpochMs(0)).toBeNull();
    expect(toEpochMs(-5)).toBeNull();
    expect(toEpochMs(NaN)).toBeNull();
    expect(toEpochMs('nope')).toBeNull();
    expect(toEpochMs(null)).toBeNull();
    expect(toEpochMs(undefined)).toBeNull();
    expect(toEpochMs(12345)).toBeNull(); // implausibly small
  });
});

// ---------------------------------------------------------------------------
// parseStrikeMessage — raw → normalized strikes (the pure ingest core)
// ---------------------------------------------------------------------------

describe('parseStrikeMessage — real fixtures', () => {
  it('parses each captured fixture to the exact {ts, lat, lon}', () => {
    expect(parseStrikeMessage(RAW_STRIKE_1)).toEqual([EXPECT_1]);
    expect(parseStrikeMessage(RAW_STRIKE_2)).toEqual([EXPECT_2]);
    expect(parseStrikeMessage(RAW_STRIKE_3)).toEqual([EXPECT_2]); // refined dup of #2
  });
});

describe('parseStrikeMessage — plain JSON + defensive handling', () => {
  it('parses a plain-JSON single strike object', () => {
    const raw = JSON.stringify({ time: 1780308190436265000, lat: 10.5, lon: 20.25, pol: 1 });
    expect(parseStrikeMessage(raw)).toEqual([{ ts: 1780308190436, lat: 10.5, lon: 20.25 }]);
  });

  it('parses a plain-JSON array of strikes', () => {
    const raw = JSON.stringify([
      { time: 1780308190000000000, lat: 1, lon: 2 },
      { time: 1780308191000000000, lat: 3, lon: 4 },
    ]);
    expect(parseStrikeMessage(raw)).toEqual([
      { ts: 1780308190000, lat: 1, lon: 2 },
      { ts: 1780308191000, lat: 3, lon: 4 },
    ]);
  });

  it('falls back to arrival time when a lat/lon record lacks a usable time', () => {
    const raw = JSON.stringify({ lat: 5, lon: 6 });
    expect(parseStrikeMessage(raw, 999_000)).toEqual([{ ts: 999_000, lat: 5, lon: 6 }]);
  });

  it('drops control frames without lat/lon (e.g. handshake echo)', () => {
    expect(parseStrikeMessage(JSON.stringify({ a: 111 }))).toEqual([]);
    expect(parseStrikeMessage(JSON.stringify({ status: 'ok' }))).toEqual([]);
  });

  it('drops out-of-range coordinates and null-island', () => {
    expect(parseStrikeMessage(JSON.stringify({ time: 1780308190436265000, lat: 91, lon: 0 }))).toEqual([]);
    expect(parseStrikeMessage(JSON.stringify({ time: 1780308190436265000, lat: 0, lon: 181 }))).toEqual([]);
    expect(parseStrikeMessage(JSON.stringify({ time: 1780308190436265000, lat: 0, lon: 0 }))).toEqual([]);
  });

  it('returns [] for empty/garbage input (never throws)', () => {
    expect(parseStrikeMessage('')).toEqual([]);
    expect(parseStrikeMessage('\x00\x01\x02 not json')).toEqual([]);
    expect(parseStrikeMessage(null)).toEqual([]);
    expect(parseStrikeMessage(undefined)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Ring buffer — time-window + count-cap eviction
// ---------------------------------------------------------------------------

const mk = (ts, lat = 0, lon = 0) => ({ ts, lat, lon });

describe('evictStrikeBuffer / pushStrikesIntoBuffer — bounded ring buffer', () => {
  it('evicts strikes older than the time window', () => {
    const now = 1_000_000;
    const windowMs = 10_000;
    const buf = [mk(now - 20_000), mk(now - 9_000), mk(now - 1_000), mk(now)];
    const evicted = evictStrikeBuffer(buf, now, windowMs, 1000);
    expect(evicted).toBe(1); // only the -20s strike is outside the 10s window
    expect(buf.map((s) => s.ts)).toEqual([now - 9_000, now - 1_000, now]);
  });

  it('keeps a strike exactly at the window boundary (ts === cutoff)', () => {
    const now = 1_000_000;
    const windowMs = 10_000;
    const buf = [mk(now - 10_000), mk(now)]; // first is exactly at cutoff
    evictStrikeBuffer(buf, now, windowMs, 1000);
    expect(buf.map((s) => s.ts)).toEqual([now - 10_000, now]);
  });

  it('enforces the max-count cap by dropping the oldest (front)', () => {
    const now = 1_000_000;
    const buf = [];
    // 5 in-window strikes, ascending ts; cap at 3 → drop the 2 oldest.
    const { added, evicted } = pushStrikesIntoBuffer(
      buf,
      [mk(now - 4), mk(now - 3), mk(now - 2), mk(now - 1), mk(now)],
      now,
      10_000,
      3,
    );
    expect(added).toBe(5);
    expect(evicted).toBe(2);
    expect(buf.map((s) => s.ts)).toEqual([now - 2, now - 1, now]); // newest 3 kept
  });

  it('applies BOTH time and count eviction together', () => {
    const now = 1_000_000;
    const windowMs = 5_000;
    const buf = [];
    pushStrikesIntoBuffer(
      buf,
      [mk(now - 9_000), mk(now - 8_000), mk(now - 1_000), mk(now - 500), mk(now)],
      now,
      windowMs,
      2,
    );
    // -9s/-8s dropped by window; then cap=2 keeps the newest two of the survivors.
    expect(buf.map((s) => s.ts)).toEqual([now - 500, now]);
  });

  it('stays bounded under sustained high-rate ingestion', () => {
    const buf = [];
    for (let i = 0; i < 1000; i++) {
      pushStrikesIntoBuffer(buf, [mk(1_000_000 + i)], 1_000_000 + i, 10_000_000, 100);
    }
    expect(buf.length).toBe(100); // never exceeds the cap
    expect(buf[buf.length - 1].ts).toBe(1_000_999); // newest retained
  });

  it('handles an empty push (eviction-only)', () => {
    const now = 1_000_000;
    const buf = [mk(now - 20_000), mk(now)];
    const { added, evicted } = pushStrikesIntoBuffer(buf, [], now, 10_000, 1000);
    expect(added).toBe(0);
    expect(evicted).toBe(1);
    expect(buf.map((s) => s.ts)).toEqual([now]);
  });
});

// ---------------------------------------------------------------------------
// strikesSince — the `?since=` filter
// ---------------------------------------------------------------------------

describe('strikesSince — since filter', () => {
  const buf = [mk(100), mk(200), mk(300), mk(400)];

  it('returns only strikes strictly newer than since', () => {
    expect(strikesSince(buf, 200).map((s) => s.ts)).toEqual([300, 400]);
  });

  it('returns the whole buffer when since is null/undefined/non-finite', () => {
    expect(strikesSince(buf, null).map((s) => s.ts)).toEqual([100, 200, 300, 400]);
    expect(strikesSince(buf).map((s) => s.ts)).toEqual([100, 200, 300, 400]);
    expect(strikesSince(buf, NaN).map((s) => s.ts)).toEqual([100, 200, 300, 400]);
  });

  it('returns a COPY (does not mutate the source buffer)', () => {
    const copy = strikesSince(buf, null);
    expect(copy).not.toBe(buf);
    copy.pop();
    expect(buf).toHaveLength(4);
  });

  it('returns [] when nothing is newer', () => {
    expect(strikesSince(buf, 400)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// getRecentStrikes — endpoint read (module buffer via REAL ingest path)
// ---------------------------------------------------------------------------

describe('getRecentStrikes — endpoint read', () => {
  beforeEach(() => __resetLightningStateForTest());

  it('returns an empty array + a now timestamp before any strike', () => {
    const res = getRecentStrikes(null, 5_000_000);
    expect(res.strikes).toEqual([]);
    expect(res.now).toBe(5_000_000);
  });

  it('ingests REAL fixtures and serves them within the window', () => {
    // Pin "now" to just after the fixtures' real timestamps so they fall inside
    // the retention window deterministically (fixtures are from a fixed capture).
    const now = EXPECT_2.ts + 1_000;
    expect(__ingestRawForTest(RAW_STRIKE_1, now)).toBe(1);
    expect(__ingestRawForTest(RAW_STRIKE_2, now)).toBe(1);

    const res = getRecentStrikes(null, now);
    expect(res.now).toBe(now);
    expect(res.strikes).toEqual([EXPECT_1, EXPECT_2]);
  });

  it('honors ?since= (only strikes newer than since)', () => {
    const now = EXPECT_2.ts + 1_000;
    __ingestRawForTest(RAW_STRIKE_1, now); // ts = EXPECT_1.ts (older)
    __ingestRawForTest(RAW_STRIKE_2, now); // ts = EXPECT_2.ts (newer)

    const res = getRecentStrikes(EXPECT_1.ts, now);
    expect(res.strikes).toEqual([EXPECT_2]);
  });

  it('never serves strikes older than the retention window, even with an old since', () => {
    const now = 10_000_000_000_000; // far future → fixtures are outside the window
    __ingestRawForTest(RAW_STRIKE_1, now);
    __ingestRawForTest(RAW_STRIKE_2, now);
    // since=0 would naively return everything, but the window clamp wins.
    const res = getRecentStrikes(0, now);
    expect(res.strikes).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// createLightningRelay + constants — polite-client invariants
// ---------------------------------------------------------------------------

describe('createLightningRelay — wiring + politeness', () => {
  beforeEach(() => __resetLightningStateForTest());

  it('returns a stop() handle without opening a socket when autoConnect:false', () => {
    const relay = createLightningRelay({ autoConnect: false });
    expect(typeof relay.stop).toBe('function');
    const status = getLightningStatus();
    expect(status.connected).toBe(false);
    expect(status.bufferSize).toBe(0);
    expect(() => relay.stop()).not.toThrow();
  });

  it('rotates across the 8 Blitzortung nodes (ws1..ws8)', () => {
    expect(LIGHTNING_NODES).toHaveLength(8);
    expect(LIGHTNING_NODES[0]).toBe('wss://ws1.blitzortung.org/');
    expect(LIGHTNING_NODES[7]).toBe('wss://ws8.blitzortung.org/');
    for (const url of LIGHTNING_NODES) {
      expect(url).toMatch(/^wss:\/\/ws[1-8]\.blitzortung\.org\/$/);
    }
  });

  it('uses the {"a":111} subscribe handshake', () => {
    expect(JSON.parse(LIGHTNING_SUBSCRIBE_MESSAGE)).toEqual({ a: 111 });
  });

  it('retains a polite 10–15 minute window and a finite count cap', () => {
    expect(LIGHTNING_WINDOW_MS).toBeGreaterThanOrEqual(10 * 60 * 1000);
    expect(LIGHTNING_WINDOW_MS).toBeLessThanOrEqual(15 * 60 * 1000);
    expect(LIGHTNING_MAX_STRIKES).toBeGreaterThan(0);
    expect(Number.isFinite(LIGHTNING_MAX_STRIKES)).toBe(true);
  });
});
