import { AlertTriangle } from 'lucide-react';
import { useEmergencySquawksStore } from '@/store/useEmergencySquawksStore';
import { LayerRowShell } from './shared';

const EMERGENCY_TOOLTIP =
  'Highlights aircraft transmitting an international emergency squawk: 7500 (hijack), 7600 (radio failure), 7700 (general emergency). A pulsing red halo + code label is drawn over the aircraft in both live and playback. Derived from the existing ADS-B squawk field — no extra data feed.';

/** "Emergency Squawks" intelligence layer row (toggle + visible-count badge). */
export function EmergencySquawksControls() {
  const enabled = useEmergencySquawksStore((s) => s.enabled);
  const setEnabled = useEmergencySquawksStore((s) => s.setEnabled);
  const count = useEmergencySquawksStore((s) => s.count);

  return (
    <LayerRowShell
      label="Emergency Squawks"
      icon={AlertTriangle}
      enabled={enabled}
      onToggle={setEnabled}
      badges={
        <>
          <span className="rounded-sm border border-red-500/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-red-400">
            7500/7600/7700
          </span>
          {enabled && count > 0 && (
            <span className="rounded-sm bg-[--accent-red]/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[--accent-red]">
              {count.toLocaleString()}
            </span>
          )}
        </>
      }
      tooltip={EMERGENCY_TOOLTIP}
      status={
        enabled ? (
          <span className="font-mono text-xs tabular-nums text-[--text-muted]">
            {count > 0
              ? `${count.toLocaleString()} emergency aircraft in view`
              : 'No emergency aircraft in view'}
          </span>
        ) : null
      }
    />
  );
}
