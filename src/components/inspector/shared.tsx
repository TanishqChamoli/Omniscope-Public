/**
 * Shared inspector primitives — Wave 1 foundation.
 *
 * These components are the canonical building blocks for all right-side
 * inspector panels. Wave 3 will migrate each *Inspector.tsx to consume them,
 * eliminating ~600 lines of duplicated boilerplate.
 *
 * Exports:
 *   - DataCard          — label + primary/secondary stat mini-card
 *   - InspectorShell    — draggable, position-persistent `motion.aside` wrapper
 *   - InspectorHeader   — eyebrow + icon + title + close button (the drag handle)
 *   - useInspectorDrag  — context hook exposing repositioned-state + reset
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import type { LucideIcon } from 'lucide-react';
import { RotateCcw, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  useAreaScanStore,
  INSPECTOR_AREA_SCAN_OFFSET_PX,
  PANEL_BASE_RIGHT,
  shouldOverlayInspector,
} from '@/store/useAreaScanStore';
import { usePanelLayoutStore, type PanelPosition } from '@/store/usePanelLayoutStore';
import { useDraggablePanel } from '@/lib/hooks/useDraggablePanel';

// ─── DataCard ─────────────────────────────────────────────────────────────────

export interface DataCardProps {
  /** UPPERCASE label rendered above the primary value */
  label: string;
  /** Primary (prominent) value */
  primary: string;
  /** Optional secondary value shown smaller, below primary */
  secondary?: string;
  /**
   * When set, renders an alert badge below the value and colors the card red.
   * Pass a descriptive string (e.g. "7700 — HIJACKING") or `null`/`undefined`
   * for no alert.
   */
  alert?: string | null;
  /**
   * Optional semantic highlight for the primary value text.
   * Overrides the default `--text-primary` color.
   */
  highlight?: 'amber' | 'cyan' | 'red' | 'green';
  /** Extra className applied to the outer wrapper */
  className?: string;
}

const HIGHLIGHT_CLASS: Record<NonNullable<DataCardProps['highlight']>, string> = {
  amber: 'text-[--accent-amber]',
  cyan:  'text-[--accent-cyan]',
  red:   'text-[--accent-red]',
  green: 'text-[--accent-green]',
};

const ACCENT_LEFT_BORDER: Record<NonNullable<DataCardProps['highlight']>, string> = {
  amber: 'border-l-[--accent-amber]',
  cyan:  'border-l-[--accent-cyan]',
  red:   'border-l-[--accent-red]',
  green: 'border-l-[--accent-green]',
};

/**
 * Compact stat card used in inspector data grids.
 *
 * @example
 * <DataCard label="ALTITUDE" primary="35,000 ft" secondary="10,668 m" />
 * <DataCard label="SQUAWK" primary="7700" alert="HIJACKING" />
 * <DataCard label="SOG" primary="14.2 kts" highlight="cyan" />
 */
export function DataCard({ label, primary, secondary, alert, highlight, className }: DataCardProps) {
  const isAlert = !!alert;
  return (
    <div
      className={cn(
        'rounded-sm border border-[--border-subtle] bg-gradient-to-b from-white/[0.03] to-transparent bg-[--bg-panel]/60 border-l-2 px-3 py-2.5',
        isAlert
          ? 'border-[--accent-red]/60 bg-[--accent-red]/5 border-l-[--accent-red]'
          : highlight
            ? ACCENT_LEFT_BORDER[highlight]
            : 'border-l-transparent',
        className,
      )}
    >
      <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
        {label}
      </span>
      <span
        className={cn(
          'mt-1 block font-mono text-sm font-semibold',
          isAlert ? 'text-[--accent-red]' : (highlight ? HIGHLIGHT_CLASS[highlight] : 'text-[--text-primary]'),
        )}
      >
        {primary}
      </span>
      {secondary && (
        <span className="mt-0.5 block font-mono text-[10px] text-[--text-muted]">
          {secondary}
        </span>
      )}
      {isAlert && (
        <span className="mt-1 inline-block rounded-sm bg-[--accent-red]/20 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-[--accent-red]">
          {alert}
        </span>
      )}
    </div>
  );
}

// ─── Drag context ─────────────────────────────────────────────────────────────

interface InspectorDragContextValue {
  /** True when the panel currently has a custom (dragged) position saved. */
  isRepositioned: boolean;
  /** Clear the saved position, returning the panel to its default slot. */
  resetPosition: () => void;
}

const InspectorDragContext = createContext<InspectorDragContextValue>({
  isRepositioned: false,
  resetPosition: () => {},
});

/**
 * Access the drag state of the enclosing {@link InspectorShell}.
 *
 * Consumed by {@link InspectorHeader} to render the "reset position" affordance
 * only once a panel has been moved. Returns inert defaults when used outside an
 * `InspectorShell`, so headers render safely in isolation (e.g. unit tests).
 */
export function useInspectorDrag(): InspectorDragContextValue {
  return useContext(InspectorDragContext);
}

/** Interactive descendants that must never initiate a drag or reset gesture. */
const NON_DRAG_SELECTOR =
  'button, a, input, select, textarea, [role="button"], [role="slider"], [role="switch"]';

// ─── InspectorShell ───────────────────────────────────────────────────────────

export interface InspectorShellProps {
  /**
   * Unique string key for `AnimatePresence` and `motion.aside` — must be stable
   * per inspector type (e.g. `"flight-inspector"`, `"ship-inspector"`). Also the
   * key under which this panel type's dragged position is persisted.
   */
  panelKey: string;
  /** Controls AnimatePresence visibility. */
  isOpen: boolean;
  /**
   * Optional ref forwarded to the `motion.aside` element.
   * Pass `useRef<HTMLDivElement>(null)` from the parent for click-outside detection.
   * Typed as `HTMLDivElement | null` to match React 19's `useRef` return type.
   */
  panelRef?: RefObject<HTMLDivElement | null>;
  /** Accessible label for the `role="dialog"` element. */
  ariaLabel: string;
  /** Additional className merged onto `motion.aside` (use sparingly). */
  className?: string;
  /** Inspector content — header, body, footer go here. */
  children: ReactNode;
}

/**
 * Draggable, position-persistent right-side inspector shell used by all entity
 * inspectors.
 *
 * **Dragging:** the panel is moved by grabbing its {@link InspectorHeader} (the
 * `[data-inspector-drag-handle]` region) — clicks on buttons, links and form
 * controls are ignored. Dragging uses pointer events with pointer capture and
 * `stopPropagation`, so the gesture never reaches the Cesium canvas underneath
 * (no accidental globe pan/zoom). Double-clicking the header, or the reset icon
 * that appears once moved, returns the panel to its default slot.
 *
 * **Default geometry:** `w-[360px]`, `top-16`, base `right: 16px`. When Area Scan
 * is open an *undragged* panel shifts left to `right: 372px`
 * (`INSPECTOR_AREA_SCAN_OFFSET_PX`). Once dragged, the saved absolute `left`/`top`
 * takes precedence and the panel intentionally ignores the area-scan auto-shift —
 * the user chose its place. Saved positions are clamped to the viewport on drag,
 * on resize, and on open, so a panel can never be lost off-screen.
 *
 * Animation: `x: 40, opacity: 0` → `x: 0, opacity: 1` (spring, 250ms).
 *
 * @example
 * const panelRef = useRef<HTMLDivElement>(null);
 *
 * <InspectorShell
 *   panelKey="my-inspector"
 *   isOpen={!!selectedId}
 *   panelRef={panelRef}
 *   ariaLabel="My entity inspector"
 * >
 *   <InspectorHeader title="Entity Name" onClose={close} />
 *   <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">…</div>
 * </InspectorShell>
 */
export function InspectorShell({
  panelKey,
  isOpen,
  panelRef,
  ariaLabel,
  className,
  children,
}: InspectorShellProps) {
  const prefersReduced = useReducedMotion();
  // Read area-scan state from the store so every undragged inspector offsets automatically.
  const areaScanOpen = useAreaScanStore((s) => s.areaScanEnabled);

  // Per-panel-type persisted position (null = never dragged → default slot).
  const savedPosition = usePanelLayoutStore((s) => s.positions[panelKey] ?? null);
  const setPanelPosition = usePanelLayoutStore((s) => s.setPanelPosition);
  const resetPanelPosition = usePanelLayoutStore((s) => s.resetPanelPosition);

  // Merge the parent's click-outside ref with our own drag-target ref.
  const innerRef = useRef<HTMLDivElement | null>(null);
  const setRefs = useCallback(
    (node: HTMLDivElement | null) => {
      innerRef.current = node;
      if (panelRef) (panelRef as { current: HTMLDivElement | null }).current = node;
    },
    [panelRef],
  );

  const onCommit = useCallback(
    (pos: PanelPosition) => setPanelPosition(panelKey, pos),
    [setPanelPosition, panelKey],
  );

  const { position, isDragging, startDrag } = useDraggablePanel({
    elementRef: innerRef,
    savedPosition,
    onCommit,
  });

  const isRepositioned = position !== null;

  const resetPosition = useCallback(
    () => resetPanelPosition(panelKey),
    [resetPanelPosition, panelKey],
  );

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return; // primary button only
      const target = e.target as HTMLElement;
      if (!target.closest('[data-inspector-drag-handle="true"]')) return;
      if (target.closest(NON_DRAG_SELECTOR)) return;
      startDrag(e.nativeEvent);
    },
    [startDrag],
  );

  const onDoubleClick = useCallback(
    (e: ReactMouseEvent<HTMLElement>) => {
      const target = e.target as HTMLElement;
      if (!target.closest('[data-inspector-drag-handle="true"]')) return;
      if (target.closest(NON_DRAG_SELECTOR)) return;
      resetPosition();
    },
    [resetPosition],
  );

  const dragCtx = useMemo<InspectorDragContextValue>(
    () => ({ isRepositioned, resetPosition }),
    [isRepositioned, resetPosition],
  );

  // A6: move keyboard focus into the panel when it opens, so keyboard users land
  // inside the dialog (WCAG 4.1.2 / ARIA APG) instead of remaining on the globe
  // canvas. Targets the header close button; falls back to the panel element.
  useEffect(() => {
    if (!isOpen) return;
    const raf = requestAnimationFrame(() => {
      const node = innerRef.current;
      if (!node) return;
      const closeBtn = node.querySelector<HTMLElement>('[aria-label="Close inspector"]');
      (closeBtn ?? node).focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [isOpen]);

  // R3: track viewport width so a narrow screen can fall back to overlay mode
  // instead of pushing the inspector off-screen beside the Area Scan panel.
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window === 'undefined' ? Number.POSITIVE_INFINITY : window.innerWidth,
  );
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // When Area Scan is open but the viewport is too narrow to fit both panels
  // side-by-side, overlay the inspector at its base-right slot (layered above the
  // Area Scan panel via a raised z-index) rather than offsetting it further left.
  const overlayMode = shouldOverlayInspector(viewportWidth, areaScanOpen, position !== null);

  // Dragged panels are absolutely positioned (left/top) and ignore the
  // area-scan auto-shift; undragged panels keep the right-anchored default —
  // unless overlay mode forces them back to the base-right slot.
  const positionStyle: CSSProperties =
    position !== null
      ? { left: `${position.x}px`, top: `${position.y}px`, right: 'auto' }
      : {
          right: areaScanOpen && !overlayMode
            ? `${INSPECTOR_AREA_SCAN_OFFSET_PX}px`
            : `${PANEL_BASE_RIGHT}px`,
        };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.aside
          ref={setRefs}
          key={panelKey}
          initial={{ x: 40, opacity: 0 }}
          animate={{ x: 0, opacity: 1 }}
          exit={{ x: 40, opacity: 0 }}
          transition={
            prefersReduced
              ? { duration: 0.01 }
              : { type: 'spring', damping: 22, stiffness: 280, mass: 0.9 }
          }
          role="dialog"
          aria-label={ariaLabel}
          aria-modal="false"
          onPointerDown={onPointerDown}
          onDoubleClick={onDoubleClick}
          style={positionStyle}
          className={cn(
            'pointer-events-auto fixed top-16 flex w-[360px] max-h-[calc(100vh-180px)] flex-col',
            overlayMode ? 'z-[60]' : 'z-50',
            'rounded-lg hud-bracket panel-glass',
            isDragging && 'cursor-grabbing select-none',
            className,
          )}
        >
          {/* Palantir scanline atmosphere */}
          <div className="scanline-overlay absolute inset-0 rounded-lg" />
          <InspectorDragContext.Provider value={dragCtx}>
            {children}
          </InspectorDragContext.Provider>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

// ─── InspectorHeader ─────────────────────────────────────────────────────────

export interface InspectorHeaderProps {
  /**
   * LucideIcon component rendered in the eyebrow row alongside the eyebrow text.
   * @example icon={Ship}
   */
  icon?: LucideIcon;
  /**
   * Short uppercase descriptor shown above the title in the accent color
   * (e.g. `"AIRCRAFT"`, `"VESSEL"`, `"EARTHQUAKE"`).
   */
  eyebrow?: string;
  /**
   * Accent color for the eyebrow row and icon.
   * Accepts any CSS color value or `var(...)` reference.
   * Defaults to `var(--accent-amber)`.
   */
  accentColor?: string;
  /**
   * Optional override for the title text color only (the eyebrow/icon keep
   * `accentColor`). Useful when the title encodes a separate scale — e.g. an
   * earthquake magnitude color. Defaults to `accentColor`.
   */
  titleColor?: string;
  /** Primary title — entity name, callsign, magnitude, etc. */
  title: string;
  /**
   * Optional element rendered inline immediately after the title, on the same
   * line — e.g. a {@link CopyButton} for the entity's identifier. It is held at
   * its natural size (never shrinks), so the title text truncates first.
   * Interactive elements placed here are automatically excluded from the header
   * drag gesture (see `InspectorShell`'s drag handling).
   */
  titleAdornment?: ReactNode;
  /** Optional single-line subtitle below the title. */
  subtitle?: string;
  /** Called when the close (×) button is pressed. */
  onClose: () => void;
  /**
   * Additional content rendered below the title block (badges, sub-rows, photos).
   * Wrapped in a `mt-2 flex flex-wrap gap-1.5` container.
   */
  children?: ReactNode;
}

/**
 * Standardised inspector panel header with eyebrow, icon, title, optional
 * subtitle, close button, and a children slot for badges/extras.
 *
 * Doubles as the **drag handle** for {@link InspectorShell}: the whole header is
 * marked `data-inspector-drag-handle` and shows a `move` cursor. Pressing it and
 * dragging repositions the panel; interactive children (buttons, links, inputs)
 * are excluded so they keep working. Once the panel has been moved, a subtle
 * "reset position" icon appears beside the close button (double-clicking the
 * header does the same).
 *
 * @example
 * <InspectorHeader
 *   icon={Ship}
 *   eyebrow="VESSEL"
 *   accentColor="var(--accent-cyan)"
 *   title={ship.name}
 *   subtitle={`MMSI ${ship.mmsi}`}
 *   onClose={close}
 * >
 *   <span className="badge">AIS CLASS B</span>
 * </InspectorHeader>
 */
export function InspectorHeader({
  icon: Icon,
  eyebrow,
  accentColor = 'var(--accent-amber)',
  titleColor,
  title,
  titleAdornment,
  subtitle,
  onClose,
  children,
}: InspectorHeaderProps) {
  const { isRepositioned, resetPosition } = useInspectorDrag();
  return (
    <header
      data-inspector-drag-handle="true"
      title="Drag to reposition"
      className="relative z-10 flex cursor-move touch-none select-none items-start justify-between border-b border-[--border-subtle] border-l-[3px] pr-4 pl-3 py-3 shrink-0 [&_button]:cursor-pointer"
      style={{ borderLeftColor: accentColor }}
    >
      <div className="min-w-0 flex-1">
        {(Icon || eyebrow) && (
          <div
            className="flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-widest"
            style={{ color: accentColor }}
          >
            {Icon && <Icon size={12} aria-hidden="true" />}
            {eyebrow && <span>{eyebrow}</span>}
          </div>
        )}
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
          <h2
            className="min-w-0 truncate font-mono text-lg font-bold tracking-wide"
            style={{ color: titleColor ?? accentColor }}
          >
            {title}
          </h2>
          {titleAdornment}
        </div>
        {subtitle && (
          <p className="mt-0.5 font-mono text-xs text-[--text-muted]">{subtitle}</p>
        )}
        {children && (
          <div className="mt-2 flex flex-wrap gap-1.5">{children}</div>
        )}
      </div>
      <div className="ml-2 flex shrink-0 items-center gap-0.5">
        {isRepositioned && (
          <Button
            variant="ghost"
            size="icon"
            onClick={resetPosition}
            aria-label="Reset panel position"
            title="Reset panel position"
          >
            <RotateCcw size={13} aria-hidden="true" />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          onClick={onClose}
          aria-label="Close inspector"
        >
          <X size={14} />
        </Button>
      </div>
    </header>
  );
}
