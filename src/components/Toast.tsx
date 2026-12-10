import { X } from 'lucide-react';
import { create } from 'zustand';
import { useT } from '../store/uiStore';

/**
 * A short message at the bottom of the screen that goes away by itself, e.g. "Added to the Dec 10 diary".
 * Call `showToast({ message, action })` with already-translated text; `<ToastHost />` (in App) shows it.
 */
export interface ToastOptions {
  message: string;
  /** One optional button, such as "Open". The toast closes when it is pressed. */
  action?: { label: string; run: () => void };
}

interface ToastItem extends ToastOptions {
  id: number;
}

const useToasts = create<{ items: ToastItem[] }>(() => ({ items: [] }));
let nextId = 1;

export function dismissToast(id: number) {
  useToasts.setState((s) => ({ items: s.items.filter((t) => t.id !== id) }));
}

export function showToast(options: ToastOptions, ms = 5000) {
  const id = nextId++;
  // Keep at most three on screen; the newest is at the bottom.
  useToasts.setState((s) => ({ items: [...s.items.slice(-2), { ...options, id }] }));
  setTimeout(() => dismissToast(id), ms);
  return id;
}

export function ToastHost() {
  const tr = useT();
  const items = useToasts((s) => s.items);
  return (
    <div className="toast-stack" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className="toast">
          <span className="toast-msg">{t.message}</span>
          {t.action && (
            <button
              type="button"
              className="btn small"
              onClick={() => {
                t.action!.run();
                dismissToast(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button type="button" className="icon-btn tiny" title={tr('Close')} onClick={() => dismissToast(t.id)}>
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
