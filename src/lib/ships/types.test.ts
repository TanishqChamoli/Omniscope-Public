import { describe, it, expect } from 'vitest';
import { parsePositionReport, classifyShipType } from './types';
import type { AisStreamMessage } from './types';

// The exact message the user pasted from the live wss://stream.aisstream.io feed.
const REAL_MESSAGE: AisStreamMessage = {
  Message: {
    PositionReport: {
      Cog: 167.5,
      Latitude: -22.83281,
      Longitude: -43.159485000000004,
      MessageID: 1,
      NavigationalStatus: 8,
      RateOfTurn: -128,
      Sog: 0,
      TrueHeading: 511,
      UserID: 710011810,
      Valid: true,
    },
  },
  MessageType: 'PositionReport',
  MetaData: {
    MMSI: 710011810,
    MMSI_String: 710011810,
    ShipName: 'LOCAR LH XVIII      ',
    latitude: -22.83281,
    longitude: -43.15949,
    time_utc: '2026-05-29 22:31:19.251687666 +0000 UTC',
  },
};

const NOW = 1780093996109;

describe('parsePositionReport', () => {
  it('parses the real live AIS Stream message into a Ship', () => {
    const result = parsePositionReport(REAL_MESSAGE, NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { ship } = result;

    // MMSI arrives as a NUMBER on the live feed; must be coerced to string.
    expect(ship.mmsi).toBe('710011810');
    expect(typeof ship.mmsi).toBe('string');

    // ShipName has trailing padding whitespace that must be trimmed.
    expect(ship.name).toBe('LOCAR LH XVIII');

    expect(ship.lat).toBeCloseTo(-22.83281, 5);
    expect(ship.lon).toBeCloseTo(-43.15949, 5);
    expect(ship.sog).toBe(0);
    expect(ship.cog).toBe(167.5);

    // TrueHeading 511 = "not available" → falls back to Cog.
    expect(ship.heading).toBe(167.5);

    // NavigationalStatus 8 = "under way sailing".
    expect(ship.shipType).toBe('sailing');
    expect(ship.navStatus).toBe(8);

    expect(ship.lastUpdate).toBe(NOW);
  });

  it('uses TrueHeading when it is a valid value', () => {
    const msg: AisStreamMessage = {
      ...REAL_MESSAGE,
      Message: {
        PositionReport: {
          ...REAL_MESSAGE.Message.PositionReport!,
          TrueHeading: 90,
        },
      },
    };
    const result = parsePositionReport(msg, NOW);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.ship.heading).toBe(90);
  });

  it('falls back to PositionReport lat/lon when MetaData omits them', () => {
    const msg = {
      ...REAL_MESSAGE,
      MetaData: {
        ...REAL_MESSAGE.MetaData,
        latitude: undefined as unknown as number,
        longitude: undefined as unknown as number,
      },
    };
    const result = parsePositionReport(msg, NOW);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ship.lat).toBeCloseTo(-22.83281, 5);
      expect(result.ship.lon).toBeCloseTo(-43.159485, 5);
    }
  });

  it('coerces MMSI_String number when MMSI is absent', () => {
    const msg = {
      ...REAL_MESSAGE,
      MetaData: {
        ...REAL_MESSAGE.MetaData,
        MMSI: undefined as unknown as number,
      },
    };
    const result = parsePositionReport(msg, NOW);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.ship.mmsi).toBe('710011810');
  });

  it('rejects a message with no PositionReport', () => {
    const msg = { ...REAL_MESSAGE, Message: {} } as AisStreamMessage;
    const result = parsePositionReport(msg, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/PositionReport/);
  });

  it('rejects a null-island (0,0) position', () => {
    const msg: AisStreamMessage = {
      ...REAL_MESSAGE,
      MetaData: { ...REAL_MESSAGE.MetaData, latitude: 0, longitude: 0 },
      Message: {
        PositionReport: {
          ...REAL_MESSAGE.Message.PositionReport!,
          Latitude: 0,
          Longitude: 0,
        },
      },
    };
    const result = parsePositionReport(msg, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/null-island/);
  });

  it('keeps valid positions on the equator / prime meridian when only one axis is 0', () => {
    const msg: AisStreamMessage = {
      ...REAL_MESSAGE,
      MetaData: { ...REAL_MESSAGE.MetaData, latitude: 0, longitude: -43.15949 },
    };
    const result = parsePositionReport(msg, NOW);
    expect(result.ok).toBe(true);
  });
});

describe('classifyShipType', () => {
  it('maps navigational status 8 to sailing', () => {
    expect(classifyShipType(8)).toBe('sailing');
  });
  it('maps navigational status 7 to fishing', () => {
    expect(classifyShipType(7)).toBe('fishing');
  });
  it('defaults unknown status to other', () => {
    expect(classifyShipType(99)).toBe('other');
  });
});
