import { ShieldHalf, Satellite, SunMoon, Mountain, MoonStar } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { motion, useReducedMotion } from 'framer-motion';
import { GLOBE_MODES, hasCesiumToken, type GlobeMode } from '@/lib/cesium';
import { useAppStore } from '@/store/useAppStore';
import { useDisplaySettingsStore } from '@/store/useDisplaySettingsStore';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/** Lucide glyph for each globe mode (kept in the UI layer, not the lib). */
const MODE_ICONS: Record<GlobeMode, LucideIcon> = {
  dark: ShieldHalf,
  satellite: Satellite,
  dayNight: SunMoon,
  terrain: Mountain,
  midnight: MoonStar,
};

/**
 * GlobeModePicker — compact bottom-right selector for the five globe appearance
 * presets (Dark / Tactical, Satellite, Day / Night, Terrain, Midnight).
 *
 * Selection is persisted via `useDisplaySettingsStore.globeMode`; the reactive
 * basemap effects in `Globe` apply the imagery grading / terrain / lighting for
 * the chosen mode. The active mode is highlighted in amber.
 *
 * Hidden when no Cesium Ion token is present — four of the five modes depend on
 * Ion imagery/terrain, so the globe falls back to the dark ellipsoid and the
 * picker would be inert (graceful degradation, no crash).
 */
export function GlobeModePicker() {
  const globeReady = useAppStore((s) => s.globeReady);
  const globeMode = useDisplaySettingsStore((s) => s.globeMode);
  const setGlobeMode = useDisplaySettingsStore((s) => s.setGlobeMode);
  const reducedMotion = useReducedMotion();

  if (!hasCesiumToken) return null;

  const activeTitle =
    GLOBE_MODES.find((m) => m.id === globeMode)?.title ?? 'Dark / Tactical';

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={globeReady ? { opacity: 1, y: 0 } : { opacity: 0, y: 12 }}
      transition={reducedMotion ? { duration: 0 } : { delay: 0.5, duration: 0.35, ease: 'easeOut' }}
      className="hud-bracket panel-glass pointer-events-auto fixed bottom-4 right-4 z-40 rounded-lg p-2"
      role="group"
      aria-label="Globe view mode"
    >
      {/* Header: section label + active mode title */}
      <div className="mb-1.5 flex items-center justify-between gap-3 px-1">
        <span className="font-mono text-[9px] uppercase tracking-[0.2em] text-[--text-muted]">
          Globe Mode
        </span>
        <span className="font-mono text-[10px] font-medium text-[--accent-amber]">
          {activeTitle}
        </span>
      </div>

      {/* Mode buttons */}
      <div className="flex items-stretch gap-1">
        {GLOBE_MODES.map((meta) => {
          const Icon = MODE_ICONS[meta.id];
          const active = meta.id === globeMode;
          return (
            <Tooltip key={meta.id}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => setGlobeMode(meta.id)}
                  aria-pressed={active}
                  aria-label={meta.title}
                  className={cn(
                    'flex w-[52px] flex-col items-center gap-1 rounded-md border px-1.5 py-2 transition-all',
                    active
                      ? 'border-[--accent-amber] bg-[--accent-amber]/15 text-[--accent-amber] shadow-sm'
                      : 'border-[--border-subtle] text-[--text-muted] hover:border-[--accent-cyan]/50 hover:text-[--accent-cyan]',
                  )}
                >
                  <Icon size={16} aria-hidden="true" />
                  <span className="font-mono text-[9px] font-medium tracking-wider">
                    {meta.label}
                  </span>
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">
                <span className="font-semibold text-[--text-primary]">{meta.title}</span>
                <br />
                {meta.description}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
    </motion.div>
  );
}
