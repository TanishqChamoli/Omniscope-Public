import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Map, X } from 'lucide-react';
import { LAYER_DEFS } from '@/components/layer-panel/layer-defs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

// ─── Accent-colour map ────────────────────────────────────────────────────────

/** Maps each layer id to its CSS accent variable token. */
const LAYER_ACCENT: Record<string, string> = {
  flights:            'var(--accent-amber)',
  earthquakes:        'var(--accent-red)',
  satellites:         'var(--accent-purple)',
  ships:              'var(--accent-cyan)',
  wildfires:          'var(--accent-orange)',
  volcanoes:          'var(--accent-orange)',
  events:             'var(--accent-amber)',
  'area-scan':        'var(--accent-amber)',
  eonet:              'var(--accent-cyan)',
  'nws-alerts':       'var(--accent-red)',
  'submarine-cables': 'var(--accent-cyan)',
  seaports:           'var(--accent-cyan)',
  'military-bases':   'var(--accent-green)',
  'power-plants':     'var(--accent-amber)',
  'nuclear-plants':   'var(--accent-yellow)',
  'internet-infrastructure': '#818cf8',
  pipelines:          '#fb923c',
  'no-fly-zones':     'var(--accent-red)',
  'restricted-airspace': 'var(--accent-orange)',
  'tfr':              'var(--accent-red)',
  'gps-jamming':      'var(--accent-orange)',
  'emergency-squawks':     'var(--accent-red)',
  'surveillance-aircraft': 'var(--accent-amber)',
  airports:           '#38bdf8',
  'sanctioned-vessels':    'var(--accent-red)',
  'tectonic-plates':  'var(--accent-cyan)',
  'gibs-imagery':     'var(--accent-yellow)',
  'aurora-oval':      'var(--accent-green)',
};

/** Human-readable display name for each layer id. */
const LAYER_LABEL: Record<string, string> = {
  flights:            'Aircraft',
  earthquakes:        'Earthquakes',
  satellites:         'Satellites',
  ships:              'Ships',
  wildfires:          'Wildfires',
  volcanoes:          'Volcanoes',
  events:             'Events',
  'area-scan':        'Area Scan',
  eonet:              'EONET Events',
  'nws-alerts':       'NWS Alerts',
  'submarine-cables': 'Sub. Cables',
  seaports:           'Seaports',
  'military-bases':   'Military Bases',
  'power-plants':     'Power Plants',
  'nuclear-plants':   'Nuclear',
  'internet-infrastructure': 'Internet Infra',
  pipelines:          'Oil & Gas',
  'no-fly-zones':     'No-Fly Zones',
  'restricted-airspace': 'Restricted Airspace',
  'tfr':              'Active TFRs',
  'gps-jamming':      'GPS Jamming',
  'emergency-squawks':     'Emergency Squawks',
  'surveillance-aircraft': 'Surveillance A/C',
  airports:           'Airports',
  'sanctioned-vessels':    'Sanctioned Vessels',
  'tectonic-plates':  'Tectonic Plates',
  'gibs-imagery':     'GIBS Imagery',
  'aurora-oval':      'Aurora Oval',
};

// Only data/overlay layers are shown — the Basemap & Globe domain (terrain,
// imagery, lighting, labels, photoreal, GIBS, and the visual-enhancement
// effects) renders no decodable map pins, so it is excluded from the legend.
const LEGEND_LAYERS = LAYER_DEFS.filter(
  (l) => l.section !== 'basemap' && l.icon && !l.placeholder,
);

// ─── Legend panel ─────────────────────────────────────────────────────────────

/**
 * Collapsible floating panel mapping each globe data layer to its accent colour
 * and icon, so users can decode what coloured dots/pins mean.
 *
 * Opens/closes via the `omniscope:toggleLegend` custom window event.
 * A paired `<LegendButton />` dispatches that event from the HudShell top bar.
 *
 * Mount once in `App.tsx`.
 */
export function Legend() {
  const [open, setOpen] = useState(false);
  // True while a right-side inspector/tool panel is mounted, so the legend can
  // shift clear of it (R1). Inspectors + Area Scan render role="dialog"
  // aria-modal="false"; the centered command/shortcut modals use "true".
  const [inspectorOpen, setInspectorOpen] = useState(false);

  useEffect(() => {
    const handler = () => setOpen((v) => !v);
    window.addEventListener('omniscope:toggleLegend', handler);
    return () => window.removeEventListener('omniscope:toggleLegend', handler);
  }, []);

  // Esc closes
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open]);

  // Observe right-side dialog presence only while the legend is visible so the
  // legend never overlaps an open inspector at its default top-right slot.
  useEffect(() => {
    if (!open) return;
    const check = () =>
      setInspectorOpen(
        document.querySelector('[role="dialog"][aria-modal="false"]') !== null,
      );
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [open]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="legend-panel"
          initial={{ opacity: 0, y: -8, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -8, scale: 0.97 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
          className={cn(
            'pointer-events-auto fixed top-14 z-[60] w-52',
            inspectorOpen ? 'right-[384px]' : 'right-4',
          )}
        >
          <div className="overflow-hidden rounded-lg border border-[--border-subtle] bg-[--bg-panel]/95 shadow-2xl backdrop-blur-xl">
            {/* Header */}
            <div className="flex items-center gap-2 border-b border-[--border-subtle] px-3 py-2.5">
              <span className="flex-1 font-mono text-[10px] font-semibold uppercase tracking-[0.25em] text-[--accent-amber]">
                Layer Legend
              </span>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close legend"
                className="rounded-sm text-[--text-muted]/50 transition-colors hover:text-[--text-primary] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[--accent-amber] focus-visible:ring-offset-1 focus-visible:ring-offset-[--bg-panel]"
              >
                <X size={12} />
              </button>
            </div>

            {/* Legend rows */}
            <div className="px-3 py-2">
              {LEGEND_LAYERS.map((layer) => {
                const Icon = layer.icon!;
                const accent = LAYER_ACCENT[layer.id] ?? 'var(--accent-amber)';
                const label = LAYER_LABEL[layer.id] ?? layer.id;
                return (
                  <div key={layer.id} className="flex items-center gap-2.5 py-1">
                    <Icon size={13} style={{ color: accent, flexShrink: 0 }} aria-hidden />
                    <span className="flex-1 font-mono text-xs text-[--text-muted]">{label}</span>
                    <span
                      className="inline-block h-2 w-2 flex-shrink-0 rounded-full"
                      style={{ background: accent }}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// ─── Legend toggle button ─────────────────────────────────────────────────────

/**
 * Small button for the HudShell top bar that dispatches `omniscope:toggleLegend`
 * to open/close the floating `<Legend />` panel.
 *
 * Mount inside `HudShell`'s top-bar right section.
 */
export function LegendButton() {
  function handleClick() {
    window.dispatchEvent(new Event('omniscope:toggleLegend'));
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={handleClick}
          aria-label="Layer legend"
          className="flex h-9 w-9 items-center justify-center rounded text-[--text-muted] transition-colors hover:bg-[--border-subtle] hover:text-[--accent-amber] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[--accent-amber] focus-visible:ring-offset-1 focus-visible:ring-offset-[--bg-panel]"
        >
          <Map size={16} />
        </button>
      </TooltipTrigger>
      <TooltipContent>Layer colour legend</TooltipContent>
    </Tooltip>
  );
}
