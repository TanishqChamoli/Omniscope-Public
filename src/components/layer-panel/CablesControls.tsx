import { Cable } from 'lucide-react';
import { useCablesStore } from '@/store/useCablesStore';
import { LayerRowShell } from './shared';

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function CablesStatus() {
  const cables = useCablesStore((s) => s.cables);
  const loadingState = useCablesStore((s) => s.loadingState);
  const lastError = useCablesStore((s) => s.lastError);

  if (lastError) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        Error loading cables
      </span>
    );
  }

  if (loadingState === 'loading') {
    return (
      <span className="font-mono text-xs text-[--text-muted]">
        Loading cables...
      </span>
    );
  }

  if (loadingState !== 'loaded' || cables.length === 0) return null;

  const totalKm = cables.reduce((sum, c) => {
    let cableKm = 0;
    for (const seg of c.coordinates) {
      for (let i = 1; i < seg.length; i++) {
        const prev = seg[i - 1]!;
        const curr = seg[i]!;
        cableKm += haversineKm(prev[1]!, prev[0]!, curr[1]!, curr[0]!);
      }
    }
    return sum + cableKm;
  }, 0);

  const totalKmFormatted = totalKm > 1_000_000
    ? `${(totalKm / 1_000_000).toFixed(1)}M km`
    : `${Math.round(totalKm / 1000)}K km`;

  return (
    <span className="font-mono text-xs text-[--text-muted]">
      {cables.length} cables · {totalKmFormatted} · cached 30d
    </span>
  );
}

/** Full "Submarine Cables" layer row. */
export function CablesControls() {
  const cablesEnabled = useCablesStore((s) => s.cablesEnabled);
  const setCablesEnabled = useCablesStore((s) => s.setCablesEnabled);
  const cablesLoading = useCablesStore((s) => s.loadingState) === 'loading';
  const cablesCount = useCablesStore((s) => s.cables.length);

  return (
    <LayerRowShell
      label="Submarine Cables"
      icon={Cable}
      enabled={cablesEnabled}
      onToggle={setCablesEnabled}
      loading={cablesLoading}
      toggleDisabled={cablesLoading}
      accentColor="var(--accent-cyan)"
      tooltip="Undersea fibre-optic cable routes from TeleGeography. Cached for 30 days."
      badges={
        <>
          <span className="rounded-sm border border-[--accent-cyan]/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-[--accent-cyan]">
            Static
          </span>
          {cablesEnabled && cablesCount > 0 && (
            <span className="rounded-sm bg-[--accent-cyan]/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[--accent-cyan]"
              style={{ boxShadow: 'var(--shadow-glow-cyan)' }}
            >
              {cablesCount.toLocaleString()}
            </span>
          )}
        </>
      }
      status={cablesEnabled ? <CablesStatus /> : null}
    />
  );
}
