import { RotateCcw } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { Slider } from '@/components/ui/slider';
import { useAppStore } from '@/store/useAppStore';

/**
 * Reusable per-layer opacity slider.
 *
 * Drop this beneath any layer toggle in LayerPanel to give users
 * fine-grained alpha control. Renders a thin slider with a mono
 * percentage label and an optional reset button.
 *
 * @param layerId - Key into the `layerOpacity` store slice (e.g. 'imagery', 'photoreal', 'flights')
 * @param disabled - When true (layer toggled off), the slider is hidden via AnimatePresence
 *
 * @example
 * ```tsx
 * <LayerOpacitySlider layerId="imagery" disabled={!imageryEnabled} />
 * ```
 */
export function LayerOpacitySlider({
  layerId,
  disabled,
}: {
  layerId: string;
  disabled?: boolean;
}) {
  const opacity = useAppStore((s) => s.layerOpacity[layerId] ?? 1);
  const setLayerOpacity = useAppStore((s) => s.setLayerOpacity);

  const pct = Math.round(opacity * 100);
  const isFullOpacity = pct === 100;

  return (
    <AnimatePresence initial={false}>
      {!disabled && (
        <motion.div
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: 0.2, ease: 'easeInOut' }}
          className="overflow-hidden"
        >
          <div className="flex items-center gap-2 pt-2">
            <span className="font-mono text-[10px] uppercase tracking-widest text-[--text-muted]">
              α
            </span>
            <Slider
              min={0}
              max={1}
              step={0.01}
              value={[opacity]}
              onValueChange={(values) => setLayerOpacity(layerId, values[0] ?? 1)}
              className="flex-1"
            />
            <span
              className={`min-w-[3ch] text-right font-mono text-xs tabular-nums ${
                isFullOpacity ? 'text-[--text-muted]' : 'text-[--accent-amber]'
              }`}
            >
              {pct}%
            </span>
            <AnimatePresence>
              {!isFullOpacity && (
                <motion.button
                  initial={{ opacity: 0, scale: 0.8 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.8 }}
                  transition={{ duration: 0.15 }}
                  onClick={() => setLayerOpacity(layerId, 1)}
                  className="flex h-5 w-5 items-center justify-center rounded text-[--text-muted] transition-colors hover:text-[--accent-amber]"
                  title="Reset to 100%"
                >
                  <RotateCcw size={10} />
                </motion.button>
              )}
            </AnimatePresence>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
