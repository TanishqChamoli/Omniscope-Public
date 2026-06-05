// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  classifyFromDbFlags,
  classifyAircraft,
  DEFAULT_FLIGHT_TYPE_FILTER,
  FLIGHT_CATEGORIES,
} from '../category';

describe('classifyFromDbFlags — raw dbFlags bitfield → FlightCategory', () => {
  // ── military (bit 0) ──────────────────────────────────────────────────────

  it('classifies as military when bit 0 is set', () => {
    expect(classifyFromDbFlags(1)).toBe('military');
  });

  it('classifies as military when both bits 0 and 1 are set (mil wins)', () => {
    expect(classifyFromDbFlags(3)).toBe('military');
  });

  it('classifies as military with PIA/LADD bits also set', () => {
    expect(classifyFromDbFlags(7)).toBe('military');  // 1+2+4
    expect(classifyFromDbFlags(9)).toBe('military');  // 1+8
    expect(classifyFromDbFlags(15)).toBe('military'); // all bits
  });

  // ── interesting (bit 1, not bit 0) ────────────────────────────────────────

  it('classifies as interesting when only bit 1 is set', () => {
    expect(classifyFromDbFlags(2)).toBe('interesting');
  });

  it('classifies as interesting with PIA/LADD bits also set (no military)', () => {
    expect(classifyFromDbFlags(6)).toBe('interesting');  // 2+4
    expect(classifyFromDbFlags(10)).toBe('interesting'); // 2+8
  });

  // ── normal (no military/interesting bits) ─────────────────────────────────

  it('classifies as normal when no flags are set', () => {
    expect(classifyFromDbFlags(0)).toBe('normal');
  });

  it('classifies as normal for PIA-only (bit 2)', () => {
    expect(classifyFromDbFlags(4)).toBe('normal');
  });

  it('classifies as normal for LADD-only (bit 3)', () => {
    expect(classifyFromDbFlags(8)).toBe('normal');
  });

  it('classifies as normal for PIA + LADD (bits 2+3)', () => {
    expect(classifyFromDbFlags(12)).toBe('normal');
  });
});

describe('classifyAircraft — normalized boolean flags → FlightCategory', () => {
  it('classifies as military when isMilitary is true', () => {
    expect(classifyAircraft(true, false)).toBe('military');
  });

  it('classifies as military when both flags are true (mil wins)', () => {
    expect(classifyAircraft(true, true)).toBe('military');
  });

  it('classifies as interesting when isInteresting is true and not military', () => {
    expect(classifyAircraft(false, true)).toBe('interesting');
  });

  it('classifies as normal when both flags are false', () => {
    expect(classifyAircraft(false, false)).toBe('normal');
  });
});

describe('DEFAULT_FLIGHT_TYPE_FILTER — all categories enabled by default', () => {
  it('has all three categories set to true', () => {
    expect(DEFAULT_FLIGHT_TYPE_FILTER.military).toBe(true);
    expect(DEFAULT_FLIGHT_TYPE_FILTER.interesting).toBe(true);
    expect(DEFAULT_FLIGHT_TYPE_FILTER.normal).toBe(true);
  });
});

describe('FLIGHT_CATEGORIES — ordered list of all categories', () => {
  it('contains exactly the three core categories', () => {
    expect(FLIGHT_CATEGORIES).toHaveLength(3);
    expect(FLIGHT_CATEGORIES).toContain('military');
    expect(FLIGHT_CATEGORIES).toContain('interesting');
    expect(FLIGHT_CATEGORIES).toContain('normal');
  });

  it('lists military first (highest-priority)', () => {
    expect(FLIGHT_CATEGORIES[0]).toBe('military');
  });
});
