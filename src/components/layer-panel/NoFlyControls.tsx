import { Ban } from 'lucide-react';
import { useNoFlyStore } from '@/store/useNoFlyStore';
import { LayerRowShell } from './shared';

/** Full "No-Fly Zones" layer row. */
export function NoFlyControls() {
  const noFlyEnabled = useNoFlyStore((s) => s.enabled);
  const setNoFlyEnabled = useNoFlyStore((s) => s.setEnabled);
  const noFlyLoading = useNoFlyStore((s) => s.isLoading);
  const noFlyZones = useNoFlyStore((s) => s.zones);
  const noFlyTfrZones = useNoFlyStore((s) => s.tfrZones);
  const noFlyTotalCount = noFlyZones.length + noFlyTfrZones.length;

  return (
    <LayerRowShell
      label="No-Fly Zones"
      icon={Ban}
      enabled={noFlyEnabled}
      onToggle={setNoFlyEnabled}
      loading={noFlyLoading}
      toggleDisabled={noFlyLoading}
      badges={
        <>
          <span className="rounded-sm border border-red-500/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-red-400">
            TFR
          </span>
          {noFlyEnabled && noFlyTotalCount > 0 && (
            <span className="rounded-sm bg-[--accent-red]/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[--accent-red]">
              {noFlyTotalCount.toLocaleString()}
            </span>
          )}
        </>
      }
      tooltip="Prohibited airspace and restricted zones (NOTAMs / FAA TFRs). Static zones always shown; live TFRs require proxy."
      status={
        noFlyEnabled ? (
          <span className="font-mono text-xs tabular-nums text-[--text-muted]">
            {noFlyZones.length} zones{noFlyTfrZones.length > 0 ? ` · ${noFlyTfrZones.length} active TFRs` : ''}
          </span>
        ) : null
      }
    />
  );
}
