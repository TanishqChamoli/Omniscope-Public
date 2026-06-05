import { Info, RadioTower } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useGpsJamStore } from '@/store/useGpsJamStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import type { GpsJamSource } from '@/lib/gpsjam/types';
import { cn } from '@/lib/utils';
import { LayerControlShell, LayerRowShell } from './shared';

// ─── Explanatory copy (shared by tooltip + inline notes) ─────────────────────

const GPSJAM_WHY_DAILY =
  'GPS interference hotspots from GPSJam.org. Aggregated daily from worldwide ADS-B receivers — a hex shows the % of aircraft reporting bad GPS over 24h. Daily refresh is the best available free granularity (real-time would be too noisy).';

const GPSJAM_WHY_LIVE =
  'Live GPS-interference detection computed in-house from aircraft navigation-integrity fields (NIC / NACp) broadcast over ADS-B, aggregated by H3 hex over a rolling 15-minute window. Near-real-time (minutes), unlike the daily GPSJam.org feed — but coverage is limited to areas with recent aircraft traffic.';

/**
 * Describe how old the GPS jam DATA is, based on its publish date (`dataDate`,
 * a "YYYY-MM-DD" string) rather than client fetch time.
 */
function formatDataAge(dataDate: string | null): { text: string; stale: boolean } {
  if (!dataDate) return { text: 'updated recently', stale: false };

  const published = Date.parse(`${dataDate}T00:00:00Z`);
  if (Number.isNaN(published)) return { text: `dated ${dataDate}`, stale: false };

  const todayUtc = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
  const daysOld = Math.max(0, Math.round((todayUtc - published) / 86_400_000));

  if (daysOld === 0) return { text: "updated today", stale: false };
  if (daysOld === 1) return { text: 'updated ~24h ago', stale: false };
  return { text: `last updated ${daysOld}d ago`, stale: true };
}

/** Format the age of the LIVE feed from the client's last successful fetch. */
function formatLiveAge(liveFetchAt: number | null): string {
  if (!liveFetchAt) return 'connecting…';
  const seconds = Math.max(0, Math.round((Date.now() - liveFetchAt) / 1000));
  if (seconds < 60) return 'updated just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `updated ${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return `updated ${hours}h ago`;
}

function GpsJamStatus() {
  const source = useGpsJamStore((s) => s.source);
  const hexes = useGpsJamStore((s) => s.hexes);
  const lastFetchAt = useGpsJamStore((s) => s.lastFetchAt);
  const lastError = useGpsJamStore((s) => s.lastError);
  const dataDate = useGpsJamStore((s) => s.dataDate);
  const liveHexes = useGpsJamStore((s) => s.liveHexes);
  const liveFetchAt = useGpsJamStore((s) => s.liveFetchAt);
  const liveError = useGpsJamStore((s) => s.liveError);

  if (source === 'local') {
    if (liveError) {
      return (
        <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
          <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={liveError} />
          Error fetching live data
        </span>
      );
    }
    return (
      <span className="font-mono text-xs tabular-nums text-[--text-muted]">
        {liveHexes.length} {liveHexes.length === 1 ? 'area' : 'areas'} · Live · {formatLiveAge(liveFetchAt)}
      </span>
    );
  }

  if (lastError) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        Error fetching GPS data
      </span>
    );
  }

  if (!lastFetchAt) return null;

  const { text, stale } = formatDataAge(dataDate);

  return (
    <span
      className={cn(
        'font-mono text-xs tabular-nums',
        stale ? 'text-[--accent-amber]/70' : 'text-[--text-muted]',
      )}
    >
      {hexes.length} areas · {text}
    </span>
  );
}

/**
 * Small inline callout under the GPS jamming row explaining the daily cadence.
 */
function GpsJamDataNote() {
  const source = useGpsJamStore((s) => s.source);
  const dataDate = useGpsJamStore((s) => s.dataDate);

  if (source === 'local') {
    return (
      <span className="flex items-center gap-1.5 font-mono text-[10px] italic text-[--text-muted]/80">
        <Info size={10} className="shrink-0" aria-hidden="true" />
        <span>Live from aircraft NIC/NACp · refreshes every minute</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="How does live GPS jamming detection work?"
              className="not-italic underline decoration-dotted underline-offset-2 transition-colors hover:text-[--accent-amber] focus-visible:outline-none focus-visible:decoration-solid focus-visible:text-[--accent-amber] focus-visible:ring-1 focus-visible:ring-[--accent-amber] focus-visible:rounded-sm"
            >
              How?
            </button>
          </TooltipTrigger>
          <TooltipContent className="max-w-[300px]">{GPSJAM_WHY_LIVE}</TooltipContent>
        </Tooltip>
      </span>
    );
  }

  const label = dataDate ? `${dataDate} data` : "Yesterday's data";
  return (
    <span className="flex items-center gap-1.5 font-mono text-[10px] italic text-[--text-muted]/80">
      <Info size={10} className="shrink-0" aria-hidden="true" />
      <span>{label} · refreshes every 6 hours</span>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label="Why is GPS jamming data daily?"
            className="not-italic underline decoration-dotted underline-offset-2 transition-colors hover:text-[--accent-amber] focus-visible:outline-none focus-visible:decoration-solid focus-visible:text-[--accent-amber] focus-visible:ring-1 focus-visible:ring-[--accent-amber] focus-visible:rounded-sm"
          >
            Why daily?
          </button>
        </TooltipTrigger>
        <TooltipContent className="max-w-[300px]">{GPSJAM_WHY_DAILY}</TooltipContent>
      </Tooltip>
    </span>
  );
}

/**
 * Segmented control switching the GPS jamming layer between the external
 * GPSJam.org daily feed and our in-house live (NIC/NACp) detection.
 */
function GpsJamSourceToggle() {
  const source = useGpsJamStore((s) => s.source);
  const setSource = useGpsJamStore((s) => s.setSource);

  const options: { value: GpsJamSource; label: string }[] = [
    { value: 'external', label: 'External' },
    { value: 'local', label: 'Live' },
  ];

  return (
    <div
      role="group"
      aria-label="GPS jamming data source"
      className="inline-flex w-fit overflow-hidden rounded border border-[--border-subtle]"
    >
      {options.map((opt, i) => (
        <button
          key={opt.value}
          type="button"
          aria-pressed={source === opt.value}
          onClick={() => setSource(opt.value)}
          className={cn(
            'px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider transition-colors',
            i > 0 && 'border-l border-[--border-subtle]',
            source === opt.value
              ? 'bg-[--accent-amber]/20 text-[--accent-amber]'
              : 'text-[--text-muted] hover:text-[--text-primary]',
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Expanded GPS-jamming controls — the data-source toggle (external daily vs.
 * in-house live) plus the cadence note. Rendered inside the shared
 * {@link LayerControlShell} so it reads as the same framed card as every other
 * layer's expanded controls (Flights / Ships). Hidden entirely while the layer
 * is off or during playback (`expanded === false`).
 */
export function GpsJamControlsBody({ expanded }: { expanded: boolean }) {
  if (!expanded) return null;
  return (
    <LayerControlShell className="flex flex-col gap-2">
      <GpsJamSourceToggle />
      <GpsJamDataNote />
    </LayerControlShell>
  );
}

/** Full "GPS Jamming" layer row including source toggle, status, and data note. */
export function GpsJamControls() {
  const gpsJamEnabled = useGpsJamStore((s) => s.gpsJamEnabled);
  const setGpsJamEnabled = useGpsJamStore((s) => s.setGpsJamEnabled);
  const gpsJamLoading = useGpsJamStore((s) => s.isLoading);
  const gpsJamSource = useGpsJamStore((s) => s.source);
  const gpsJamLiveLoading = useGpsJamStore((s) => s.liveLoading);
  const hexCount = useGpsJamStore((s) =>
    s.source === 'local' ? s.liveHexes.length : s.hexes.length,
  );
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');

  return (
    <LayerRowShell
      label="GPS Jamming"
      icon={RadioTower}
      enabled={gpsJamEnabled}
      onToggle={setGpsJamEnabled}
      loading={gpsJamLoading || gpsJamLiveLoading}
      accentColor="var(--accent-orange)"
      tooltip={gpsJamSource === 'local' ? GPSJAM_WHY_LIVE : GPSJAM_WHY_DAILY}
      badges={
        <>
          {!isPlayback && (gpsJamSource === 'local' ? (
            <span className="rounded-sm border border-emerald-500/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-emerald-400">
              Live
            </span>
          ) : (
            <span className="rounded-sm border border-red-500/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-red-400">
              Daily
            </span>
          ))}
          {gpsJamEnabled && hexCount > 0 && (
            <span className="rounded-sm bg-[--accent-orange]/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[--accent-orange]">
              {hexCount.toLocaleString()}
            </span>
          )}
        </>
      }
      status={gpsJamEnabled && !isPlayback ? <GpsJamStatus /> : null}
    >
      <GpsJamControlsBody expanded={gpsJamEnabled && !isPlayback} />
    </LayerRowShell>
  );
}
