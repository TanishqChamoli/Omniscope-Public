import { create } from 'zustand';

export type ToastVariant = 'success' | 'info' | 'error';

export interface Toast {
  id: string;
  message: string;
  variant: ToastVariant;
  /** Auto-dismiss delay in ms (default: 3500). */
  duration: number;
}

interface ToastState {
  toasts: Toast[];
  addToast: (message: string, variant?: ToastVariant, duration?: number) => string;
  removeToast: (id: string) => void;
}

export const useToastStore = create<ToastState>()((set) => ({
  toasts: [],

  addToast: (message, variant = 'info', duration = 3500) => {
    const id = `t-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    set((s) => ({ toasts: [...s.toasts, { id, message, variant, duration }] }));
    return id;
  },

  removeToast: (id) =>
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

/**
 * Fire-and-forget toast helper. Safe to call outside React (e.g. in data
 * fetching or utility code) because it writes directly to the Zustand store.
 *
 * @example
 * toast('Layer enabled', 'success');
 * toast('Connection failed', 'error', 5000);
 */
export function toast(
  message: string,
  variant: ToastVariant = 'info',
  duration = 3500,
): string {
  return useToastStore.getState().addToast(message, variant, duration);
}
