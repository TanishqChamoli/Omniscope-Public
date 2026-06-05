import { ImageIcon } from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { cn } from '@/lib/utils';
import { useGibsStore } from '@/store/useGibsStore';
import { GIBS_LAYERS, GIBS_LAYER_ORDER } from '@/lib/gibs/types';
import { LayerControlShell, LayerRowShell } from './shared';

const GIBS_TOOLTIP =
  'NASA GIBS (Global Imagery Browse Services) satellite imagery overlaid on the globe via WMTS. Pick a product — daily VIIRS true-color, Black Marble night lights, MODIS snow cover, or AMSR2 sea-ice — and blend it over the basemap with the opacity slider. Imagery courtesy of NASA EOSDIS GIBS.';

/** Vertical product picker — one selectable row per GIBS layer. */
function GibsLayerPicker() {
  const selectedLayer = useGibsStore((s) => s.selectedLayer);
  const setSelectedLayer = useGibsStore((s) => s.setSelectedLayer);

  return (
    <div role="group" aria-label="GIBS imagery product" className="flex flex-col gap-1">
      {GIBS_LAYER_ORDER.map((id) => {
        const cfg = GIBS_LAYERS[id];
        const active = selectedLayer === id;
        return (
          <button
            key={id}
            type="button"
            aria-pressed={active}
            onClick={() => setSelectedLayer(id)}
            className={cn(
              'flex flex-col gap-0.5 rounded border px-2.5 py-1.5 text-left transition-colors',
              active
                ? 'border-[--accent-amber]/50 bg-[--accent-amber]/10'
                : 'border-[--border-subtle] hover:border-[--accent-amber]/30',
            )}
          >
            <span
              className={cn(
                'font-mono text-xs font-medium uppercase tracking-wider',
                active ? 'text-[--accent-amber]' : 'text-[--text-primary]',
              )}
            >
              {cfg.label}
            </span>
            <span className="font-mono text-[10px] leading-snug text-[--text-muted]">
              {cfg.description}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** "GIBS Imagery" layer row: master toggle, product picker, and opacity slider. */
export function GibsControls() {
  const gibsEnabled = useGibsStore((s) => s.gibsEnabled);
  const setGibsEnabled = useGibsStore((s) => s.setGibsEnabled);
  const opacity = useGibsStore((s) => s.opacity);
  const setOpacity = useGibsStore((s) => s.setOpacity);

  return (
    <LayerRowShell
      label="GIBS Imagery"
      icon={ImageIcon}
      enabled={gibsEnabled}
      onToggle={setGibsEnabled}
      accentColor="var(--accent-cyan)"
      tooltip={GIBS_TOOLTIP}
      badges={
        <span className="rounded-sm border border-[--accent-cyan]/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-[--accent-cyan]">
          Imagery
        </span>
      }
    >
      {gibsEnabled && (
        <LayerControlShell className="space-y-2.5">
          <div className="space-y-1.5">
            <span className="font-mono text-xs text-[--text-muted]">Product</span>
            <GibsLayerPicker />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs text-[--text-muted]">Opacity</span>
              <span className="font-mono text-xs tabular-nums text-[--accent-cyan]">
                {Math.round(opacity * 100)}%
              </span>
            </div>
            <Slider
              min={0}
              max={1}
              step={0.05}
              value={[opacity]}
              onValueChange={([v]) => {
                if (v !== undefined) setOpacity(v);
              }}
              aria-label="GIBS Imagery opacity"
            />
          </div>
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
