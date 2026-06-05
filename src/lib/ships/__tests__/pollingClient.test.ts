import { describe, it, expect } from 'vitest';
import { parseShipsGlobalResponse } from '../aisStream';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeServerEntry(overrides: Record<string, unknown> = {}) {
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

// ---------------------------------------------------------------------------
// parseShipsGlobalResponse — /api/ships/global → Ship[]
// ---------------------------------------------------------------------------

describe('parseShipsGlobalResponse', () => {
  it('parses a well-formed response into Ship[]', () => {
    const data = { ships: [makeServerEntry()], total: 1, updatedAt: null, queriedAt: Date.now() };
    const ships = parseShipsGlobalResponse(data);
    expect(ships).toHaveLength(1);
    const ship = ships[0]!;
    expect(ship.mmsi).toBe('123456789');
    expect(ship.name).toBe('TEST VESSEL');
    expect(ship.lat).toBeCloseTo(51.5, 5);
    expect(ship.lon).toBeCloseTo(-0.1, 5);
    expect(ship.sog).toBe(8.5);
    expect(ship.cog).toBe(270.0);
    expect(ship.heading).toBe(268.0);
    expect(ship.navStatus).toBe(0);
    expect(ship.shipType).toBe('cargo');
    expect(ship.lastUpdate).toBe(1780144493000);
  });

  it('coerces numeric MMSI to string', () => {
    const data = { ships: [makeServerEntry({ mmsi: 123456789 as unknown as string })] };
    const ships = parseShipsGlobalResponse(data);
    expect(ships[0]!.mmsi).toBe('123456789');
    expect(typeof ships[0]!.mmsi).toBe('string');
  });

  it('returns [] for non-object input', () => {
    expect(parseShipsGlobalResponse(null)).toEqual([]);
    expect(parseShipsGlobalResponse(undefined)).toEqual([]);
    expect(parseShipsGlobalResponse('string')).toEqual([]);
    expect(parseShipsGlobalResponse(42)).toEqual([]);
  });

  it('returns [] when ships field is missing', () => {
    expect(parseShipsGlobalResponse({ total: 0 })).toEqual([]);
  });

  it('returns [] for empty ships array', () => {
    expect(parseShipsGlobalResponse({ ships: [] })).toEqual([]);
  });

  it('skips entries with missing MMSI', () => {
    const data = { ships: [makeServerEntry({ mmsi: '' }), makeServerEntry({ mmsi: '999999999' })] };
    const ships = parseShipsGlobalResponse(data);
    expect(ships).toHaveLength(1);
    expect(ships[0]!.mmsi).toBe('999999999');
  });

  it('skips entries with invalid lat/lon', () => {
    const data = {
      ships: [
        makeServerEntry({ lat: NaN }),
        makeServerEntry({ lon: Infinity }),
        makeServerEntry({ lat: 0, lon: 0, mmsi: '111111111' }), // valid (not null-island for the parser)
      ],
    };
    const ships = parseShipsGlobalResponse(data);
    // Only the valid entry survives
    expect(ships).toHaveLength(1);
    expect(ships[0]!.mmsi).toBe('111111111');
  });

  it('normalizes unknown shipType to "other"', () => {
    const data = { ships: [makeServerEntry({ shipType: 'submarine' })] };
    const ships = parseShipsGlobalResponse(data);
    expect(ships[0]!.shipType).toBe('other');
  });

  it('accepts all valid ShipType values', () => {
    const validTypes = ['cargo', 'tanker', 'passenger', 'fishing', 'tug', 'military', 'sailing', 'pleasure', 'hsc', 'other'];
    for (const type of validTypes) {
      const data = { ships: [makeServerEntry({ shipType: type })] };
      const ships = parseShipsGlobalResponse(data);
      expect(ships[0]!.shipType, `type: ${type}`).toBe(type);
    }
  });

  it('defaults sog/cog/heading to 0 when missing', () => {
    const data = { ships: [makeServerEntry({ sog: undefined, cog: undefined, heading: undefined })] };
    const ships = parseShipsGlobalResponse(data);
    expect(ships[0]!.sog).toBe(0);
    expect(ships[0]!.cog).toBe(0);
    expect(ships[0]!.heading).toBe(0);
  });

  it('defaults navStatus to 15 (undefined/default) when missing', () => {
    const data = { ships: [makeServerEntry({ navStatus: undefined })] };
    const ships = parseShipsGlobalResponse(data);
    expect(ships[0]!.navStatus).toBe(15);
  });

  it('defaults empty name to empty string', () => {
    const data = { ships: [makeServerEntry({ name: undefined })] };
    const ships = parseShipsGlobalResponse(data);
    expect(ships[0]!.name).toBe('');
  });

  it('parses multiple valid entries in order', () => {
    const data = {
      ships: [
        makeServerEntry({ mmsi: '100000001', lat: 10 }),
        makeServerEntry({ mmsi: '100000002', lat: 20 }),
        makeServerEntry({ mmsi: '100000003', lat: 30 }),
      ],
    };
    const ships = parseShipsGlobalResponse(data);
    expect(ships).toHaveLength(3);
    expect(ships[0]!.mmsi).toBe('100000001');
    expect(ships[1]!.mmsi).toBe('100000002');
    expect(ships[2]!.mmsi).toBe('100000003');
  });

  it('skips null and non-object items in the ships array', () => {
    const data = { ships: [null, 'string', 42, makeServerEntry({ mmsi: '555555555' })] };
    const ships = parseShipsGlobalResponse(data as { ships: unknown[] });
    expect(ships).toHaveLength(1);
    expect(ships[0]!.mmsi).toBe('555555555');
  });
});

// ---------------------------------------------------------------------------
// parseShipsGlobalResponse — anomaly flag passthrough (additive, optional)
// ---------------------------------------------------------------------------

describe('parseShipsGlobalResponse — anomaly flags', () => {
  it('passes through impossibleSpeed + impliedSpeedKn when the server flags them', () => {
    const data = { ships: [makeServerEntry({ impossibleSpeed: true, impliedSpeedKn: 312 })] };
    const ship = parseShipsGlobalResponse(data)[0]!;
    expect(ship.impossibleSpeed).toBe(true);
    expect(ship.impliedSpeedKn).toBe(312);
  });

  it('passes through wentDark when the server flags it', () => {
    const data = { ships: [makeServerEntry({ wentDark: true })] };
    const ship = parseShipsGlobalResponse(data)[0]!;
    expect(ship.wentDark).toBe(true);
  });

  it('omits anomaly fields entirely for an unflagged ship', () => {
    const ship = parseShipsGlobalResponse({ ships: [makeServerEntry()] })[0]!;
    expect(ship.impossibleSpeed).toBeUndefined();
    expect(ship.impliedSpeedKn).toBeUndefined();
    expect(ship.wentDark).toBeUndefined();
  });

  it('only passes impossibleSpeed/wentDark when strictly true (ignores falsy/garbage)', () => {
    const data = {
      ships: [makeServerEntry({ impossibleSpeed: false, wentDark: 'yes' as unknown as boolean })],
    };
    const ship = parseShipsGlobalResponse(data)[0]!;
    expect(ship.impossibleSpeed).toBeUndefined();
    expect(ship.wentDark).toBeUndefined();
  });

  it('ignores a non-finite or non-number impliedSpeedKn', () => {
    const data = {
      ships: [
        makeServerEntry({ mmsi: '100000001', impliedSpeedKn: NaN }),
        makeServerEntry({ mmsi: '100000002', impliedSpeedKn: 'fast' as unknown as number }),
      ],
    };
    const ships = parseShipsGlobalResponse(data);
    expect(ships[0]!.impliedSpeedKn).toBeUndefined();
    expect(ships[1]!.impliedSpeedKn).toBeUndefined();
  });
});
