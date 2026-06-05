/**
 * Tests for the shared glyph module and icon-selection helpers.
 *
 * The canvas drawing functions themselves require a real browser DOM and are
 * exercised by the live app; here we test the pure logic that selects the
 * right data URL from a pre-built cache.
 */
import { describe, it, expect } from 'vitest';
import { selectIcon, type IconCache } from '@/components/flights/icons';

// ---------------------------------------------------------------------------
// Fake icon caches — stand-ins for the canvas-generated data URLs
// ---------------------------------------------------------------------------

const FLIGHT_ICONS: IconCache = {
  planeDefault:     'plane:default',
  planeSelected:    'plane:selected',
  planeMilitary:    'plane:military',
  planeInteresting: 'plane:interesting',
  groundDefault:    'ground:default',
  groundSelected:   'ground:selected',
  haloIcon:         'halo',
};

// ---------------------------------------------------------------------------
// selectIcon — flight icon selection
// ---------------------------------------------------------------------------

describe('selectIcon — flight icon selection', () => {
  it('returns planeDefault for a normal airborne aircraft', () => {
    expect(selectIcon(FLIGHT_ICONS, false, false)).toBe('plane:default');
  });

  it('returns planeMilitary for a military aircraft', () => {
    expect(selectIcon(FLIGHT_ICONS, false, false, true, false)).toBe('plane:military');
  });

  it('returns planeInteresting for an interesting aircraft', () => {
    expect(selectIcon(FLIGHT_ICONS, false, false, false, true)).toBe('plane:interesting');
  });

  it('selected airborne aircraft returns planeSelected (selected wins over category)', () => {
    expect(selectIcon(FLIGHT_ICONS, false, true, true, false)).toBe('plane:selected');
    expect(selectIcon(FLIGHT_ICONS, false, true, false, true)).toBe('plane:selected');
    expect(selectIcon(FLIGHT_ICONS, false, true)).toBe('plane:selected');
  });

  it('returns groundDefault for an on-ground aircraft', () => {
    expect(selectIcon(FLIGHT_ICONS, true, false)).toBe('ground:default');
  });

  it('returns groundSelected when on-ground and selected', () => {
    expect(selectIcon(FLIGHT_ICONS, true, true)).toBe('ground:selected');
  });

  it('selected beats on-ground for the ground-selected icon', () => {
    // On-ground + selected → groundSelected, not planeSelected
    expect(selectIcon(FLIGHT_ICONS, true, true, false, false)).toBe('ground:selected');
  });

  it('isMilitary is ignored when on ground', () => {
    // Ground check happens before category check — stays groundDefault
    expect(selectIcon(FLIGHT_ICONS, true, false, true, false)).toBe('ground:default');
  });
});
