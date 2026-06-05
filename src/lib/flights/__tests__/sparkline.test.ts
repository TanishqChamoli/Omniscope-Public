// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  buildSparklineAreaPath,
  buildSparklinePath,
  scaleSparkline,
  type SparklinePoint,
} from '@/components/inspector/Sparkline';

describe('scaleSparkline — series → SVG coordinates', () => {
  it('returns an empty array for no data', () => {
    expect(scaleSparkline([], { width: 100, height: 40 })).toEqual([]);
  });

  it('centres a single sample', () => {
    expect(scaleSparkline([42], { width: 100, height: 40 })).toEqual([{ x: 50, y: 20 }]);
  });

  it('maps min→bottom and max→top with the y-axis inverted (no padding)', () => {
    const pts = scaleSparkline([0, 100], { width: 100, height: 40, padding: 0 });
    expect(pts).toEqual([
      { x: 0, y: 40 }, // min value sits at the bottom (y = height)
      { x: 100, y: 0 }, // max value sits at the top (y = 0)
    ]);
  });

  it('distributes x evenly across the full width', () => {
    const pts = scaleSparkline([1, 2, 3, 4, 5], { width: 100, height: 40, padding: 0 });
    expect(pts.map((p) => p.x)).toEqual([0, 25, 50, 75, 100]);
  });

  it('insets vertically by padding so strokes are not clipped', () => {
    // height 40, padding 3 → usable 34; min→3+34=37, max→3
    const pts = scaleSparkline([10, 20], { width: 10, height: 40, padding: 3 });
    expect(pts[0]).toEqual({ x: 0, y: 37 });
    expect(pts[1]).toEqual({ x: 10, y: 3 });
  });

  it('renders a flat series as a centred horizontal line', () => {
    const pts = scaleSparkline([50, 50, 50], { width: 100, height: 40, padding: 0 });
    expect(pts).toEqual([
      { x: 0, y: 20 },
      { x: 50, y: 20 },
      { x: 100, y: 20 },
    ]);
  });

  it('handles a descending series (first highest → top-left)', () => {
    const pts = scaleSparkline([100, 0], { width: 100, height: 40, padding: 0 });
    expect(pts).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 40 },
    ]);
  });
});

describe('buildSparklinePath — line "d" attribute', () => {
  it('returns empty string for 0 or 1 points', () => {
    expect(buildSparklinePath([])).toBe('');
    expect(buildSparklinePath([{ x: 5, y: 5 }])).toBe('');
  });

  it('builds an M…L polyline', () => {
    const pts: SparklinePoint[] = [
      { x: 0, y: 40 },
      { x: 50, y: 20 },
      { x: 100, y: 0 },
    ];
    expect(buildSparklinePath(pts)).toBe('M 0 40 L 50 20 L 100 0');
  });

  it('rounds coordinates to 2 decimals', () => {
    const pts: SparklinePoint[] = [
      { x: 0.123456, y: 1.987654 },
      { x: 10.005, y: 2 },
    ];
    expect(buildSparklinePath(pts)).toBe('M 0.12 1.99 L 10.01 2');
  });
});

describe('buildSparklineAreaPath — closed gradient area', () => {
  it('returns empty string for fewer than two points', () => {
    expect(buildSparklineAreaPath([], 40)).toBe('');
    expect(buildSparklineAreaPath([{ x: 0, y: 0 }], 40)).toBe('');
  });

  it('closes the line down to the baseline and back', () => {
    const pts: SparklinePoint[] = [
      { x: 0, y: 40 },
      { x: 100, y: 0 },
    ];
    expect(buildSparklineAreaPath(pts, 40)).toBe('M 0 40 L 100 0 L 100 40 L 0 40 Z');
  });
});
