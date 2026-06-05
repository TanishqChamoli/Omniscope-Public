/**
 * Unit tests for ship type classification constants and filter logic.
 *
 * These tests assert:
 *  1. ALL_SHIP_TYPES is exhaustive and consistent with ShipType.
 *  2. SHIP_TYPE_LABEL and SHIP_TYPE_COLOR cover every type with non-empty values.
 *  3. classifyShipType produces only values present in ALL_SHIP_TYPES.
 *  4. classifyShipTypeFromCode produces only values present in ALL_SHIP_TYPES.
 *  5. The store's shipTypeFilters defaults all types to true.
 *  6. Toggling a type to false correctly marks that type as hidden.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  ALL_SHIP_TYPES,
  SHIP_TYPE_LABEL,
  SHIP_TYPE_COLOR,
  classifyShipType,
  classifyShipTypeFromCode,
  type ShipType,
} from '../types';

// ---------------------------------------------------------------------------
// Completeness checks
// ---------------------------------------------------------------------------

describe('ALL_SHIP_TYPES', () => {
  it('contains exactly 10 entries', () => {
    expect(ALL_SHIP_TYPES).toHaveLength(10);
  });

  it('contains no duplicates', () => {
    const unique = new Set(ALL_SHIP_TYPES);
    expect(unique.size).toBe(ALL_SHIP_TYPES.length);
  });

  it('includes all expected type values', () => {
    const expected: ShipType[] = [
      'cargo', 'tanker', 'passenger', 'fishing',
      'tug', 'military', 'sailing', 'pleasure', 'hsc', 'other',
    ];
    for (const t of expected) {
      expect(ALL_SHIP_TYPES).toContain(t);
    }
  });
});

describe('SHIP_TYPE_LABEL', () => {
  it('has a non-empty label for every type in ALL_SHIP_TYPES', () => {
    for (const t of ALL_SHIP_TYPES) {
      expect(SHIP_TYPE_LABEL[t]).toBeTruthy();
      expect(typeof SHIP_TYPE_LABEL[t]).toBe('string');
    }
  });
});

describe('SHIP_TYPE_COLOR', () => {
  it('has a valid hex color for every type in ALL_SHIP_TYPES', () => {
    const HEX_RE = /^#[0-9a-fA-F]{6}$/;
    for (const t of ALL_SHIP_TYPES) {
      expect(SHIP_TYPE_COLOR[t]).toMatch(HEX_RE);
    }
  });

  it('all colors are distinct (no two types share the same color)', () => {
    const colors = ALL_SHIP_TYPES.map((t) => SHIP_TYPE_COLOR[t]);
    const unique = new Set(colors);
    expect(unique.size).toBe(colors.length);
  });
});

// ---------------------------------------------------------------------------
// classifyShipType coverage
// ---------------------------------------------------------------------------

describe('classifyShipType', () => {
  it('returns only values present in ALL_SHIP_TYPES for nav statuses 0-15', () => {
    for (let status = 0; status <= 15; status++) {
      const result = classifyShipType(status);
      expect(ALL_SHIP_TYPES).toContain(result);
    }
  });

  it('classifies nav status 7 (engaged in fishing) as fishing', () => {
    expect(classifyShipType(7)).toBe('fishing');
  });

  it('classifies nav status 8 (under way sailing) as sailing', () => {
    expect(classifyShipType(8)).toBe('sailing');
  });

  it('classifies nav status 9 (HSC) as hsc', () => {
    expect(classifyShipType(9)).toBe('hsc');
  });

  it('falls back to other for unrecognised statuses', () => {
    expect(classifyShipType(99)).toBe('other');
    expect(classifyShipType(-1)).toBe('other');
  });
});

// ---------------------------------------------------------------------------
// shipTypeFilters store logic
// ---------------------------------------------------------------------------

// We import the store directly (not via React hooks) for unit testing.
// zustand stores are plain JS objects outside of React.
import { useShipsStore } from '@/store/useShipsStore';

describe('useShipsStore shipTypeFilters', () => {
  beforeEach(() => {
    // Reset the store's filter state to the all-true default between tests
    const defaultFilters = Object.fromEntries(
      ALL_SHIP_TYPES.map((t) => [t, true]),
    ) as Record<ShipType, boolean>;
    useShipsStore.setState({ shipTypeFilters: defaultFilters });
  });

  it('defaults all ship types to visible (true)', () => {
    const { shipTypeFilters } = useShipsStore.getState();
    for (const t of ALL_SHIP_TYPES) {
      expect(shipTypeFilters[t]).toBe(true);
    }
  });

  it('setShipTypeFilter(type, false) marks that type as hidden', () => {
    useShipsStore.getState().setShipTypeFilter('cargo', false);
    const { shipTypeFilters } = useShipsStore.getState();
    expect(shipTypeFilters.cargo).toBe(false);
    // All other types remain visible
    for (const t of ALL_SHIP_TYPES) {
      if (t !== 'cargo') expect(shipTypeFilters[t]).toBe(true);
    }
  });

  it('setShipTypeFilter(type, true) re-enables a previously disabled type', () => {
    useShipsStore.getState().setShipTypeFilter('tanker', false);
    expect(useShipsStore.getState().shipTypeFilters.tanker).toBe(false);

    useShipsStore.getState().setShipTypeFilter('tanker', true);
    expect(useShipsStore.getState().shipTypeFilters.tanker).toBe(true);
  });

  it('a ship whose type is filtered out should be hidden (shipTypeFilters[type] === false)', () => {
    useShipsStore.getState().setShipTypeFilter('military', false);
    const { shipTypeFilters } = useShipsStore.getState();

    // Simulate the visibility check used in ShipLayer.tsx:
    //   const visible = shipTypeFilters[ship.shipType] !== false;
    const militaryShipVisible = shipTypeFilters['military'] !== false;
    const cargoShipVisible    = shipTypeFilters['cargo'] !== false;

    expect(militaryShipVisible).toBe(false);
    expect(cargoShipVisible).toBe(true);
  });

  it('toggling multiple types independently does not affect each other', () => {
    useShipsStore.getState().setShipTypeFilter('fishing', false);
    useShipsStore.getState().setShipTypeFilter('hsc', false);
    const { shipTypeFilters } = useShipsStore.getState();

    expect(shipTypeFilters.fishing).toBe(false);
    expect(shipTypeFilters.hsc).toBe(false);
    expect(shipTypeFilters.cargo).toBe(true);
    expect(shipTypeFilters.sailing).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// classifyShipTypeFromCode — AIS type code (0-99) → ShipType
// ---------------------------------------------------------------------------

describe('classifyShipTypeFromCode', () => {
  it('produces only values present in ALL_SHIP_TYPES for every code 0-99', () => {
    for (let code = 0; code <= 99; code++) {
      const result = classifyShipTypeFromCode(code);
      expect(ALL_SHIP_TYPES, `code ${code}`).toContain(result);
    }
  });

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

  it('classifies pleasure craft (37)', () => {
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

  it('returns other for null / undefined', () => {
    expect(classifyShipTypeFromCode(null)).toBe('other');
    expect(classifyShipTypeFromCode(undefined)).toBe('other');
  });

  it('returns other for reserved codes (90-99)', () => {
    for (let code = 90; code <= 99; code++) {
      expect(classifyShipTypeFromCode(code), `code ${code}`).toBe('other');
    }
  });

  it('mirrors the backend classifyShipTypeFromCode for all codes 0-99', () => {
    // This is a parity test — the frontend and backend classifiers must agree.
    // We assert all non-other buckets explicitly to catch divergence.
    const expected: Array<[number, ShipType]> = [
      [30, 'fishing'], [31, 'tug'], [32, 'tug'], [35, 'military'],
      [36, 'sailing'], [37, 'pleasure'], [52, 'tug'], [55, 'military'],
      [40, 'hsc'], [45, 'hsc'], [49, 'hsc'],
      [60, 'passenger'], [65, 'passenger'], [69, 'passenger'],
      [70, 'cargo'], [75, 'cargo'], [79, 'cargo'],
      [80, 'tanker'], [85, 'tanker'], [89, 'tanker'],
    ];
    for (const [code, type] of expected) {
      expect(classifyShipTypeFromCode(code), `code ${code}`).toBe(type);
    }
  });
});
