// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { nextTrapIndex } from '../useFocusTrap';

/**
 * Unit tests for the pure focus-wrap decision that powers the modal focus trap
 * (A1 / I3). Runs in the Node environment — no jsdom — because the function is
 * intentionally DOM-free: the hook supplies the element count + active index,
 * and this logic decides where focus should wrap. Exercising it directly proves
 * the trap can never let Tab / Shift+Tab escape the dialog.
 */

describe('nextTrapIndex — forward navigation (Tab)', () => {
  it('wraps from the last element back to the first', () => {
    expect(nextTrapIndex(3, 2, false)).toBe(0);
  });

  it('defers to native order in the middle of the list', () => {
    expect(nextTrapIndex(3, 0, false)).toBeNull();
    expect(nextTrapIndex(3, 1, false)).toBeNull();
  });

  it('pulls focus to the first element when it has escaped the trap', () => {
    expect(nextTrapIndex(3, -1, false)).toBe(0);
  });
});

describe('nextTrapIndex — backward navigation (Shift+Tab)', () => {
  it('wraps from the first element back to the last', () => {
    expect(nextTrapIndex(3, 0, true)).toBe(2);
  });

  it('defers to native order in the middle of the list', () => {
    expect(nextTrapIndex(3, 1, true)).toBeNull();
    expect(nextTrapIndex(3, 2, true)).toBeNull();
  });

  it('pulls focus to the last element when it has escaped the trap', () => {
    expect(nextTrapIndex(3, -1, true)).toBe(2);
  });
});

describe('nextTrapIndex — degenerate cases', () => {
  it('returns null when the dialog has no focusable elements', () => {
    expect(nextTrapIndex(0, -1, false)).toBeNull();
    expect(nextTrapIndex(0, -1, true)).toBeNull();
  });

  it('keeps a single focusable element focused in both directions', () => {
    expect(nextTrapIndex(1, 0, false)).toBe(0);
    expect(nextTrapIndex(1, 0, true)).toBe(0);
  });

  it('never returns an out-of-range index', () => {
    for (let count = 1; count <= 6; count++) {
      for (let active = -1; active < count; active++) {
        for (const shift of [false, true]) {
          const target = nextTrapIndex(count, active, shift);
          if (target !== null) {
            expect(target).toBeGreaterThanOrEqual(0);
            expect(target).toBeLessThan(count);
          }
        }
      }
    }
  });
});
