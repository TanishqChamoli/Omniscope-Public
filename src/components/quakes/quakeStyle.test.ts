import { describe, it, expect } from 'vitest';
import {
  isRecentQuake,
  magnitudeRadiusMeters,
  quakeStyle,
  FILL_ALPHA,
  OUTLINE_WIDTH_DEFAULT,
  OUTLINE_WIDTH_RECENT,
  RECENT_THRESHOLD_MS,
  SELECTED_OUTLINE,
  SELECTED_OUTLINE_WIDTH,
} from './quakeStyle';

describe('magnitudeRadiusMeters', () => {
  it('uses the 50,000 * 2^mag formula', () => {
    expect(magnitudeRadiusMeters(0)).toBe(50_000);
    expect(magnitudeRadiusMeters(1)).toBe(100_000);
    expect(magnitudeRadiusMeters(2)).toBe(200_000);
    expect(magnitudeRadiusMeters(5)).toBe(50_000 * 32);
  });

  it('is monotonically increasing with magnitude', () => {
    expect(magnitudeRadiusMeters(4)).toBeGreaterThan(magnitudeRadiusMeters(3));
    expect(magnitudeRadiusMeters(7)).toBeGreaterThan(magnitudeRadiusMeters(6));
  });

  it('returns a deterministic value (no time dependence)', () => {
    const a = magnitudeRadiusMeters(5.5);
    const b = magnitudeRadiusMeters(5.5);
    expect(a).toBe(b);
  });
});

describe('isRecentQuake', () => {
  const now = 1_000_000_000;

  it('returns true for quakes younger than the threshold', () => {
    expect(isRecentQuake(now - (RECENT_THRESHOLD_MS - 1), now)).toBe(true);
    expect(isRecentQuake(now - 1000, now)).toBe(true);
  });

  it('returns false at or beyond the threshold', () => {
    expect(isRecentQuake(now - RECENT_THRESHOLD_MS, now)).toBe(false);
    expect(isRecentQuake(now - (RECENT_THRESHOLD_MS + 1), now)).toBe(false);
  });

  it('treats a brand new quake as recent', () => {
    expect(isRecentQuake(now, now)).toBe(true);
  });
});

describe('quakeStyle — outline color by magnitude', () => {
  it('gray band (mag < 3)', () => {
    const s = quakeStyle(2, false, false);
    expect(s.outline).toEqual({ r: 163, g: 163, b: 163, a: 0.7 });
    expect(s.outlineWidth).toBe(OUTLINE_WIDTH_DEFAULT);
  });

  it('yellow band (3 <= mag < 5)', () => {
    const s = quakeStyle(4, false, false);
    expect(s.outline).toEqual({ r: 250, g: 204, b: 21, a: 0.85 });
    expect(s.outlineWidth).toBe(OUTLINE_WIDTH_DEFAULT);
  });

  it('orange band (5 <= mag < 6)', () => {
    const s = quakeStyle(5.5, false, false);
    expect(s.outline).toEqual({ r: 251, g: 146, b: 60, a: 0.9 });
    expect(s.outlineWidth).toBe(OUTLINE_WIDTH_DEFAULT);
  });

  it('red band (mag >= 6)', () => {
    const s = quakeStyle(7, false, false);
    expect(s.outline).toEqual({ r: 239, g: 68, b: 68, a: 0.95 });
    expect(s.outlineWidth).toBe(OUTLINE_WIDTH_DEFAULT);
  });

  it('handles negative magnitude (falls in gray band)', () => {
    const s = quakeStyle(-0.5, false, false);
    expect(s.outline).toEqual({ r: 163, g: 163, b: 163, a: 0.7 });
  });
});

describe('quakeStyle — fill is always a faint, pickable tint', () => {
  it('uses FILL_ALPHA and matches the magnitude hue', () => {
    const s = quakeStyle(4, false, false);
    expect(s.fill).toEqual({ r: 250, g: 204, b: 21, a: FILL_ALPHA });
  });

  it('keeps a non-zero fill alpha so the interior is click-pickable', () => {
    for (const mag of [1, 4, 5.5, 8]) {
      const s = quakeStyle(mag, false, false);
      expect(s.fill.a).toBeGreaterThan(0);
      expect(s.fill.a).toBeLessThan(0.2);
    }
  });

  it('fill stays faint even when selected', () => {
    const s = quakeStyle(7, true, true);
    expect(s.fill.a).toBe(FILL_ALPHA);
  });
});

describe('quakeStyle — recency emphasis (no movement)', () => {
  it('makes recent quakes thicker and fully opaque', () => {
    const normal = quakeStyle(4, false, false);
    const recent = quakeStyle(4, true, false);
    expect(recent.outlineWidth).toBe(OUTLINE_WIDTH_RECENT);
    expect(recent.outlineWidth).toBeGreaterThan(normal.outlineWidth);
    expect(recent.outline.a).toBe(1);
    expect(recent.outline.a).toBeGreaterThan(normal.outline.a);
  });

  it('preserves hue when emphasizing recency (only saturation/opacity changes)', () => {
    const normal = quakeStyle(4, false, false);
    const recent = quakeStyle(4, true, false);
    expect({ r: recent.outline.r, g: recent.outline.g, b: recent.outline.b }).toEqual({
      r: normal.outline.r,
      g: normal.outline.g,
      b: normal.outline.b,
    });
  });
});

describe('quakeStyle — selection', () => {
  it('selected quake uses amber outline regardless of magnitude or recency', () => {
    expect(quakeStyle(2, false, true).outline).toEqual({ ...SELECTED_OUTLINE });
    expect(quakeStyle(7, true, true).outline).toEqual({ ...SELECTED_OUTLINE });
  });

  it('selected quake outline width', () => {
    expect(quakeStyle(4, false, true).outlineWidth).toBe(SELECTED_OUTLINE_WIDTH);
  });

  it('selection takes priority over recency', () => {
    const s = quakeStyle(4, true, true);
    expect(s.outline).toEqual({ ...SELECTED_OUTLINE });
  });
});

describe('quakeStyle — immutability', () => {
  it('returns fresh objects (no shared mutable state)', () => {
    const a = quakeStyle(4, false, false);
    const b = quakeStyle(4, false, false);
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
    expect(a.outline).not.toBe(b.outline);
  });

  it('does not leak the SELECTED_OUTLINE constant', () => {
    const s = quakeStyle(4, false, true);
    expect(s.outline).not.toBe(SELECTED_OUTLINE);
    expect(s.outline).toEqual({ ...SELECTED_OUTLINE });
  });
});
