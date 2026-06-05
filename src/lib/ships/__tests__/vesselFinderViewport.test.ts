import { describe, it, expect } from 'vitest';
import {
  sflPositionKey,
  rekeyViewportShip,
  parseViewportShips,
  deriveViewportZoom,
  shouldFetchViewport,
  bboxToViewportParam,
} from '../vesselFinderClient';
import { parseShipsGlobalResponse } from '../aisStream';
import type { Ship } from '../types';
import type { Bbox } from '@/lib/viewport/bbox';

// ---------------------------------------------------------------------------
// Helpers — real fixtures, no mocks. The viewport endpoint emits the SAME wire
// shape as /api/ships/global, so we build raw server entries the same way the
// global-feed parser test does.
// ---------------------------------------------------------------------------

/** Raw viewport-endpoint wire entry (same shape as /api/ships/global). */
function makeViewportEntry(overrides: Record<string, unknown> = {}) {
  return {
    mmsi: '123456789',
    name: 'TEST VESSEL',
    lat: 51.5,
    lon: -0.1,
    sog: 8.5,
    cog: 270.0,
    heading: 270.0,
    navStatus: 15,
    shipType: 'cargo',
    source: 'vesselfinder',
    lastUpdate: 1780144493000,
    ...overrides,
  };
}

/** A fully-populated parsed Ship; override any field per-case. */
function makeShip(overrides: Partial<Ship> = {}): Ship {
  return {
    mmsi: '123456789',
    name: 'TEST VESSEL',
    lat: 51.5,
    lon: -0.1,
    sog: 8.5,
    cog: 270,
    heading: 270,
    lastUpdate: 1780144493000,
    shipType: 'cargo',
    navStatus: 15,
    source: 'vesselfinder',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// sflPositionKey — stable ~111 m position hash; MUST mirror the server's
// sflPositionKey in proxy/db/vesselfinderCollector.mjs exactly.
// ---------------------------------------------------------------------------

describe('sflPositionKey', () => {
  it('builds a vfsfl:<round(lat*1000)>:<round(lon*1000)> key', () => {
    expect(sflPositionKey(51.5079, -0.1281)).toBe('vfsfl:51508:-128');
  });

  it('rounds to the nearest 1/1000 degree (≈111 m), not truncates', () => {
    // 12.3456 * 1000 = 12345.6 → rounds to 12346; -7.8909 * 1000 = -7890.9 → -7891
    expect(sflPositionKey(12.3456, -7.8909)).toBe('vfsfl:12346:-7891');
  });

  it('is deterministic — same coordinates always yield the same key', () => {
    expect(sflPositionKey(40.0, 30.0)).toBe(sflPositionKey(40.0, 30.0));
    expect(sflPositionKey(40.0, 30.0)).toBe('vfsfl:40000:30000');
  });

  it('collapses positions within the same ~111 m cell to one key (de-dup intent)', () => {
    // 51.50749 and 51.50751 both round to 51508 (51507.49 → 51507, 51507.51 → 51508)
    // Use two coordinates that clearly fall in the same milli-degree bucket.
    expect(sflPositionKey(51.5004, 0.5004)).toBe(sflPositionKey(51.50041, 0.50036));
  });
});

// ---------------------------------------------------------------------------
// rekeyViewportShip — real MMSI kept; SFL gap-fills re-keyed by position so
// they dedupe against the global feed's vfsfl: entries.
// ---------------------------------------------------------------------------

describe('rekeyViewportShip', () => {
  it('keeps a real 9-digit MMSI unchanged', () => {
    const ship = makeShip({ mmsi: '477123456' });
    const out = rekeyViewportShip(ship);
    expect(out.mmsi).toBe('477123456');
  });

  it('re-keys a counter-based vf_sfl_<n> SFL blip to its position hash', () => {
    const ship = makeShip({ mmsi: 'vf_sfl_0', lat: 36.1, lon: -5.35 });
    const out = rekeyViewportShip(ship);
    expect(out.mmsi).toBe('vfsfl:36100:-5350');
  });

  it('re-keys any non-9-digit MMSI (e.g. vf_sfl_99)', () => {
    const ship = makeShip({ mmsi: 'vf_sfl_99', lat: 1.234, lon: 103.987 });
    const out = rekeyViewportShip(ship);
    expect(out.mmsi).toBe('vfsfl:1234:103987');
  });

  it('always tags the result source: "vesselfinder"', () => {
    const real = rekeyViewportShip(makeShip({ mmsi: '477123456', source: undefined }));
    const sfl = rekeyViewportShip(makeShip({ mmsi: 'vf_sfl_3', source: undefined }));
    expect(real.source).toBe('vesselfinder');
    expect(sfl.source).toBe('vesselfinder');
  });

  it('does not mutate the original SFL ship object', () => {
    const ship = makeShip({ mmsi: 'vf_sfl_0', lat: 10, lon: 20 });
    rekeyViewportShip(ship);
    expect(ship.mmsi).toBe('vf_sfl_0');
  });

  it('treats a short numeric string (not 9 digits) as an SFL gap-fill', () => {
    const ship = makeShip({ mmsi: '12345', lat: 5, lon: 6 });
    const out = rekeyViewportShip(ship);
    expect(out.mmsi).toBe('vfsfl:5000:6000');
  });
});

// ---------------------------------------------------------------------------
// parseViewportShips — reuse the global-feed parser + re-key SFL blips.
// ---------------------------------------------------------------------------

describe('parseViewportShips', () => {
  it('parses a well-formed viewport response and tags every ship vesselfinder', () => {
    const data = { ships: [makeViewportEntry()], bbox: '−1,50,1,52', zoom: 8, fetchedAt: Date.now() };
    const ships = parseViewportShips(data);
    expect(ships).toHaveLength(1);
    expect(ships[0]!.source).toBe('vesselfinder');
  });

  it('re-keys SFL gap-fills to their position hash on the way through', () => {
    const data = {
      ships: [
        makeViewportEntry({ mmsi: '477123456', lat: 51.5, lon: -0.1 }),
        makeViewportEntry({ mmsi: 'vf_sfl_0', lat: 36.14, lon: -5.35 }),
      ],
    };
    const ships = parseViewportShips(data);
    expect(ships).toHaveLength(2);
    expect(ships[0]!.mmsi).toBe('477123456');
    expect(ships[1]!.mmsi).toBe('vfsfl:36140:-5350');
  });

  it('returns [] for a malformed payload (non-fatal)', () => {
    expect(parseViewportShips(null)).toEqual([]);
    expect(parseViewportShips({})).toEqual([]);
    expect(parseViewportShips({ ships: [] })).toEqual([]);
  });

  it('drops entries with invalid coordinates but keeps valid ones', () => {
    const data = {
      ships: [
        makeViewportEntry({ mmsi: 'vf_sfl_0', lat: NaN }),
        makeViewportEntry({ mmsi: '477123456', lat: 12.5, lon: 99.5 }),
      ],
    };
    const ships = parseViewportShips(data);
    expect(ships).toHaveLength(1);
    expect(ships[0]!.mmsi).toBe('477123456');
  });
});

// ---------------------------------------------------------------------------
// shouldFetchViewport — the zoomed-in gating predicate. Only fire when the
// camera is zoomed in (NOT whole-globe) AND a usable bbox is known.
// ---------------------------------------------------------------------------

describe('shouldFetchViewport', () => {
  const validBbox: Bbox = { minLat: 50, maxLat: 52, minLon: -1, maxLon: 1 };

  it('returns false when whole-globe (rely on the global feed)', () => {
    expect(shouldFetchViewport(true, validBbox)).toBe(false);
  });

  it('returns true when zoomed in with a usable bbox', () => {
    expect(shouldFetchViewport(false, validBbox)).toBe(true);
  });

  it('returns false when zoomed in but the bbox is null/undefined (unresolved)', () => {
    expect(shouldFetchViewport(false, null)).toBe(false);
    expect(shouldFetchViewport(false, undefined)).toBe(false);
  });

  it('returns false for a degenerate (inverted-lat) bbox', () => {
    const degenerate: Bbox = { minLat: 52, maxLat: 50, minLon: -1, maxLon: 1 };
    expect(shouldFetchViewport(false, degenerate)).toBe(false);
  });

  it('returns false for a zero-area bbox', () => {
    const zeroArea: Bbox = { minLat: 50, maxLat: 50, minLon: 0, maxLon: 0 };
    expect(shouldFetchViewport(false, zeroArea)).toBe(false);
  });

  it('narrows the type to Bbox when it returns true', () => {
    const maybe: Bbox | null = validBbox;
    if (shouldFetchViewport(false, maybe)) {
      // Type narrowed — accessing fields must compile without a null-check.
      expect(maybe.minLon).toBe(-1);
    }
  });
});

// ---------------------------------------------------------------------------
// deriveViewportZoom — slippy-map zoom hint from a bbox span (mirrors the
// server's deriveZoomFromBbox). Smaller box → higher zoom.
// ---------------------------------------------------------------------------

describe('deriveViewportZoom', () => {
  it('always returns a non-negative integer', () => {
    const z = deriveViewportZoom({ minLat: 50, maxLat: 52, minLon: -1, maxLon: 1 });
    expect(Number.isInteger(z)).toBe(true);
    expect(z).toBeGreaterThanOrEqual(0);
  });

  it('gives a higher zoom for a smaller (more zoomed-in) bbox', () => {
    const wide = deriveViewportZoom({ minLat: 0, maxLat: 40, minLon: -40, maxLon: 40 });
    const tight = deriveViewportZoom({ minLat: 51.4, maxLat: 51.6, minLon: -0.2, maxLon: 0.2 });
    expect(tight).toBeGreaterThan(wide);
  });

  it('gives zoom 0 for a full-globe longitude span', () => {
    expect(deriveViewportZoom({ minLat: -90, maxLat: 90, minLon: -180, maxLon: 180 })).toBe(0);
  });

  it('handles an antimeridian-crossing bbox (minLon > maxLon) without NaN', () => {
    const z = deriveViewportZoom({ minLat: 0, maxLat: 10, minLon: 170, maxLon: -170 });
    expect(Number.isFinite(z)).toBe(true);
    expect(z).toBeGreaterThanOrEqual(0);
  });
});

// ---------------------------------------------------------------------------
// bboxToViewportParam — query-string order MUST be minLon,minLat,maxLon,maxLat
// (NOT the Bbox field order), matching the server's expected parse.
// ---------------------------------------------------------------------------

describe('bboxToViewportParam', () => {
  it('emits minLon,minLat,maxLon,maxLat in that exact order', () => {
    const bbox: Bbox = { minLat: 50, maxLat: 52, minLon: -1, maxLon: 3 };
    expect(bboxToViewportParam(bbox)).toBe('-1,50,3,52');
  });

  it('preserves negative and fractional coordinates', () => {
    const bbox: Bbox = { minLat: -33.95, maxLat: -33.8, minLon: 18.35, maxLon: 18.55 };
    expect(bboxToViewportParam(bbox)).toBe('18.35,-33.95,18.55,-33.8');
  });
});

// ---------------------------------------------------------------------------
// source passthrough — parseShipsGlobalResponse must tag provenance so the
// unified feed knows which vessels are VesselFinder gap-fills (amber tint).
// ---------------------------------------------------------------------------

describe('parseShipsGlobalResponse — source provenance tag', () => {
  function makeGlobalEntry(overrides: Record<string, unknown> = {}) {
    return {
      mmsi: '123456789',
      name: 'TEST VESSEL',
      lat: 51.5,
      lon: -0.1,
      sog: 8.5,
      cog: 270.0,
      heading: 268.0,
      navStatus: 0,
      shipType: 'cargo',
      lastUpdate: 1780144493000,
      ...overrides,
    };
  }

  it('passes through source: "vesselfinder"', () => {
    const ship = parseShipsGlobalResponse({ ships: [makeGlobalEntry({ source: 'vesselfinder' })] })[0]!;
    expect(ship.source).toBe('vesselfinder');
  });

  it('passes through source: "ais"', () => {
    const ship = parseShipsGlobalResponse({ ships: [makeGlobalEntry({ source: 'ais' })] })[0]!;
    expect(ship.source).toBe('ais');
  });

  it('defaults a record with no source to "ais"', () => {
    const ship = parseShipsGlobalResponse({ ships: [makeGlobalEntry()] })[0]!;
    expect(ship.source).toBe('ais');
  });

  it('defaults an unrecognised source value to "ais"', () => {
    const ship = parseShipsGlobalResponse({ ships: [makeGlobalEntry({ source: 'garbage' })] })[0]!;
    expect(ship.source).toBe('ais');
  });
});
