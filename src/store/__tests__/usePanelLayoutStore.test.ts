import { describe, it, expect, beforeEach } from 'vitest';
import {
  usePanelLayoutStore,
  partializePanelLayout,
  clampPanelPosition,
  PANEL_VIEWPORT_MARGIN,
  type PanelPosition,
  type Size,
  type Viewport,
} from '../usePanelLayoutStore';

// A roomy desktop viewport and a typical inspector size used across cases.
const VIEWPORT: Viewport = { width: 1920, height: 1080 };
const PANEL: Size = { width: 380, height: 520 };

// Reset persisted state between tests so localStorage / in-memory state never
// leaks across runs.
beforeEach(() => {
  usePanelLayoutStore.setState({ positions: {} });
});

describe('clampPanelPosition', () => {
  it('leaves an in-bounds position unchanged', () => {
    const pos: PanelPosition = { x: 400, y: 300 };
    expect(clampPanelPosition(pos, PANEL, VIEWPORT)).toEqual({ x: 400, y: 300 });
  });

  it('clamps the left edge to the margin', () => {
    const clamped = clampPanelPosition({ x: -200, y: 300 }, PANEL, VIEWPORT);
    expect(clamped.x).toBe(PANEL_VIEWPORT_MARGIN);
    expect(clamped.y).toBe(300);
  });

  it('clamps the top edge to the margin', () => {
    const clamped = clampPanelPosition({ x: 400, y: -50 }, PANEL, VIEWPORT);
    expect(clamped.x).toBe(400);
    expect(clamped.y).toBe(PANEL_VIEWPORT_MARGIN);
  });

  it('clamps the right edge so the panel stays fully visible', () => {
    const clamped = clampPanelPosition({ x: 5000, y: 300 }, PANEL, VIEWPORT);
    // maxX = viewport.width - panel.width - margin
    expect(clamped.x).toBe(VIEWPORT.width - PANEL.width - PANEL_VIEWPORT_MARGIN);
    expect(clamped.y).toBe(300);
  });

  it('clamps the bottom edge so the panel stays fully visible', () => {
    const clamped = clampPanelPosition({ x: 400, y: 5000 }, PANEL, VIEWPORT);
    expect(clamped.y).toBe(VIEWPORT.height - PANEL.height - PANEL_VIEWPORT_MARGIN);
    expect(clamped.x).toBe(400);
  });

  it('keeps a position exactly on the far edge', () => {
    const maxX = VIEWPORT.width - PANEL.width - PANEL_VIEWPORT_MARGIN;
    const maxY = VIEWPORT.height - PANEL.height - PANEL_VIEWPORT_MARGIN;
    expect(clampPanelPosition({ x: maxX, y: maxY }, PANEL, VIEWPORT)).toEqual({
      x: maxX,
      y: maxY,
    });
  });

  it('uses PANEL_VIEWPORT_MARGIN (8) as the default margin', () => {
    expect(PANEL_VIEWPORT_MARGIN).toBe(8);
    const clamped = clampPanelPosition({ x: 0, y: 0 }, PANEL, VIEWPORT);
    expect(clamped).toEqual({ x: 8, y: 8 });
  });

  it('respects a custom margin', () => {
    const clamped = clampPanelPosition({ x: 0, y: 0 }, PANEL, VIEWPORT, 24);
    expect(clamped).toEqual({ x: 24, y: 24 });

    const right = clampPanelPosition({ x: 9999, y: 9999 }, PANEL, VIEWPORT, 24);
    expect(right.x).toBe(VIEWPORT.width - PANEL.width - 24);
    expect(right.y).toBe(VIEWPORT.height - PANEL.height - 24);
  });

  it('pins an oversized panel to the top-left margin (header stays reachable)', () => {
    const tiny: Viewport = { width: 320, height: 400 };
    const clamped = clampPanelPosition({ x: 9999, y: 9999 }, PANEL, tiny);
    // Panel is wider/taller than the viewport → upper bound collapses to margin.
    expect(clamped).toEqual({ x: PANEL_VIEWPORT_MARGIN, y: PANEL_VIEWPORT_MARGIN });
  });

  it('falls back to the margin for non-finite coordinates', () => {
    const clamped = clampPanelPosition({ x: NaN, y: Infinity }, PANEL, VIEWPORT);
    expect(clamped.x).toBe(PANEL_VIEWPORT_MARGIN);
    expect(clamped.y).toBe(PANEL_VIEWPORT_MARGIN);
  });

  it('does not mutate the input position', () => {
    const pos: PanelPosition = { x: -100, y: -100 };
    const clamped = clampPanelPosition(pos, PANEL, VIEWPORT);
    expect(pos).toEqual({ x: -100, y: -100 });
    expect(clamped).not.toBe(pos);
  });
});

describe('usePanelLayoutStore — defaults', () => {
  it('starts with no saved positions', () => {
    expect(usePanelLayoutStore.getState().positions).toEqual({});
  });

  it('getPanelPosition returns null for a panel that was never dragged', () => {
    expect(usePanelLayoutStore.getState().getPanelPosition('inspector-panel')).toBeNull();
  });
});

describe('usePanelLayoutStore — set / get', () => {
  it('setPanelPosition stores and getPanelPosition retrieves it', () => {
    usePanelLayoutStore.getState().setPanelPosition('inspector-panel', { x: 120, y: 64 });
    expect(usePanelLayoutStore.getState().getPanelPosition('inspector-panel')).toEqual({
      x: 120,
      y: 64,
    });
  });

  it('setPanelPosition overwrites an existing position for the same key', () => {
    const { setPanelPosition } = usePanelLayoutStore.getState();
    setPanelPosition('ship-inspector-panel', { x: 10, y: 10 });
    setPanelPosition('ship-inspector-panel', { x: 900, y: 200 });
    expect(usePanelLayoutStore.getState().getPanelPosition('ship-inspector-panel')).toEqual({
      x: 900,
      y: 200,
    });
  });

  it('stores a copy of the coordinates (later mutation of the input is ignored)', () => {
    const input: PanelPosition = { x: 50, y: 60 };
    usePanelLayoutStore.getState().setPanelPosition('quake-inspector-panel', input);
    input.x = 9999;
    expect(usePanelLayoutStore.getState().getPanelPosition('quake-inspector-panel')).toEqual({
      x: 50,
      y: 60,
    });
  });

  it('keeps each panel type independent', () => {
    const { setPanelPosition } = usePanelLayoutStore.getState();
    setPanelPosition('inspector-panel', { x: 1, y: 1 });
    setPanelPosition('ship-inspector-panel', { x: 2, y: 2 });
    setPanelPosition('satellite-inspector-panel', { x: 3, y: 3 });

    const { getPanelPosition } = usePanelLayoutStore.getState();
    expect(getPanelPosition('inspector-panel')).toEqual({ x: 1, y: 1 });
    expect(getPanelPosition('ship-inspector-panel')).toEqual({ x: 2, y: 2 });
    expect(getPanelPosition('satellite-inspector-panel')).toEqual({ x: 3, y: 3 });
  });
});

describe('usePanelLayoutStore — reset', () => {
  it('resetPanelPosition removes only the targeted key', () => {
    const { setPanelPosition, resetPanelPosition } = usePanelLayoutStore.getState();
    setPanelPosition('inspector-panel', { x: 1, y: 1 });
    setPanelPosition('ship-inspector-panel', { x: 2, y: 2 });

    resetPanelPosition('inspector-panel');

    const { getPanelPosition } = usePanelLayoutStore.getState();
    expect(getPanelPosition('inspector-panel')).toBeNull();
    expect(getPanelPosition('ship-inspector-panel')).toEqual({ x: 2, y: 2 });
  });

  it('resetPanelPosition on an unknown key is a no-op (does not throw)', () => {
    usePanelLayoutStore.getState().setPanelPosition('inspector-panel', { x: 5, y: 5 });
    expect(() =>
      usePanelLayoutStore.getState().resetPanelPosition('never-dragged-panel'),
    ).not.toThrow();
    expect(usePanelLayoutStore.getState().getPanelPosition('inspector-panel')).toEqual({
      x: 5,
      y: 5,
    });
  });

  it('resetAllPanelPositions clears every saved position', () => {
    const { setPanelPosition, resetAllPanelPositions } = usePanelLayoutStore.getState();
    setPanelPosition('inspector-panel', { x: 1, y: 1 });
    setPanelPosition('ship-inspector-panel', { x: 2, y: 2 });

    resetAllPanelPositions();

    expect(usePanelLayoutStore.getState().positions).toEqual({});
  });
});

describe('usePanelLayoutStore — clampPositionsToViewport', () => {
  it('re-clamps every saved position into the (shrunken) viewport', () => {
    const { setPanelPosition, clampPositionsToViewport } = usePanelLayoutStore.getState();
    setPanelPosition('inspector-panel', { x: 1800, y: 980 });
    setPanelPosition('ship-inspector-panel', { x: 50, y: 50 });

    const small: Viewport = { width: 800, height: 600 };
    clampPositionsToViewport(small, PANEL);

    const { getPanelPosition } = usePanelLayoutStore.getState();
    expect(getPanelPosition('inspector-panel')).toEqual({
      x: small.width - PANEL.width - PANEL_VIEWPORT_MARGIN,
      y: small.height - PANEL.height - PANEL_VIEWPORT_MARGIN,
    });
    // Already in-bounds → untouched.
    expect(getPanelPosition('ship-inspector-panel')).toEqual({ x: 50, y: 50 });
  });

  it('leaves positions unchanged when all are already in bounds', () => {
    usePanelLayoutStore.getState().setPanelPosition('inspector-panel', { x: 100, y: 100 });
    usePanelLayoutStore.getState().clampPositionsToViewport(VIEWPORT, PANEL);
    expect(usePanelLayoutStore.getState().getPanelPosition('inspector-panel')).toEqual({
      x: 100,
      y: 100,
    });
  });
});

describe('partializePanelLayout — persisted partition (survives reload)', () => {
  it('persists exactly the positions map', () => {
    usePanelLayoutStore.getState().setPanelPosition('inspector-panel', { x: 42, y: 24 });

    const persisted = partializePanelLayout(usePanelLayoutStore.getState());

    expect(persisted).toEqual({ positions: { 'inspector-panel': { x: 42, y: 24 } } });
    // No action functions leak into the persisted slice.
    expect(Object.keys(persisted)).toEqual(['positions']);
  });
});
