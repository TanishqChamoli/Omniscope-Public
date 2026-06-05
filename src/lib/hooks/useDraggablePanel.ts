import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import {
  clampPanelPosition,
  PANEL_VIEWPORT_MARGIN,
  type PanelPosition,
} from '@/store/usePanelLayoutStore';

export type { PanelPosition };

export interface UseDraggablePanelParams {
  /** Ref to the panel element that should be moved (a `position: fixed` element). */
  elementRef: RefObject<HTMLElement | null>;
  /**
   * The panel's persisted absolute position, or `null` when it has never been
   * dragged (and should render in its default right-anchored slot).
   */
  savedPosition: PanelPosition | null;
  /** Called with the final clamped position whenever a drag finishes or a resize re-clamps. */
  onCommit: (pos: PanelPosition) => void;
  /** Disable dragging entirely (e.g. reduced-motion or a non-interactive state). */
  enabled?: boolean;
  /** Minimum gap from each viewport edge in px (defaults to {@link PANEL_VIEWPORT_MARGIN}). */
  margin?: number;
}

export interface UseDraggablePanelResult {
  /**
   * The position to render: the live drag position while dragging, the saved
   * position when one exists, otherwise `null` (use the default slot).
   */
  position: PanelPosition | null;
  /** True while a drag gesture is in progress. */
  isDragging: boolean;
  /**
   * Begin a drag from a `pointerdown`. Callers should invoke this only when the
   * gesture started on a designated drag handle (and not on an interactive
   * control). Safe to pass the native `PointerEvent`.
   */
  startDrag: (e: PointerEvent) => void;
}

/**
 * Headless, pointer-event-based panel dragging.
 *
 * Behaviour:
 * - Drag is driven by `pointerdown` → `pointermove` → `pointerup` with pointer
 *   capture, so the gesture keeps tracking even if the pointer leaves the panel
 *   and never reaches the Cesium canvas underneath (no accidental globe pan/zoom).
 * - Moves are throttled to one `requestAnimationFrame` per frame for smoothness.
 * - The position is clamped to the viewport on every move, on window resize, and
 *   when the panel opens, so it can never be dragged (or left) fully off-screen.
 * - On `pointerup` (and on a resize re-clamp) the committed position is reported
 *   via `onCommit` so the caller can persist it.
 *
 * Coordinates are absolute viewport pixels (`left` / `top` of a fixed element).
 *
 * @example
 * const ref = useRef<HTMLDivElement>(null);
 * const { position, isDragging, startDrag } = useDraggablePanel({
 *   elementRef: ref,
 *   savedPosition,
 *   onCommit: (p) => setPanelPosition(key, p),
 * });
 */
export function useDraggablePanel({
  elementRef,
  savedPosition,
  onCommit,
  enabled = true,
  margin = PANEL_VIEWPORT_MARGIN,
}: UseDraggablePanelParams): UseDraggablePanelResult {
  const [position, setPosition] = useState<PanelPosition | null>(savedPosition);
  const [isDragging, setIsDragging] = useState(false);

  // Refs mirror the latest values so the resize / clamp effects can read them
  // without re-subscribing on every render.
  const positionRef = useRef<PanelPosition | null>(savedPosition);
  const draggingRef = useRef(false);
  const onCommitRef = useRef(onCommit);

  useEffect(() => {
    onCommitRef.current = onCommit;
  }, [onCommit]);

  const applyPosition = useCallback((pos: PanelPosition | null) => {
    positionRef.current = pos;
    setPosition(pos);
  }, []);

  // Adopt external position changes (a fresh open, another drag, or a reset)
  // while we are not actively dragging.
  useEffect(() => {
    if (draggingRef.current) return;
    const prev = positionRef.current;
    const samePos =
      (prev === null && savedPosition === null) ||
      (prev !== null &&
        savedPosition !== null &&
        prev.x === savedPosition.x &&
        prev.y === savedPosition.y);
    if (!samePos) applyPosition(savedPosition);
  }, [savedPosition, applyPosition]);

  const startDrag = useCallback(
    (e: PointerEvent) => {
      const el = elementRef.current;
      if (!el || !enabled) return;

      // Keep the gesture on this element and off the globe canvas.
      e.preventDefault();
      e.stopPropagation();

      const rect = el.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const originX = rect.left;
      const originY = rect.top;
      const { pointerId } = e;

      try {
        el.setPointerCapture(pointerId);
      } catch {
        // setPointerCapture can throw if the pointer is already released — ignore.
      }

      draggingRef.current = true;
      setIsDragging(true);
      // Convert a right-anchored panel to an absolute one at its current spot
      // with no visual jump.
      applyPosition({ x: originX, y: originY });

      let rafId = 0;
      let latest: PanelPosition = { x: originX, y: originY };

      const commitFrame = () => {
        rafId = 0;
        applyPosition(latest);
      };

      const onMove = (ev: PointerEvent) => {
        ev.preventDefault();
        const node = elementRef.current;
        if (!node) return;
        const size = { width: node.offsetWidth, height: node.offsetHeight };
        const viewport = { width: window.innerWidth, height: window.innerHeight };
        latest = clampPanelPosition(
          { x: originX + (ev.clientX - startX), y: originY + (ev.clientY - startY) },
          size,
          viewport,
          margin,
        );
        if (!rafId) rafId = window.requestAnimationFrame(commitFrame);
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        if (rafId) window.cancelAnimationFrame(rafId);
        try {
          el.releasePointerCapture(pointerId);
        } catch {
          // ignore — pointer may already be released
        }
      };

      const onUp = () => {
        cleanup();
        draggingRef.current = false;
        setIsDragging(false);
        applyPosition(latest);
        onCommitRef.current(latest);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [elementRef, enabled, margin, applyPosition],
  );

  // Re-clamp the open panel against the viewport on resize and right after it
  // mounts/opens, so a saved spot from a larger window stays fully visible.
  const reclamp = useCallback(() => {
    if (draggingRef.current) return;
    const el = elementRef.current;
    const prev = positionRef.current;
    if (!el || !prev || el.offsetWidth === 0) return;
    const clamped = clampPanelPosition(
      prev,
      { width: el.offsetWidth, height: el.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
      margin,
    );
    if (clamped.x !== prev.x || clamped.y !== prev.y) {
      applyPosition(clamped);
      onCommitRef.current(clamped);
    }
  }, [elementRef, margin, applyPosition]);

  useLayoutEffect(() => {
    reclamp();
  }, [reclamp, position?.x, position?.y]);

  useEffect(() => {
    if (!enabled) return;
    window.addEventListener('resize', reclamp);
    return () => window.removeEventListener('resize', reclamp);
  }, [enabled, reclamp]);

  return { position, isDragging, startDrag };
}
