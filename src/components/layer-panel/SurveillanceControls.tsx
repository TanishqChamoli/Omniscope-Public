import { ScanSearch } from 'lucide-react';
import { useSurveillanceStore } from '@/store/useSurveillanceStore';
import { LayerRowShell } from './shared';

const SURVEILLANCE_TOOLTIP =
  'Highlights military and "interesting" aircraft flagged by the ADS-B database (dbFlags) — the same classification used by the flight type filter. An amber halo + MILITARY/INTEREST label is drawn over each in both live and playback. Derived from the existing flight data — no extra feed.';

/** "Surveillance Aircraft" intelligence layer row (toggle + visible-count badge). */
export function SurveillanceControls() {
  const enabled = useSurveillanceStore((s) => s.enabled);
  const setEnabled = useSurveillanceStore((s) => s.setEnabled);
  const count = useSurveillanceStore((s) => s.count);

  return (
    <LayerRowShell
      label="Surveillance Aircraft"
      icon={ScanSearch}
      enabled={enabled}
      onToggle={setEnabled}
      badges={
        <>
          <span className="rounded-sm border border-[--accent-amber]/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-[--accent-amber]">
            MIL / INT
          </span>
          {enabled && count > 0 && (
            <span className="rounded-sm bg-[--accent-amber]/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[--accent-amber]">
              {count.toLocaleString()}
            </span>
          )}
        </>
      }
      tooltip={SURVEILLANCE_TOOLTIP}
      status={
        enabled ? (
          <span className="font-mono text-xs tabular-nums text-[--text-muted]">
            {count > 0
              ? `${count.toLocaleString()} military / interesting in view`
              : 'No military / interesting aircraft in view'}
          </span>
        ) : null
      }
    />
  );
}
