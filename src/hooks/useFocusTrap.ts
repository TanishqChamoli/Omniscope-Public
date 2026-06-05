import { useEffect, useRef, type RefObject } from 'react';

/**
 * CSS selector matching elements that are normally keyboard-focusable.
 * Disabled / hidden / `tabindex="-1"` cases are filtered out separately in
 * {@link getFocusableElements} because a selector alone can't express them all.
 */
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'audio[controls]',
  'video[controls]',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * Collect every keyboard-focusable descendant of `container`, in DOM order.
 *
 * Excludes elements that are disabled, `aria-hidden`, have a negative tabindex,
 * or are not currently rendered (no client rects — e.g. `display: none`).
 *
 * @param container Root element whose focusable descendants are returned.
 * @returns Focusable elements in tab order (may be empty).
 */
export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const nodes = Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  );
  return nodes.filter((el) => {
    if (el.hasAttribute('disabled')) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    if (el.tabIndex < 0) return false;
    // Skip elements that aren't laid out (display:none, detached subtree, …).
    if (el.getClientRects().length === 0) return false;
    return true;
  });
}

/**
 * Pure focus-wrap decision used by {@link useFocusTrap}.
 *
 * Given the number of focusable elements in a dialog, the index of the element
 * that currently holds focus (or `-1` when focus has escaped the trap), and
 * whether Shift was held during the Tab press, returns the index that focus
 * should move to in order to keep it cycling **within** the dialog — or `null`
 * when the browser's native Tab order already keeps focus inside (so no manual
 * intervention is required).
 *
 * Cases:
 * - Forward (Tab) on the last element → wrap to first (`0`).
 * - Backward (Shift+Tab) on the first element → wrap to last (`count - 1`).
 * - Focus escaped (`activeIndex === -1`) → pull it back to the boundary.
 * - Anywhere in the middle → `null` (let the browser advance normally).
 *
 * @param count       Number of focusable elements in the dialog.
 * @param activeIndex Index of the currently focused element, or `-1` if none.
 * @param shiftKey    Whether Shift was held (i.e. backward navigation).
 * @returns Target index to focus, or `null` to defer to native behavior.
 */
export function nextTrapIndex(
  count: number,
  activeIndex: number,
  shiftKey: boolean,
): number | null {
  if (count <= 0) return null;
  if (shiftKey) {
    // Backward: wrap to the last element when at/before the first, or when
    // focus has escaped the trap entirely.
    return activeIndex <= 0 ? count - 1 : null;
  }
  // Forward: wrap to the first element when at/past the last, or when focus
  // has escaped the trap entirely.
  return activeIndex === -1 || activeIndex >= count - 1 ? 0 : null;
}

export interface UseFocusTrapOptions {
  /** Whether the trap is currently active (modal open). */
  active: boolean;
  /** Ref to the dialog container whose focus should be trapped. */
  containerRef: RefObject<HTMLElement | null>;
  /**
   * Optional ref to the element that should receive focus when the trap
   * activates. Defaults to the first focusable element in the container.
   */
  initialFocusRef?: RefObject<HTMLElement | null>;
}

/**
 * Trap keyboard focus within a modal dialog while it is open (WCAG 2.1.2).
 *
 * When `active` becomes true the hook:
 * 1. Records the element that currently holds focus (the trigger).
 * 2. Moves focus into the dialog (to `initialFocusRef`, else the first
 *    focusable element).
 * 3. Intercepts Tab / Shift+Tab so focus cycles within the dialog instead of
 *    escaping to the page behind the backdrop.
 *
 * When `active` becomes false (or the component unmounts) it restores focus to
 * the trigger element recorded in step 1, if it is still in the document.
 *
 * DOM access is confined to effects, so the hook is safe to call during
 * server-side rendering (effects simply don't run).
 */
export function useFocusTrap({
  active,
  containerRef,
  initialFocusRef,
}: UseFocusTrapOptions): void {
  const restoreRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;

    restoreRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    // Move focus into the dialog after the enter animation has mounted it.
    const raf = requestAnimationFrame(() => {
      const target =
        initialFocusRef?.current ?? getFocusableElements(container)[0] ?? container;
      target.focus();
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        // Nothing to focus inside — keep focus pinned to the dialog itself.
        e.preventDefault();
        return;
      }
      const activeEl =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const activeIndex = activeEl ? focusables.indexOf(activeEl) : -1;
      const targetIndex = nextTrapIndex(focusables.length, activeIndex, e.shiftKey);
      if (targetIndex !== null) {
        e.preventDefault();
        focusables[targetIndex]?.focus();
      }
    };

    container.addEventListener('keydown', onKeyDown);

    return () => {
      cancelAnimationFrame(raf);
      container.removeEventListener('keydown', onKeyDown);
      const toRestore = restoreRef.current;
      restoreRef.current = null;
      if (toRestore && toRestore.isConnected) {
        toRestore.focus();
      }
    };
  }, [active, containerRef, initialFocusRef]);
}
