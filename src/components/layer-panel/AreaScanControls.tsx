import { ScanLine } from 'lucide-react';
import { useAreaScanStore } from '@/store/useAreaScanStore';
import { LayerRowShell } from './shared';

/** Layer-panel row for the Area Scan tool (cross-layer radius scanner). */
export function AreaScanControls() {
  const areaScanEnabled = useAreaScanStore((s) => s.areaScanEnabled);
  const setAreaScanEnabled = useAreaScanStore((s) => s.setAreaScanEnabled);
  const scanPoint = useAreaScanStore((s) => s.scanPoint);
  const scanRadiusKm = useAreaScanStore((s) => s.scanRadiusKm);

  return (
    <LayerRowShell
      label="Area Scan"
      icon={ScanLine}
      enabled={areaScanEnabled}
      onToggle={setAreaScanEnabled}
      tooltip="Radius scanner — Shift+Click the globe to place a scan center, then see all flights, ships, and satellites within the selected radius."
      status={
        areaScanEnabled ? (
          <span className="font-mono text-xs tabular-nums text-[--text-muted]">
            {scanPoint
              ? `${scanRadiusKm} km radius · point set`
              : '⇧ Shift + Click to set center'}
          </span>
        ) : null
      }
    />
  );
}
