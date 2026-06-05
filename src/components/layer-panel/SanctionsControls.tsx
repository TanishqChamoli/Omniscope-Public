import { ShieldAlert } from 'lucide-react';
import { useSanctionsStore } from '@/store/useSanctionsStore';
import { LayerRowShell } from './shared';

const SANCTIONS_TOOLTIP =
  'Flags live ships whose MMSI or IMO appears on the US Treasury OFAC SDN sanctioned-vessels list. A red danger halo + SANCTIONED label is drawn over each match, and the ship inspector shows the OFAC program + listed name. The ~1,500-vessel list is fetched once (24 h cache) and matched in real time. Live matches on MMSI + IMO; playback matches on MMSI only.';

/** "Sanctioned Vessels" intelligence layer row (toggle + visible-count badge). */
export function SanctionsControls() {
  const enabled = useSanctionsStore((s) => s.enabled);
  const setEnabled = useSanctionsStore((s) => s.setEnabled);
  const count = useSanctionsStore((s) => s.count);
  const loadState = useSanctionsStore((s) => s.loadState);

  return (
    <LayerRowShell
      label="Sanctioned Vessels"
      icon={ShieldAlert}
      enabled={enabled}
      onToggle={setEnabled}
      badges={
        <>
          <span className="rounded-sm border border-[--accent-red]/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-[--accent-red]">
            OFAC
          </span>
          {enabled && count > 0 && (
            <span className="rounded-sm bg-[--accent-red]/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[--accent-red]">
              {count.toLocaleString()}
            </span>
          )}
        </>
      }
      tooltip={SANCTIONS_TOOLTIP}
      status={
        enabled ? (
          <span className="font-mono text-xs tabular-nums text-[--text-muted]">
            {loadState === 'loading'
              ? 'Loading OFAC SDN list…'
              : loadState === 'error'
                ? 'Failed to load sanctions list'
                : count > 0
                  ? `${count.toLocaleString()} sanctioned ${count === 1 ? 'vessel' : 'vessels'} in view`
                  : 'No sanctioned vessels in view'}
          </span>
        ) : null
      }
    />
  );
}
