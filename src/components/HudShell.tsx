import { Layers, Radio, Search } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { useAppStore } from '@/store/useAppStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { LayerPanel } from '@/components/LayerPanel';
import { SceneModePicker } from '@/components/SceneModePicker';
import { PlaybackModeToggle } from '@/components/playback/PlaybackModeToggle';
// PlaybackHUD + PlaybackBanner only render in playback mode — lazy-load them so
// their code (transport bar, day picker, scrubber) stays out of the entry
// chunk. PlaybackModeToggle is always-visible chrome, so it stays eager.
import { PlaybackHUD, PlaybackBanner } from '@/components/lazyPanels';
import { StatsStrip } from '@/components/StatsStrip';
import { GlobeModePicker } from '@/components/GlobeModePicker';
import { DrawToolbar, MeasurePanel, TripwirePanel, TripwireWatcher, PlaybackTripwireWatcher, GeofencePanel, GeofenceWatcher, PlaybackGeofenceWatcher } from '@/components/draw';
import { HelpButton } from '@/components/HelpButton';
import { ShareButton } from '@/components/ShareButton';
import { LegendButton } from '@/components/Legend';
import { SavedViewsControl } from '@/components/savedviews';
import { GlobeContextMenu } from '@/components/context-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { PANEL_MAX_HEIGHT_CLASS } from '@/components/layer-panel/shared';

export function HudShell() {
  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const globeReady = useAppStore((s) => s.globeReady);
  const mode = usePlaybackStore((s) => s.mode);
  const reducedMotion = useReducedMotion();

  // Staggered entrance — elements materialize in sequence once the globe signals ready.
  // prefers-reduced-motion collapses all delays/durations to zero.
  const instant = { duration: 0 };
  const topBarTransition = reducedMotion ? instant : { delay: 0.1, duration: 0.4, ease: 'easeOut' };
  const statsTransition  = reducedMotion ? instant : { delay: 0.3, duration: 0.4, ease: 'easeOut' };
  const handleTransition = reducedMotion ? instant : { delay: 0.5, duration: 0.3, ease: 'easeOut' };

  return (
    <div className="pointer-events-none fixed inset-0 z-40 flex flex-col">
      {/* Atmospheric overlays — pointer-events:none, sit above globe below HUD chrome */}
      <div className="scanline-overlay absolute inset-0" />
      <div className="vignette-overlay absolute inset-0" />

      {/* Top Bar */}
      <motion.header
        initial={{ opacity: 0, y: -8 }}
        animate={globeReady ? { opacity: 1, y: 0 } : { opacity: 0, y: -8 }}
        transition={topBarTransition}
        className="hud-bracket relative pointer-events-auto flex h-12 items-center justify-between border-b border-[--border-subtle] bg-[--bg-panel]/80 px-5 backdrop-blur-md"
      >
        {/* Left: sidebar toggle + wordmark */}
        <div className="flex items-center gap-4">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                onClick={toggleSidebar}
                className="flex h-9 w-9 items-center justify-center rounded text-[--text-muted] transition-colors hover:bg-[--border-subtle] hover:text-[--accent-amber] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[--accent-amber] focus-visible:ring-offset-1 focus-visible:ring-offset-[--bg-panel]"
                aria-label="Toggle sidebar"
              >
                <Layers size={18} />
              </button>
            </TooltipTrigger>
            <TooltipContent>Toggle layers panel</TooltipContent>
          </Tooltip>
          <h1 className="font-mono text-lg font-bold tracking-[0.3em] text-[--accent-amber]">
            OMNISCOPE
          </h1>
        </div>

        {/* Center: LIVE | PLAYBACK mode toggle (absolute so it doesn't compress either side) */}
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
          <PlaybackModeToggle />
        </div>

        {/* Right: search + legend + help + scene-mode picker + live signal indicator */}
        <div className="flex items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('omniscope:toggleSearch'))}
                aria-label="Search flights, ships, satellites, and places"
                className="flex h-9 w-9 items-center justify-center rounded text-[--text-muted] transition-colors hover:bg-[--border-subtle] hover:text-[--accent-amber] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[--accent-amber] focus-visible:ring-offset-1 focus-visible:ring-offset-[--bg-panel]"
              >
                <Search size={16} />
              </button>
            </TooltipTrigger>
            <TooltipContent>Search ( / )</TooltipContent>
          </Tooltip>
          <LegendButton />
          <HelpButton />
          <ShareButton />
          <div className="mx-2 h-5 w-px bg-[--border-subtle]" />
          <SceneModePicker />

          <div className={cn('flex items-center gap-2 font-mono text-sm', mode !== 'live' && 'invisible')}>
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="flex items-center">
                  <Radio size={12} className="text-[--accent-cyan]" />
                </span>
              </TooltipTrigger>
              <TooltipContent>Live data feed active</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </motion.header>

      {/* Stats strip — live entity totals, hidden in playback mode */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={globeReady ? { opacity: 1 } : { opacity: 0 }}
        transition={statsTransition}
      >
        <StatsStrip />
      </motion.div>

      {/* Playback mode banner — amber strip below top bar, visible only in playback */}
      <PlaybackBanner />

      {/* Floating Layers Panel */}
      <AnimatePresence>
        {sidebarOpen && (
          <motion.aside
            initial={{ x: -360, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: -360, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 300, damping: 30 }}
            className={cn(
              'hud-bracket panel-glass pointer-events-auto fixed left-4 top-16 z-50 flex w-[340px] flex-col rounded-lg',
              PANEL_MAX_HEIGHT_CLASS,
            )}
          >
            <LayerPanel />
          </motion.aside>
        )}
      </AnimatePresence>

      {/* Collapsed handle when sidebar is closed */}
      {!sidebarOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={globeReady ? { opacity: 1 } : { opacity: 0 }}
          transition={handleTransition}
          className="pointer-events-auto fixed left-0 top-1/2 z-50 -translate-y-1/2"
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                onClick={toggleSidebar}
                className="flex h-11 w-8 items-center justify-center border border-l-0 border-[--border-subtle] bg-[--bg-panel]/80 text-[--text-muted] backdrop-blur-sm transition-colors hover:border-[--accent-amber] hover:text-[--accent-amber] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[--accent-amber] focus-visible:ring-offset-1 focus-visible:ring-offset-[--bg-panel]"
                aria-label="Open layers panel"
              >
                <Layers size={12} />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">Open layers panel</TooltipContent>
          </Tooltip>
        </motion.div>
      )}

      {/* Playback HUD — bottom-centre transport bar */}
      <PlaybackHUD />

      {/* Globe view-mode picker — bottom-right corner */}
      <GlobeModePicker />

      {/* Saved Views — right-rail bookmark control (camera + layers + time) */}
      <SavedViewsControl />

      {/* Line-drawing intel tools — MEASURE + TRIPWIRE + GEOFENCE. The toolbar
          (bottom-left) and the headless Tripwire/Geofence watchers are always
          mounted; the result panels render only when there is a measurement /
          tripwire / zone (or active draw) to show. */}
      <DrawToolbar />
      <MeasurePanel />
      <TripwirePanel />
      <TripwireWatcher />
      <PlaybackTripwireWatcher />
      <GeofencePanel />
      <GeofenceWatcher />
      <PlaybackGeofenceWatcher />

      {/* Right-click context menu — pops at the cursor when the user
          right-clicks the globe (Copy coords / Fly here / Drop tripwire /
          Start geofence / Eyes on this point). The Globe component installs
          the RIGHT_CLICK pick handler that writes into the context-menu
          store; this overlay reads from that store and renders the popup. */}
      <GlobeContextMenu />
    </div>
  );
}
