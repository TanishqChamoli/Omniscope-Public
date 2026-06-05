/**
 * GlobeContextMenu — small Palantir-styled overlay shown when the user
 * right-clicks the globe. Mounted in {@link HudShell}; subscribes to
 * {@link useContextMenuStore} for its open/closed state and the geographic
 * point that was picked.
 *
 * Actions:
 *   • Copy coordinates       → "lat, lon" decimal pair → clipboard
 *   • Copy DMS               → DMS form → clipboard
 *   • Fly to here            → camera fly via the existing useFlyTo bridge
 *   • Drop tripwire here     → seed the TRIPWIRE draw mode at this point
 *   • Start geofence here    → seed the GEOFENCE draw mode at this point
 *   • What's here?           → enable Area Scan centred on this point
 *
 * Dismissal: outside-click, Escape, or after any action selection. The menu
 * traps arrow navigation between its items but does not steal focus from the
 * rest of the app — focus is restored on close (browsers handle this naturally
 * when the menu unmounts because focus simply leaves with it).
 *
 * Note on coexistence with other handlers: this component does not install any
 * Cesium ScreenSpaceEventHandlers itself. The RIGHT_CLICK pick happens once in
 * {@link Globe}, which writes into this store. Since RIGHT_CLICK is a distinct
 * event type from the LEFT_CLICK handlers used by per-layer entity selection,
 * Area Scan, and the Draw tools, no handler needs to be uninstalled or gated.
 */

import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  Crosshair,
  Copy,
  MapPin,
  Move3D,
  PencilLine,
  Hexagon,
  ScanSearch,
} from 'lucide-react';
import { useContextMenuStore } from '@/store/useContextMenuStore';
import { useFlyTo } from '@/components/camera/useFlyTo';
import { useDrawStore } from '@/store/useDrawStore';
import { useAreaScanStore } from '@/store/useAreaScanStore';
import { toast } from '@/store/useToastStore';
import {
  formatLatLonPair,
  formatLatLonHuman,
  formatLatLonDMS,
} from '@/lib/coords';
import { cn } from '@/lib/utils';

/** Approximate menu dimensions used to clamp the menu inside the viewport. */
const MENU_WIDTH = 232;
const MENU_HEIGHT = 264;
/** Default eye height (m) used by "Fly to here" — close enough to recognise terrain. */
const FLY_TO_HEIGHT_M = 200_000;

interface MenuItem {
  id: string;
  label: string;
  hint?: string;
  icon: typeof Copy;
  onSelect: () => void;
}

export function GlobeContextMenu() {
  const open = useContextMenuStore((s) => s.open);
  const x = useContextMenuStore((s) => s.x);
  const y = useContextMenuStore((s) => s.y);
  const lat = useContextMenuStore((s) => s.lat);
  const lon = useContextMenuStore((s) => s.lon);
  const close = useContextMenuStore((s) => s.close);

  const flyTo = useFlyTo();
  const containerRef = useRef<HTMLDivElement | null>(null);

  // ── Clamp the menu inside the viewport so it never gets cut off ──────────
  const position = useMemo(() => {
    if (typeof window === 'undefined') return { left: x, top: y };
    const maxLeft = Math.max(0, window.innerWidth - MENU_WIDTH - 4);
    const maxTop = Math.max(0, window.innerHeight - MENU_HEIGHT - 4);
    return {
      left: Math.min(x, maxLeft),
      top: Math.min(y, maxTop),
    };
  }, [x, y]);

  const writeClipboard = useCallback(async (value: string, label: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      toast(`Copied ${label}`, 'success', 2000);
    } catch {
      // Clipboard unavailable (insecure context / permission denied).
      toast('Clipboard unavailable', 'error', 2000);
    }
  }, []);

  const items = useMemo<MenuItem[]>(() => {
    return [
      {
        id: 'copy-coords',
        label: 'Copy coordinates',
        hint: formatLatLonPair(lat, lon),
        icon: Copy,
        onSelect: () => void writeClipboard(formatLatLonPair(lat, lon), 'coordinates'),
      },
      {
        id: 'copy-dms',
        label: 'Copy DMS',
        hint: 'Degrees · minutes · seconds',
        icon: MapPin,
        onSelect: () => void writeClipboard(formatLatLonDMS(lat, lon), 'DMS coordinates'),
      },
      {
        id: 'fly-to',
        label: 'Fly to here',
        hint: 'Centre camera on this point',
        icon: Move3D,
        onSelect: () => {
          flyTo({
            longitude: lon,
            latitude: lat,
            height: FLY_TO_HEIGHT_M,
          });
        },
      },
      {
        id: 'tripwire',
        label: 'Drop tripwire here',
        hint: 'Start a 2-point crossing line',
        icon: PencilLine,
        onSelect: () => {
          const draw = useDrawStore.getState();
          // setMode clears the in-progress draft, so seed the first vertex AFTER.
          draw.setMode('tripwire');
          draw.addVertex({ lat, lon });
          toast('Tripwire seeded — click the second point', 'info', 2500);
        },
      },
      {
        id: 'geofence',
        label: 'Start geofence here',
        hint: 'Build a polygon zone',
        icon: Hexagon,
        onSelect: () => {
          const draw = useDrawStore.getState();
          draw.setMode('geofence');
          draw.addVertex({ lat, lon });
          toast('Geofence seeded — click 2+ more points', 'info', 2500);
        },
      },
      {
        id: 'whats-here',
        label: "What's here?",
        hint: 'Open Area Scan at this point',
        icon: ScanSearch,
        onSelect: () => {
          const scan = useAreaScanStore.getState();
          scan.setScanPoint({ lat, lon });
          scan.setAreaScanEnabled(true);
        },
      },
    ];
  }, [lat, lon, flyTo, writeClipboard]);

  // ── Keyboard navigation (Arrow / Enter / Escape) ─────────────────────────
  // Roving focus across menu items; the active button always has the focus,
  // so Enter is handled implicitly by the browser's native button activation.
  useEffect(() => {
    if (!open) return;
    const root = containerRef.current;
    if (!root) return;

    const buttons = () =>
      Array.from(root.querySelectorAll<HTMLButtonElement>('button[data-menu-item]'));

    // Focus the first item when the menu opens for keyboard-only users.
    const initial = buttons()[0];
    initial?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const list = buttons();
      if (list.length === 0) return;
      const active = document.activeElement as HTMLElement | null;
      const idx = list.findIndex((b) => b === active);
      const next =
        e.key === 'ArrowDown'
          ? list[(idx + 1 + list.length) % list.length]
          : list[(idx - 1 + list.length) % list.length];
      if (next) {
        e.preventDefault();
        next.focus();
      }
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  // ── Outside-click / outside-pointerdown dismissal ────────────────────────
  // Bound on `pointerdown` (not `click`) so a secondary right-click that tries
  // to relocate the menu over an *outside* area dismisses cleanly first; the
  // Globe RIGHT_CLICK handler then re-opens it at the new point.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const root = containerRef.current;
      if (root && e.target instanceof Node && root.contains(e.target)) return;
      close();
    };
    // `mousedown`: belt-and-suspenders for environments lacking PointerEvent on listener.
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [open, close]);

  if (!open) return null;

  return (
    <div
      ref={containerRef}
      role="menu"
      aria-label="Globe context menu"
      // Suppress the BROWSER context menu inside the popup so a right-click on
      // the popup itself doesn't surface the OS-native menu over our overlay.
      onContextMenu={(e) => e.preventDefault()}
      className={cn(
        'panel-glass pointer-events-auto fixed z-[60] flex w-[232px] flex-col rounded',
        'border border-[--border-subtle] py-1 font-mono text-xs text-[--text-primary]',
        'shadow-2xl',
      )}
      style={{ left: position.left, top: position.top }}
    >
      {/* Header — picked-point coordinates (read-only label) */}
      <div className="flex items-center gap-2 border-b border-[--border-subtle] px-3 py-2">
        <Crosshair size={12} className="shrink-0 text-[--accent-amber]" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[10px] uppercase tracking-widest text-[--text-muted]">
            Pick point
          </div>
          <div className="truncate text-[11px] text-[--text-primary]">
            {formatLatLonHuman(lat, lon)}
          </div>
        </div>
      </div>

      {/* Action list */}
      <ul className="flex flex-col py-1" role="none">
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <li key={item.id} role="none">
              <button
                type="button"
                role="menuitem"
                data-menu-item
                onClick={() => {
                  item.onSelect();
                  close();
                }}
                className={cn(
                  'flex w-full items-start gap-2 px-3 py-1.5 text-left',
                  'transition-colors hover:bg-white/5',
                  'focus-visible:bg-white/10 focus-visible:outline-none',
                  'focus-visible:ring-1 focus-visible:ring-[--accent-amber]/60',
                )}
              >
                <Icon
                  size={13}
                  className="mt-0.5 shrink-0 text-[--text-muted]"
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[--text-primary]">{item.label}</span>
                  {item.hint && (
                    <span className="block truncate text-[10px] text-[--text-muted]">
                      {item.hint}
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
