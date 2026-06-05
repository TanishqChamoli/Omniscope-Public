import { useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { CheckCircle, Info, XCircle, X } from 'lucide-react';
import { useToastStore, type ToastVariant } from '@/store/useToastStore';

const VARIANT_CFG: Record<
  ToastVariant,
  { Icon: typeof Info; border: string; iconCls: string; bg: string }
> = {
  success: {
    Icon: CheckCircle,
    border: 'border-[#34d399]/40',
    iconCls: 'text-[#34d399]',
    bg: 'bg-[#34d399]/5',
  },
  info: {
    Icon: Info,
    border: 'border-[--accent-cyan]/40',
    iconCls: 'text-[--accent-cyan]',
    bg: 'bg-[--accent-cyan]/5',
  },
  error: {
    Icon: XCircle,
    border: 'border-[--accent-red]/40',
    iconCls: 'text-[--accent-red]',
    bg: 'bg-[--accent-red]/5',
  },
};

function ToastItem({
  id,
  message,
  variant,
  duration,
}: {
  id: string;
  message: string;
  variant: ToastVariant;
  duration: number;
}) {
  const removeToast = useToastStore((s) => s.removeToast);
  const { Icon, border, iconCls, bg } = VARIANT_CFG[variant];

  // Auto-dismiss
  useEffect(() => {
    const t = setTimeout(() => removeToast(id), duration);
    return () => clearTimeout(t);
  }, [id, duration, removeToast]);

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 12, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -8, scale: 0.95 }}
      transition={{ duration: 0.18, ease: 'easeOut' }}
      className={[
        'flex items-start gap-2.5 rounded border px-3 py-2.5 shadow-xl backdrop-blur-sm',
        border,
        bg,
        'bg-[--bg-panel]/95',
      ].join(' ')}
      style={{ minWidth: 260, maxWidth: 380 }}
    >
      <Icon size={14} className={`mt-0.5 shrink-0 ${iconCls}`} />
      <span className="flex-1 font-mono text-xs leading-relaxed text-[--text-primary]">
        {message}
      </span>
      <button
        onClick={() => removeToast(id)}
        className="ml-1 mt-0.5 shrink-0 text-[--text-muted] transition-colors hover:text-[--text-primary]"
        aria-label="Dismiss notification"
      >
        <X size={12} />
      </button>
    </motion.div>
  );
}

/**
 * Global toast notification stack. Mount once near the root of the app.
 *
 * Toasts are driven by `useToastStore`. Use the exported `toast()` helper to
 * fire toasts from anywhere — no React context required.
 *
 * @example
 * import { toast } from '@/store/useToastStore';
 * toast('Layer enabled', 'success');
 * toast('API unavailable', 'error', 6000);
 */
export function Toaster() {
  const toasts = useToastStore((s) => s.toasts);

  return (
    <div
      className="pointer-events-none fixed bottom-24 right-4 z-[200] flex flex-col items-end gap-2"
      aria-live="polite"
      aria-atomic="false"
    >
      <AnimatePresence initial={false}>
        {toasts.map((t) => (
          <div key={t.id} className="pointer-events-auto">
            <ToastItem {...t} />
          </div>
        ))}
      </AnimatePresence>
    </div>
  );
}
