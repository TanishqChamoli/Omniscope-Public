import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, ExternalLink, Locate, Mountain } from 'lucide-react';
import { useVolcanoesStore } from '@/store/useVolcanoesStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { formatLatitude, formatLongitude } from '@/lib/shared/labels';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import type { Volcano, VolcanoStatus, VolcanoAlertLevel } from '@/lib/volcanoes/types';

// --- Status presentation helpers ---

interface StatusStyle {
  label: string;
  text: string;
  border: string;
  bg: string;
  dot: string;
}

function statusStyle(status: VolcanoStatus): StatusStyle {
  switch (status) {
    case 'erupting':
      return {
        label: '🔴 ERUPTING',
        text: 'text-red-400',
        border: 'border-red-500/50',
        bg: 'bg-red-500/10',
        dot: 'bg-red-500',
      };
    case 'unrest':
      return {
        label: '🟠 UNREST',
        text: 'text-amber-400',
        border: 'border-amber-500/50',
        bg: 'bg-amber-500/10',
        dot: 'bg-amber-500',
      };
    case 'quiet':
      return {
        label: '⚪ QUIET',
        text: 'text-[--text-muted]',
        border: 'border-[--border-subtle]',
        bg: 'bg-[--bg-panel]/40',
        dot: 'bg-[--text-muted]',
      };
  }
}

function alertBadgeStyle(alert: NonNullable<VolcanoAlertLevel>): { bg: string; text: string; label: string } {
  switch (alert) {
    case 'Warning':
      return { bg: 'bg-red-500/20', text: 'text-red-400', label: '🔴 WARNING' };
    case 'Watch':
      return { bg: 'bg-orange-500/20', text: 'text-orange-400', label: '🟠 WATCH' };
    case 'Advisory':
      return { bg: 'bg-yellow-500/20', text: 'text-yellow-400', label: '🟡 ADVISORY' };
    case 'Normal':
      return { bg: 'bg-green-500/20', text: 'text-green-400', label: '🟢 NORMAL' };
  }
}

const COUNTRY_FLAGS: Record<string, string> = {
  Italy: '🇮🇹',
  'United States': '🇺🇸',
  Mexico: '🇲🇽',
  Guatemala: '🇬🇹',
  Ecuador: '🇪🇨',
  Chile: '🇨🇱',
  Antarctica: '🇦🇶',
  Japan: '🇯🇵',
  Indonesia: '🇮🇩',
  'France (Réunion)': '🇫🇷',
  France: '🇫🇷',
  'DR Congo': '🇨🇩',
  Ethiopia: '🇪🇹',
  Philippines: '🇵🇭',
  'Papua New Guinea': '🇵🇬',
  Russia: '🇷🇺',
  Iceland: '🇮🇸',
  Vanuatu: '🇻🇺',
  'New Zealand': '🇳🇿',
  Peru: '🇵🇪',
  Colombia: '🇨🇴',
  Nicaragua: '🇳🇮',
  'Costa Rica': '🇨🇷',
  Tonga: '🇹🇴',
  'El Salvador': '🇸🇻',
  Tanzania: '🇹🇿',
  Spain: '🇪🇸',
  Greece: '🇬🇷',
  Comoros: '🇰🇲',
};

function countryFlag(country: string): string {
  return COUNTRY_FLAGS[country] ?? '🌋';
}

const ABOUT_MONITORING =
  'Active volcanoes are tracked by NASA EONET (global activity) and the USGS Volcano Hazards Program (US alert levels). Status updates as new observations are reported.';

function activitySummary(volcano: Volcano): string {
  if (volcano.description && volcano.description.trim().length > 0) {
    return volcano.description.trim();
  }
  switch (volcano.status) {
    case 'erupting':
      return 'Active eruption reported. Ash plumes and/or lava flows may be present. Check official sources for current ashfall and exclusion zones.';
    case 'unrest':
      return 'Increased seismicity, deformation, or gas emissions detected. No confirmed eruption yet — the volcano is being closely watched.';
    case 'quiet':
      return volcano.lastEruption
        ? `No current activity. Last known eruption: ${volcano.lastEruption}.`
        : 'No current activity reported.';
  }
}

function VolcanoRemovedState({ onClear }: { onClear: () => void }) {
  return (
    <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 text-center">
      <p className="font-mono text-xs text-[--text-muted]">
        This volcano is no longer in the current dataset. The activity report may
        have been refreshed.
      </p>
      <Button variant="outline" size="sm" onClick={onClear} className="mt-2">
        CLEAR SELECTION
      </Button>
    </div>
  );
}

export function VolcanoInspector() {
  const selectedVolcanoId = useVolcanoesStore((s) => s.selectedVolcanoId);
  const volcanoes = useVolcanoesStore((s) => s.volcanoes);
  const setSelectedVolcano = useVolcanoesStore((s) => s.setSelectedVolcano);
  const panelRef = useRef<HTMLDivElement>(null);
  const [copiedName, setCopiedName] = useState(false);

  const volcano = useMemo<Volcano | null>(
    () =>
      selectedVolcanoId
        ? volcanoes.find((v) => v.id === selectedVolcanoId) ?? null
        : null,
    [selectedVolcanoId, volcanoes],
  );

  const close = useCallback(() => {
    setSelectedVolcano(null);
  }, [setSelectedVolcano]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedVolcanoId) clearOtherSelections('volcanoes');
  }, [selectedVolcanoId]);

  useEffect(() => {
    if (!selectedVolcanoId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedVolcanoId, close]);

  useEffect(() => {
    if (!selectedVolcanoId) return;
    const handler = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        close();
      }
    };
    const timeout = setTimeout(() => {
      document.addEventListener('mousedown', handler);
    }, 100);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener('mousedown', handler);
    };
  }, [selectedVolcanoId, close]);

  const handleFlyTo = useCallback(() => {
    if (!volcano) return;
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: {
          latitude: volcano.latitude,
          longitude: volcano.longitude,
          altitude: Math.max(volcano.elevation + 12_000, 20_000),
        },
      }),
    );
  }, [volcano]);

  const handleOpenGvp = useCallback(() => {
    if (!volcano?.smithsonianNumber) return;
    window.open(
      `https://volcano.si.edu/volcano.cfm?vn=${volcano.smithsonianNumber}`,
      '_blank',
      'noopener,noreferrer',
    );
  }, [volcano]);

  const handleOpenWiki = useCallback(() => {
    if (!volcano) return;
    window.open(
      `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(volcano.name + ' volcano')}`,
      '_blank',
      'noopener,noreferrer',
    );
  }, [volcano]);

  const handleCopyName = useCallback(() => {
    if (!volcano) return;
    navigator.clipboard
      .writeText(volcano.name)
      .then(() => {
        setCopiedName(true);
        setTimeout(() => setCopiedName(false), 2000);
      })
      .catch(() => {});
  }, [volcano]);

  const style = volcano ? statusStyle(volcano.status) : statusStyle('quiet');

  return (
    <InspectorShell
      panelKey="volcano-inspector-panel"
      isOpen={!!selectedVolcanoId}
      panelRef={panelRef}
      ariaLabel="Volcano inspector"
      className="border-l-2 border-l-[--accent-orange]"
    >
      {volcano === null ? (
        <VolcanoRemovedState onClear={close} />
      ) : (
        <>
          <InspectorHeader
            icon={Mountain}
            eyebrow="VOLCANO"
            accentColor="var(--accent-orange)"
            title={volcano.name}
            subtitle={`${countryFlag(volcano.country)} ${volcano.country}`}
            onClose={close}
          >
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider',
                style.border,
                style.bg,
                style.text,
                volcano.status === 'erupting' && 'animate-pulse',
              )}
            >
              {style.label}
            </span>
            {volcano.alertLevel && (
              <span
                className={cn(
                  'inline-flex items-center rounded-sm px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider',
                  alertBadgeStyle(volcano.alertLevel).bg,
                  alertBadgeStyle(volcano.alertLevel).text,
                )}
              >
                {alertBadgeStyle(volcano.alertLevel).label}
              </span>
            )}
          </InspectorHeader>

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-2 gap-2">
              <DataCard
                label="ELEVATION"
                primary={`${volcano.elevation.toLocaleString()} m`}
                secondary={`${Math.round(volcano.elevation * 3.28084).toLocaleString()} ft`}
              />
              <DataCard
                label="TYPE"
                primary={volcano.volcanoType ?? 'Unknown'}
              />
              <DataCard
                label="POSITION"
                primary={formatLatitude(volcano.latitude)}
                secondary={formatLongitude(volcano.longitude)}
              />
              <DataCard
                label="LAST ERUPTION"
                primary={volcano.lastEruption ?? 'Holocene'}
              />
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                What's happening now
              </span>
              <div
                className={cn(
                  'mt-1.5 rounded-sm border bg-[--bg-panel]/40 px-3 py-2',
                  style.border,
                )}
              >
                <p className="font-mono text-[11px] leading-relaxed text-[--text-primary]">
                  {activitySummary(volcano)}
                </p>
              </div>
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                About volcano monitoring
              </span>
              <p className="mt-1.5 font-mono text-[10px] leading-relaxed text-[--text-muted]">
                {ABOUT_MONITORING}
              </p>
            </div>
          </div>

          <footer
            className={cn(
              'relative z-10 flex flex-wrap items-center gap-2 border-t px-4 py-3',
              style.border,
            )}
          >
            <Button variant="outline" size="sm" onClick={handleFlyTo} aria-label="Fly to volcano">
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
            {volcano.smithsonianNumber && (
              <Button variant="outline" size="sm" onClick={handleOpenGvp} aria-label="Open GVP profile">
                <ExternalLink size={11} />
                <span>GVP PROFILE ↗</span>
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={handleOpenWiki} aria-label="Search Wikipedia">
              <ExternalLink size={11} />
              <span>WIKI ↗</span>
            </Button>
            <Button variant="outline" size="sm" onClick={handleCopyName} aria-label="Copy volcano name">
              <Copy size={11} />
              <span>{copiedName ? 'Copied!' : 'COPY NAME'}</span>
            </Button>
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
