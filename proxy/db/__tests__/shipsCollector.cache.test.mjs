// @vitest-environment node
import { describe, expect, it, beforeEach } from 'vitest';
import {
  applyShipUnionUpdate,
  classifyShipTypeFromCode,
  computeShipType,
  mmsiToFlag,
  isRealMmsi,
  classifyPersistence,
  UNION_WINDOW_MS,
} from '../shipsCollector.mjs';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeEntry(overrides = {}) {
  return {
    mmsi: '123456789',
    lat: 51.5,
    lon: -0.1,
    sog: 5.2,
    cog: 270,
    heading: 268,
    navStatus: 0,
    name: 'TEST VESSEL',
    shipTypeCode: null,
    flag: null,
    destination: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// applyShipUnionUpdate — rolling-union cache tests
// ---------------------------------------------------------------------------

describe('applyShipUnionUpdate — rolling-union cache', () => {
  /** @type {Map<string, object>} */
  let cache;

  beforeEach(() => {
    cache = new Map();
  });

  it('adds new vessel to an empty cache', () => {
    applyShipUnionUpdate(cache, [makeEntry({ mmsi: '111111111' })], 1000, 0);
    expect(cache.size).toBe(1);
    const entry = cache.get('111111111');
    expect(entry).toMatchObject({ mmsi: '111111111', lat: 51.5, lastSeen: 1000 });
  });

  it('upserts existing vessel with latest position and bumped lastSeen', () => {
    applyShipUnionUpdate(cache, [makeEntry({ mmsi: '111111111', lat: 10 })], 1000, 0);
    applyShipUnionUpdate(cache, [makeEntry({ mmsi: '111111111', lat: 20 })], 2000, 0);
    expect(cache.size).toBe(1);
    const entry = cache.get('111111111');
    expect(entry.lat).toBe(20);
    expect(entry.lastSeen).toBe(2000);
  });

  it('preserves static metadata on position update (union semantics)', () => {
    // First: position-only entry (no name/type)
    applyShipUnionUpdate(
      cache,
      [makeEntry({ mmsi: '222222222', name: '', shipTypeCode: null })],
      1000, 0,
    );
    // Enrich: set name + type on existing entry (mirrors ShipStaticData handler)
    cache.set('222222222', { ...cache.get('222222222'), name: 'CARGO SHIP', shipTypeCode: 71 });
    // Second position update — should NOT wipe the name/type
    applyShipUnionUpdate(
      cache,
      [makeEntry({ mmsi: '222222222', lat: 30, name: '', shipTypeCode: null })],
      2000, 0,
    );
    const entry = cache.get('222222222');
    expect(entry.lat).toBe(30);
    expect(entry.lastSeen).toBe(2000);
    // shipTypeCode from ShipStaticData enrichment must survive subsequent PositionReports.
    // This is the root-cause fix: previously null from the new entry would overwrite 71.
    expect(entry.shipTypeCode).toBe(71);
    // name: new entry has '' (falsy) so existing 'CARGO SHIP' is preserved
    expect(entry.name).toBe('CARGO SHIP');
  });

  it('preserves shipTypeCode across multiple position updates after static enrichment', () => {
    // Simulate the real flow: PositionReport → ShipStaticData → PositionReport × 3
    applyShipUnionUpdate(cache, [makeEntry({ mmsi: 'VESSEL001', shipTypeCode: null })], 1000, 0);
    // Static enrichment (ShipStaticData handler)
    cache.set('VESSEL001', { ...cache.get('VESSEL001'), shipTypeCode: 70 }); // cargo
    // Three subsequent PositionReports — each has shipTypeCode: null
    applyShipUnionUpdate(cache, [makeEntry({ mmsi: 'VESSEL001', lat: 10, shipTypeCode: null })], 2000, 0);
    applyShipUnionUpdate(cache, [makeEntry({ mmsi: 'VESSEL001', lat: 11, shipTypeCode: null })], 3000, 0);
    applyShipUnionUpdate(cache, [makeEntry({ mmsi: 'VESSEL001', lat: 12, shipTypeCode: null })], 4000, 0);
    const entry = cache.get('VESSEL001');
    expect(entry.lat).toBe(12);
    expect(entry.shipTypeCode).toBe(70); // preserved through all position updates
  });

  it('allows a new non-null shipTypeCode to overwrite an existing code', () => {
    applyShipUnionUpdate(cache, [makeEntry({ mmsi: 'VESSEL002', shipTypeCode: 70 })], 1000, 0);
    // New entry with a different (non-null) type code — should win
    applyShipUnionUpdate(cache, [makeEntry({ mmsi: 'VESSEL002', shipTypeCode: 80 })], 2000, 0);
    expect(cache.get('VESSEL002').shipTypeCode).toBe(80);
  });

  it('keeps vessel within union window even if absent from fresh batch', () => {
    applyShipUnionUpdate(cache, [makeEntry({ mmsi: '333333333' })], 1000, 0);
    // New batch at t=1500 with cutoff=500 → 1000 > 500, vessel kept
    applyShipUnionUpdate(cache, [makeEntry({ mmsi: '444444444' })], 1500, 500);
    expect(cache.has('333333333')).toBe(true);
    expect(cache.has('444444444')).toBe(true);
  });

  it('evicts vessel whose lastSeen is older than the cutoff', () => {
    applyShipUnionUpdate(cache, [makeEntry({ mmsi: 'OLD111111' })], 1000, 0);
    // cutoff=1001 > lastSeen=1000 → evicted
    applyShipUnionUpdate(cache, [makeEntry({ mmsi: 'NEW222222' })], 2000, 1001);
    expect(cache.has('OLD111111')).toBe(false);
    expect(cache.has('NEW222222')).toBe(true);
  });

  it('evicts nothing when all entries are within the window', () => {
    applyShipUnionUpdate(cache, [makeEntry({ mmsi: 'A' }), makeEntry({ mmsi: 'B' })], 1000, 0);
    applyShipUnionUpdate(cache, [], 1500, 900); // cutoff=900 < lastSeen=1000
    expect(cache.size).toBe(2);
  });

  it('handles empty fresh batch (eviction only)', () => {
    applyShipUnionUpdate(cache, [makeEntry({ mmsi: 'STALE' })], 100, 0);
    applyShipUnionUpdate(cache, [], 2000, 200); // cutoff=200 > 100 → evicted
    expect(cache.size).toBe(0);
  });

  it('map size stabilizes — does not grow unbounded', () => {
    const batch = Array.from({ length: 100 }, (_, i) =>
      makeEntry({ mmsi: String(i + 100000000).padStart(9, '0') }),
    );
    applyShipUnionUpdate(cache, batch, 1000, 0);
    expect(cache.size).toBe(100);
    applyShipUnionUpdate(cache, [], 100_000, 2000); // evict all
    expect(cache.size).toBe(0);
  });

  it('union count equals or exceeds a single raw fetch when vessels flicker', () => {
    const batchA = [
      makeEntry({ mmsi: '100000001' }),
      makeEntry({ mmsi: '100000002' }),
      makeEntry({ mmsi: '100000003' }),
    ];
    const batchB = [
      makeEntry({ mmsi: '100000002' }),
      makeEntry({ mmsi: '100000003' }),
    ];
    applyShipUnionUpdate(cache, batchA, 1000, 0);
    applyShipUnionUpdate(cache, batchB, 5000, 0); // cutoff=0 → vessel 1 kept
    expect(cache.size).toBe(3);
    expect(cache.has('100000001')).toBe(true);
    expect(cache.get('100000001').lastSeen).toBe(1000);
  });

  it('UNION_WINDOW_MS default is 3 hours (10800000 ms)', () => {
    // Verify the exported constant — used by the persistent AIS WS eviction.
    // Default widened from 1h → 3h to retain slow/intermittent vessels and
    // roughly triple on-screen density without a meaningful payload penalty.
    // Override via SHIP_UNION_WINDOW_MS env var.
    if (!process.env.SHIP_UNION_WINDOW_MS) {
      expect(UNION_WINDOW_MS).toBe(10_800_000);
    }
  });
});

// ---------------------------------------------------------------------------
// classifyShipTypeFromCode — AIS type code → ShipType
// ---------------------------------------------------------------------------

describe('classifyShipTypeFromCode — AIS type code classification', () => {
  it('classifies cargo vessels (70-79)', () => {
    for (let code = 70; code <= 79; code++) {
      expect(classifyShipTypeFromCode(code), `code ${code}`).toBe('cargo');
    }
  });

  it('classifies tankers (80-89)', () => {
    for (let code = 80; code <= 89; code++) {
      expect(classifyShipTypeFromCode(code), `code ${code}`).toBe('tanker');
    }
  });

  it('classifies passenger vessels (60-69)', () => {
    for (let code = 60; code <= 69; code++) {
      expect(classifyShipTypeFromCode(code), `code ${code}`).toBe('passenger');
    }
  });

  it('classifies fishing (30)', () => {
    expect(classifyShipTypeFromCode(30)).toBe('fishing');
  });

  it('classifies tug (31, 32, 52)', () => {
    expect(classifyShipTypeFromCode(31)).toBe('tug');
    expect(classifyShipTypeFromCode(32)).toBe('tug');
    expect(classifyShipTypeFromCode(52)).toBe('tug');
  });

  it('classifies military (35, 55)', () => {
    expect(classifyShipTypeFromCode(35)).toBe('military');
    expect(classifyShipTypeFromCode(55)).toBe('military');
  });

  it('classifies sailing (36)', () => {
    expect(classifyShipTypeFromCode(36)).toBe('sailing');
  });

  it('classifies pleasure (37)', () => {
    expect(classifyShipTypeFromCode(37)).toBe('pleasure');
  });

  it('classifies high-speed craft (40-49)', () => {
    for (let code = 40; code <= 49; code++) {
      expect(classifyShipTypeFromCode(code), `code ${code}`).toBe('hsc');
    }
  });

  it('returns other for code 0 (not available)', () => {
    expect(classifyShipTypeFromCode(0)).toBe('other');
  });

  it('returns other for undefined/null code', () => {
    expect(classifyShipTypeFromCode(null)).toBe('other');
    expect(classifyShipTypeFromCode(undefined)).toBe('other');
  });

  it('returns other for code 90-99 (reserved)', () => {
    for (let code = 90; code <= 99; code++) {
      expect(classifyShipTypeFromCode(code), `code ${code}`).toBe('other');
    }
  });
});

// ---------------------------------------------------------------------------
// computeShipType — prefers AIS code over navStatus
// ---------------------------------------------------------------------------

describe('computeShipType — best-available classification', () => {
  it('uses AIS type code when set and > 0', () => {
    expect(computeShipType({ shipTypeCode: 70, navStatus: 0 })).toBe('cargo');
    expect(computeShipType({ shipTypeCode: 80, navStatus: 8 })).toBe('tanker');
  });

  it('falls back to navStatus when shipTypeCode is null', () => {
    expect(computeShipType({ shipTypeCode: null, navStatus: 7 })).toBe('fishing');
    expect(computeShipType({ shipTypeCode: null, navStatus: 8 })).toBe('sailing');
    expect(computeShipType({ shipTypeCode: null, navStatus: 0 })).toBe('other');
  });

  it('falls back when shipTypeCode is 0', () => {
    // Code 0 = "not available" — fall back to navStatus.
    expect(computeShipType({ shipTypeCode: 0, navStatus: 7 })).toBe('fishing');
  });
});

// ---------------------------------------------------------------------------
// mmsiToFlag — MID country code derivation
// ---------------------------------------------------------------------------

describe('mmsiToFlag — MID-derived flag', () => {
  it('resolves US MMSI (MID 366)', () => {
    expect(mmsiToFlag('366123456')).toBe('US');
  });

  it('resolves Panamanian MMSI (MID 351)', () => {
    expect(mmsiToFlag('351000001')).toBe('PA');
  });

  it('resolves UK MMSI (MID 232)', () => {
    expect(mmsiToFlag('232001234')).toBe('GB');
  });

  it('resolves Singapore MMSI (MID 563)', () => {
    expect(mmsiToFlag('563000123')).toBe('SG');
  });

  it('returns null for unknown MID', () => {
    expect(mmsiToFlag('999000000')).toBeNull();
  });

  it('returns null for short MMSI', () => {
    expect(mmsiToFlag('12')).toBeNull();
  });

  it('returns null for empty string', () => {
    expect(mmsiToFlag('')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Live classification chain — end-to-end
// Tests the full path: PositionReport → cache → computeShipType (→ /api/ships/global)
// ---------------------------------------------------------------------------

describe('live classification chain — shipTypeCode preserved through PositionReports', () => {
  /** @type {Map<string, object>} */
  let cache;

  beforeEach(() => {
    cache = new Map();
  });

  it('classifies cargo after ShipStaticData enrichment survives subsequent PositionReports', () => {
    // 1. First PositionReport (no pending static → shipTypeCode: null)
    applyShipUnionUpdate(cache, [{
      mmsi: '123456789', lat: 1, lon: 2, sog: 5, cog: 90, heading: 90,
      navStatus: 0, name: '', shipTypeCode: null, flag: null, destination: null,
    }], 1000, 0);
    expect(computeShipType(cache.get('123456789'))).toBe('other'); // no code yet

    // 2. ShipStaticData arrives (mirrors shipsCollector.mjs enrichment)
    const existing = cache.get('123456789');
    cache.set('123456789', { ...existing, name: 'MV ATLAS', shipTypeCode: 72 }); // cargo
    expect(computeShipType(cache.get('123456789'))).toBe('cargo');

    // 3. Next PositionReport — shipTypeCode: null in entry, must NOT reset to null
    applyShipUnionUpdate(cache, [{
      mmsi: '123456789', lat: 1.1, lon: 2.1, sog: 6, cog: 91, heading: 91,
      navStatus: 0, name: '', shipTypeCode: null, flag: null, destination: null,
    }], 2000, 0);
    expect(computeShipType(cache.get('123456789'))).toBe('cargo'); // preserved!
    expect(cache.get('123456789').lat).toBe(1.1);                  // position updated
  });

  it('classifies tanker correctly and survives 5 position updates', () => {
    applyShipUnionUpdate(cache, [{
      mmsi: '999000001', lat: 50, lon: 0, sog: 10, cog: 180, heading: 180,
      navStatus: 0, name: '', shipTypeCode: null, flag: null, destination: null,
    }], 1000, 0);
    cache.set('999000001', { ...cache.get('999000001'), shipTypeCode: 84 }); // tanker
    for (let i = 1; i <= 5; i++) {
      applyShipUnionUpdate(cache, [{
        mmsi: '999000001', lat: 50 + i * 0.01, lon: 0, sog: 10, cog: 180, heading: 180,
        navStatus: 0, name: '', shipTypeCode: null, flag: null, destination: null,
      }], 1000 + i * 30_000, 0);
    }
    expect(computeShipType(cache.get('999000001'))).toBe('tanker');
  });

  it('produces diverse ship types (not all other) after static enrichment', () => {
    const testCases = [
      { mmsi: 'T001', code: 70, expected: 'cargo' },
      { mmsi: 'T002', code: 80, expected: 'tanker' },
      { mmsi: 'T003', code: 60, expected: 'passenger' },
      { mmsi: 'T004', code: 30, expected: 'fishing' },
      { mmsi: 'T005', code: 52, expected: 'tug' },
      { mmsi: 'T006', code: 36, expected: 'sailing' },
    ];
    for (const { mmsi, code, expected } of testCases) {
      applyShipUnionUpdate(cache, [{
        mmsi, lat: 0, lon: 0, sog: 0, cog: 0, heading: 0,
        navStatus: 0, name: '', shipTypeCode: null, flag: null, destination: null,
      }], 1000, 0);
      cache.set(mmsi, { ...cache.get(mmsi), shipTypeCode: code });
      // Simulate 3 PositionReports after static enrichment
      for (let i = 1; i <= 3; i++) {
        applyShipUnionUpdate(cache, [{
          mmsi, lat: i * 0.01, lon: 0, sog: 5, cog: 0, heading: 0,
          navStatus: 0, name: '', shipTypeCode: null, flag: null, destination: null,
        }], 1000 + i * 30_000, 0);
      }
      expect(computeShipType(cache.get(mmsi)), `mmsi ${mmsi} code ${code}`).toBe(expected);
    }
  });
});

// ---------------------------------------------------------------------------
// isRealMmsi — 9-digit MMSI vs VesselFinder SFL position-hash key
// ---------------------------------------------------------------------------

describe('isRealMmsi — trackable identity check', () => {
  it('accepts a real 9-digit MMSI', () => {
    expect(isRealMmsi('477639800')).toBe(true);
    expect(isRealMmsi('000000001')).toBe(true);
  });

  it('rejects VesselFinder SFL position-hash keys (no real MMSI)', () => {
    expect(isRealMmsi('vfsfl:53123:-1234')).toBe(false);
    expect(isRealMmsi('vfsfl:-29260:-177953')).toBe(false);
  });

  it('rejects wrong-length / non-numeric / empty / non-string', () => {
    expect(isRealMmsi('12345678')).toBe(false);   // 8 digits
    expect(isRealMmsi('1234567890')).toBe(false);  // 10 digits
    expect(isRealMmsi('12345678a')).toBe(false);
    expect(isRealMmsi('')).toBe(false);
    expect(isRealMmsi(undefined)).toBe(false);
    expect(isRealMmsi(null)).toBe(false);
    expect(isRealMmsi(477639800)).toBe(false);     // number, not string
  });
});

// ---------------------------------------------------------------------------
// classifyPersistence — the VesselFinder-history persist policy
// This is the exact decision the DB-write poll uses to choose which cache
// entries land in ship_snapshots/ships and under which source tag.
// ---------------------------------------------------------------------------

describe('classifyPersistence — persist policy + source tag', () => {
  const FRESH = 1_000; // freshCutoffMs; lastSeen must be >= this to persist

  it('persists a fresh AIS vessel tagged ais', () => {
    expect(classifyPersistence({ source: 'ais', mmsi: '477639800', lastSeen: 2_000 }, FRESH))
      .toEqual({ persist: true, source: 'ais' });
  });

  it('treats a missing source as ais (defensive default)', () => {
    expect(classifyPersistence({ mmsi: '477639800', lastSeen: 2_000 }, FRESH))
      .toEqual({ persist: true, source: 'ais' });
  });

  it('persists a fresh MMSI-bearing VesselFinder vessel tagged vesselfinder (the fix)', () => {
    expect(classifyPersistence({ source: 'vesselfinder', mmsi: '503059960', lastSeen: 2_000 }, FRESH))
      .toEqual({ persist: true, source: 'vesselfinder' });
  });

  it('does NOT persist a VesselFinder SFL gap-fill (position-hash key, no MMSI)', () => {
    expect(classifyPersistence({ source: 'vesselfinder', mmsi: 'vfsfl:53123:-1234', lastSeen: 2_000 }, FRESH))
      .toEqual({ persist: false, source: 'vesselfinder' });
  });

  it('does NOT persist a stale entry even with a real MMSI (avoids ghost rows)', () => {
    // lastSeen below the fresh cutoff → skipped regardless of source.
    expect(classifyPersistence({ source: 'ais', mmsi: '477639800', lastSeen: 500 }, FRESH))
      .toEqual({ persist: false, source: 'ais' });
    expect(classifyPersistence({ source: 'vesselfinder', mmsi: '503059960', lastSeen: 500 }, FRESH))
      .toEqual({ persist: false, source: 'vesselfinder' });
  });

  it('selects exactly one AIS-preferred row per MMSI from a mixed cache', () => {
    // Mirrors the poll: a vessel seen by BOTH sources is a single AIS-tagged
    // entry, so iterating the MMSI-keyed cache yields one row per MMSI.
    const cache = new Map([
      ['477639800', { source: 'ais', mmsi: '477639800', lastSeen: 2_000 }],          // AIS
      ['503059960', { source: 'vesselfinder', mmsi: '503059960', lastSeen: 2_000 }], // VF w/ MMSI
      ['vfsfl:1:2', { source: 'vesselfinder', mmsi: 'vfsfl:1:2', lastSeen: 2_000 }], // VF SFL
      ['111111111', { source: 'ais', mmsi: '111111111', lastSeen: 500 }],            // stale AIS
    ]);

    const persisted = [];
    for (const v of cache.values()) {
      const { persist, source } = classifyPersistence(v, FRESH);
      if (persist) persisted.push({ mmsi: v.mmsi, source });
    }

    expect(persisted).toEqual([
      { mmsi: '477639800', source: 'ais' },
      { mmsi: '503059960', source: 'vesselfinder' },
    ]);
  });
});
