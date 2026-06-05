import { describe, it, expect } from 'vitest';
import {
  shouldOverlayInspector,
  SIDE_BY_SIDE_MIN_VIEWPORT_PX,
  INSPECTOR_PANEL_WIDTH,
  INSPECTOR_AREA_SCAN_OFFSET_PX,
} from '../useAreaScanStore';

/**
 * R3: when the Area Scan panel + a side-by-side inspector would exceed ~50% of
 * a narrow viewport, the inspector switches to an overlay instead of being
 * pushed further left off-screen. The decision is a pure function of viewport
 * width, area-scan state, and whether the panel has been user-dragged.
 */

describe('R3 layout constants', () => {
  it('derives the side-by-side breakpoint from the offset + inspector width', () => {
    expect(INSPECTOR_PANEL_WIDTH).toBe(360);
    expect(SIDE_BY_SIDE_MIN_VIEWPORT_PX).toBe(
      (INSPECTOR_AREA_SCAN_OFFSET_PX + INSPECTOR_PANEL_WIDTH) * 2,
    );
    // 372 (offset) + 360 (inspector) = 732 → ×2 = 1464
    expect(SIDE_BY_SIDE_MIN_VIEWPORT_PX).toBe(1464);
  });
});

describe('shouldOverlayInspector', () => {
  it('never overlays when Area Scan is closed (regardless of width)', () => {
    expect(shouldOverlayInspector(320, false, false)).toBe(false);
    expect(shouldOverlayInspector(3000, false, false)).toBe(false);
  });

  it('never overlays a user-dragged panel — the user chose its place', () => {
    expect(shouldOverlayInspector(320, true, true)).toBe(false);
    expect(shouldOverlayInspector(1000, true, true)).toBe(false);
  });

  it('overlays an undragged inspector on a narrow viewport with Area Scan open', () => {
    expect(shouldOverlayInspector(1200, true, false)).toBe(true);
    expect(shouldOverlayInspector(800, true, false)).toBe(true);
  });

  it('sits side-by-side on a wide viewport with Area Scan open', () => {
    expect(shouldOverlayInspector(1920, true, false)).toBe(false);
    expect(shouldOverlayInspector(2560, true, false)).toBe(false);
  });

  it('treats the breakpoint as exclusive (>= width sits side-by-side)', () => {
    expect(shouldOverlayInspector(SIDE_BY_SIDE_MIN_VIEWPORT_PX, true, false)).toBe(false);
    expect(shouldOverlayInspector(SIDE_BY_SIDE_MIN_VIEWPORT_PX - 1, true, false)).toBe(true);
  });
});
