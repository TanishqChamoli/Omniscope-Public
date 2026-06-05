import { useState, useEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Globe,
  Building2,
  Anchor,
  Mountain,
  Camera,
  Sun,
  Moon,
  Snowflake,
  Map,
  Waves,
  TreePine,
  AlertTriangle,
  Navigation,
  Eye,
  Zap,
  RotateCcw,
  RotateCw,
  ChevronDown,
  ChevronUp,
  Plus,
  Minus,
  ArrowDown,
  Target,
  Bookmark,
  BookmarkCheck,
  Crosshair,
  type LucideIcon,
} from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  PRESETS,
  REGIONS,
  getGroupedPresets,
  type CameraPreset,
  type CameraRegion,
  formatCoords,
  formatAltitude,
} from './presets';
import { useFlyTo } from './useFlyTo';
import { useCameraStore } from '@/store/useCameraStore';

// ─── Icon registry ────────────────────────────────────────────────────────────

const ICON_MAP: Record<string, LucideIcon> = {
  Globe,
  Building2,
  Anchor,
  Mountain,
  Camera,
  Sun,
  Moon,
  Snowflake,
  Map,
  Waves,
  TreePine,
  AlertTriangle,
  Navigation,
  Eye,
  Zap,
};

function PresetIcon({ name, size = 11, className }: { name: string; size?: number; className?: string }) {
  const Icon = (ICON_MAP[name] ?? Globe) as LucideIcon;
  return <Icon size={size} className={className} />;
}

const REGION_COMPONENT_MAP: Record<CameraRegion, LucideIcon> = {
  WORLD:        Globe,
  CITIES:       Building2,
  GEOPOLITICAL: Anchor,
  NATURAL:      Mountain,
  CINEMATIC:    Camera,
};

// ─── Dispatch helpers ─────────────────────────────────────────────────────────

function dispatch<T extends Record<string, unknown>>(name: string, detail: T) {
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function PresetTooltipContent({ preset, isActive }: { preset: CameraPreset; isActive: boolean }) {
  return (
    <div className="flex flex-col gap-1 py-0.5">
      <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[--text-primary]">
        {preset.label}
      </span>
      <span className="font-mono text-[10px] text-[--text-muted]">
        {formatCoords(preset.latitude, preset.longitude)}
      </span>
      <span className="font-mono text-[10px] text-[--text-muted]">
        Camera at {formatAltitude(preset.height)}
      </span>
      {preset.description && (
        <span className="mt-0.5 font-mono text-[10px] italic text-[--accent-amber]/80">
          {preset.description}
        </span>
      )}
      {isActive && (
        <span className="mt-0.5 font-mono text-[10px] text-[--accent-amber]">↑ Currently here</span>
      )}
    </div>
  );
}

interface CtrlBtnProps {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}

function CtrlBtn({ icon: Icon, label, onClick, active = false, disabled = false }: CtrlBtnProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          onClick={onClick}
          disabled={disabled}
          className={`
            flex h-7 w-7 shrink-0 items-center justify-center rounded-none border
            font-mono text-xs transition-colors duration-150
            ${
              disabled
                ? 'cursor-not-allowed border-[--border-subtle]/40 text-[--text-muted]/30'
                : active
                  ? 'border-[--accent-amber] text-[--accent-amber] shadow-[0_0_6px_var(--accent-amber)/40]'
                  : 'border-[--border-subtle] text-[--text-muted] hover:border-[--accent-amber] hover:text-[--accent-amber]'
            }
          `}
        >
          <Icon size={13} />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="font-mono text-[10px]">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

function CtrlSep() {
  return <div className="h-5 w-px shrink-0 bg-[--border-subtle]/50" />;
}

// ─── Main component ───────────────────────────────────────────────────────────

/**
 * Floating camera palette at the bottom of the viewport.
 *
 * ## Controls strip (top bar)
 * Orbit toggle · Tilt −/+ · Heading −/+ · Zoom +/− · Look-down · Horizon ·
 * Follow toggle · Bookmark save/restore
 *
 * ## Preset tabs
 * WORLD · CITIES · GEOPOLITICAL · NATURAL · CINEMATIC
 * Presets are grouped by sub-section within each tab.
 *
 * ## Keyboard shortcuts
 * `1`–`5` — jump to region tab  ·  `B` — toggle palette  ·  `O` — orbit toggle
 */
export function CameraPalette() {
  const [visible, setVisible]           = useState(true);
  const [activeRegion, setActiveRegion] = useState<CameraRegion>('WORLD');
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const activeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flyTo        = useFlyTo();
  const orbitEnabled = useCameraStore((s) => s.orbitEnabled);
  const followEnabled = useCameraStore((s) => s.followEnabled);
  const bookmark     = useCameraStore((s) => s.bookmark);
  const toggleOrbit  = useCameraStore((s) => s.toggleOrbit);
  const toggleFollow = useCameraStore((s) => s.toggleFollow);

  // ── Preset click ────────────────────────────────────────────────────────────
  const handlePresetClick = useCallback(
    (preset: CameraPreset) => {
      flyTo({ presetId: preset.id });
      setActivePresetId(preset.id);
      if (activeTimerRef.current) clearTimeout(activeTimerRef.current);
      activeTimerRef.current = setTimeout(() => setActivePresetId(null), 8_000);
    },
    [flyTo],
  );

  // ── Global keyboard shortcuts ───────────────────────────────────────────────
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'b' || e.key === 'B') { setVisible((v) => !v); return; }

      if (e.key === 'o' || e.key === 'O') { toggleOrbit(); return; }

      const idx = ['1', '2', '3', '4', '5'].indexOf(e.key);
      if (idx !== -1) {
        const region = REGIONS[idx];
        if (region) { setActiveRegion(region); setVisible(true); }
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [toggleOrbit]);

  // ── Cleanup active preset timer ──────────────────────────────────────────────
  useEffect(() => () => { if (activeTimerRef.current) clearTimeout(activeTimerRef.current); }, []);

  const groupedPresets = getGroupedPresets(activeRegion);

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-7 z-50 flex flex-col items-center">
      {/* Toggle button */}
      <button
        onClick={() => setVisible((v) => !v)}
        className="pointer-events-auto mb-2 flex min-h-[28px] items-center gap-1.5 rounded-none border border-[--border-subtle] bg-[--bg-panel]/90 px-3 py-1 font-mono text-xs uppercase tracking-widest text-[--text-muted] backdrop-blur-sm transition-colors hover:border-[--accent-amber] hover:text-[--accent-amber]"
      >
        CAMERA
        {(orbitEnabled || followEnabled) && (
          <span className="animate-pulse text-[--accent-amber]">
            {orbitEnabled ? '⟳' : '⊙'}
          </span>
        )}
        <span className="text-sm leading-none">{visible ? '▼' : '▲'}</span>
      </button>

      {/* Palette panel */}
      {visible && (
        <div className="pointer-events-auto mx-4 flex max-w-[96vw] flex-col rounded-none border border-[--border-subtle] bg-[--bg-panel]/90 backdrop-blur-md">

          {/* ── Controls strip ──────────────────────────────────────────────── */}
          <div className="flex items-center gap-1.5 border-b border-[--border-subtle] px-2.5 py-1.5">
            {/* Orbit */}
            <span className="mr-0.5 font-mono text-[9px] uppercase tracking-widest text-[--text-muted]/50">
              ORBIT
            </span>
            <CtrlBtn
              icon={RotateCcw}
              label={orbitEnabled ? 'Stop orbit [O]' : 'Start orbit [O]'}
              active={orbitEnabled}
              onClick={toggleOrbit}
            />

            <CtrlSep />

            {/* Tilt */}
            <span className="font-mono text-[9px] uppercase tracking-widest text-[--text-muted]/50">
              TILT
            </span>
            <CtrlBtn
              icon={ChevronDown}
              label="Tilt down −10°"
              onClick={() => dispatch('omniscope:cameraTilt', { delta: -10 })}
            />
            <CtrlBtn
              icon={ChevronUp}
              label="Tilt up +10°"
              onClick={() => dispatch('omniscope:cameraTilt', { delta: 10 })}
            />

            <CtrlSep />

            {/* Heading */}
            <span className="font-mono text-[9px] uppercase tracking-widest text-[--text-muted]/50">
              HDG
            </span>
            <CtrlBtn
              icon={RotateCcw}
              label="Rotate heading −15°"
              onClick={() => dispatch('omniscope:cameraHeading', { delta: -15 })}
            />
            <CtrlBtn
              icon={RotateCw}
              label="Rotate heading +15°"
              onClick={() => dispatch('omniscope:cameraHeading', { delta: 15 })}
            />

            <CtrlSep />

            {/* Zoom */}
            <span className="font-mono text-[9px] uppercase tracking-widest text-[--text-muted]/50">
              ZOOM
            </span>
            <CtrlBtn
              icon={Plus}
              label="Zoom in"
              onClick={() => dispatch('omniscope:cameraZoom', { delta: 1 })}
            />
            <CtrlBtn
              icon={Minus}
              label="Zoom out"
              onClick={() => dispatch('omniscope:cameraZoom', { delta: -1 })}
            />

            <CtrlSep />

            {/* View snap */}
            <span className="font-mono text-[9px] uppercase tracking-widest text-[--text-muted]/50">
              VIEW
            </span>
            <CtrlBtn
              icon={ArrowDown}
              label="Look straight down (nadir)"
              onClick={() => dispatch('omniscope:cameraLookDown', {})}
            />
            <CtrlBtn
              icon={Eye}
              label="Oblique horizon view"
              onClick={() => dispatch('omniscope:cameraHorizon', {})}
            />

            <CtrlSep />

            {/* Follow */}
            <CtrlBtn
              icon={Crosshair}
              label={followEnabled ? 'Stop follow mode' : 'Follow mode (dispatch cameraFollowCoords)'}
              active={followEnabled}
              onClick={toggleFollow}
            />

            <CtrlSep />

            {/* Bookmark */}
            <CtrlBtn
              icon={Bookmark}
              label="Save current view as bookmark"
              onClick={() => dispatch('omniscope:cameraBookmarkSave', {})}
            />
            <CtrlBtn
              icon={bookmark ? BookmarkCheck : Target}
              label={
                bookmark
                  ? `Restore bookmark — saved ${new Date(bookmark.savedAt).toLocaleTimeString()}`
                  : 'No bookmark saved yet'
              }
              disabled={!bookmark}
              onClick={() => dispatch('omniscope:cameraBookmarkRestore', {})}
            />

            {/* Keyboard hint */}
            <span className="ml-auto whitespace-nowrap pl-3 font-mono text-[9px] tracking-wide text-[--text-muted]/30">
              [1–5] · [B] · [O]
            </span>
          </div>

          {/* ── Region tabs ──────────────────────────────────────────────────── */}
          <div className="flex items-center border-b border-[--border-subtle] px-1">
            {REGIONS.map((region, idx) => {
              const TabIcon = REGION_COMPONENT_MAP[region];
              const count   = PRESETS.filter((p) => p.region === region).length;
              const isActive = region === activeRegion;
              return (
                <button
                  key={region}
                  onClick={() => setActiveRegion(region)}
                  className={`
                    -mb-px flex items-center gap-1.5 border-b-2 px-3 py-1.5 font-mono text-xs
                    uppercase tracking-widest transition-colors duration-150
                    ${
                      isActive
                        ? 'border-[--accent-amber] text-[--accent-amber]'
                        : 'border-transparent text-[--text-muted] hover:text-[--text-primary]'
                    }
                  `}
                >
                  <TabIcon size={11} className={isActive ? 'opacity-90' : 'opacity-50'} />
                  {region}
                  <span className="text-[9px] opacity-40">{count}</span>
                  <span className="text-[9px] opacity-20">[{idx + 1}]</span>
                </button>
              );
            })}
          </div>

          {/* ── Grouped presets body ─────────────────────────────────────────── */}
          <div className="max-h-[40vh] overflow-y-auto px-3 py-2.5">
            <AnimatePresence mode="wait">
              <motion.div
                key={activeRegion}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.15, ease: 'easeOut' }}
                className="flex flex-col gap-3"
              >
                {Array.from(groupedPresets.entries()).map(([group, presets]) => (
                  <div key={group}>
                    {/* Group header */}
                    <div className="mb-1.5 flex items-center gap-2">
                      <span className="font-mono text-[9px] uppercase tracking-widest text-[--text-muted]/50">
                        {group}
                      </span>
                      <div className="h-px flex-1 bg-[--border-subtle]/30" />
                    </div>

                    {/* Preset buttons */}
                    <div className="flex flex-wrap gap-1.5">
                      {presets.map((preset) => {
                        const isActive = activePresetId === preset.id;
                        return (
                          <Tooltip key={preset.id}>
                            <TooltipTrigger asChild>
                              <button
                                onClick={() => handlePresetClick(preset)}
                                className={`
                                  flex min-h-[28px] shrink-0 items-center gap-1 rounded-none border
                                  px-2.5 py-1.5 font-mono text-[11px] uppercase tracking-wide
                                  transition-all duration-150 hover:scale-105
                                  ${
                                    isActive
                                      ? 'border-[--accent-amber] text-[--accent-amber] shadow-[0_2px_0_var(--accent-amber)]'
                                      : 'border-[--border-subtle] text-[--text-muted] hover:border-[--accent-amber] hover:text-[--text-primary]'
                                  }
                                `}
                              >
                                <PresetIcon
                                  name={preset.icon}
                                  size={10}
                                  className="opacity-40"
                                />
                                {preset.label}
                              </button>
                            </TooltipTrigger>
                            <TooltipContent side="top" className="max-w-[260px]">
                              <PresetTooltipContent preset={preset} isActive={isActive} />
                            </TooltipContent>
                          </Tooltip>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      )}
    </div>
  );
}
