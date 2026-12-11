import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight } from 'lucide-react';
import { isComposing } from '../lib/keyboard';
import { isCapacitor } from '../lib/native';
import { registerOverlayBack } from '../lib/overlayBack';
import { useInsidePopover } from '../components/Popover';
import { isMobileNow } from './useIsMobile';

const SheetCloseContext = createContext<(after?: () => void) => void>(() => {});

/** Let children inside a BottomSheet close it with the slide-down animation before running an action. */
export function useBottomSheetClose() {
  return useContext(SheetCloseContext);
}

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * A sheet that slides up from the bottom of a phone screen and glides back down on close.
 * Closes on the backdrop, Escape, phone back button, or a downward drag/flick.
 */
export function BottomSheet({ onClose, title, children, label }: { onClose: () => void; title?: ReactNode; children: ReactNode; label: string }) {
  const sheet = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  useInsidePopover(backdrop);

  const [phase, setPhase] = useState<'entering' | 'open' | 'closing'>(() => (reducedMotion() ? 'open' : 'entering'));
  const closingRef = useRef(false);
  const closedByKeyboardRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closeTimerRef = useRef(0);
  const afterCloseRef = useRef<(() => void) | undefined>(undefined);
  const unregisterOverlayRef = useRef<(() => boolean) | null>(null);

  const finishClose = useCallback(() => {
    window.clearTimeout(closeTimerRef.current);
    const after = afterCloseRef.current;
    afterCloseRef.current = undefined;
    onCloseRef.current();
    after?.();
  }, []);

  const requestClose = useCallback(
    (after?: () => void) => {
      if (after) afterCloseRef.current = after;
      if (closingRef.current) return;
      closingRef.current = true;
      // Clean up any dummy browser history entry immediately so navigation in `after` never races with history.back().
      const cleanedHistory = unregisterOverlayRef.current?.() ?? false;
      unregisterOverlayRef.current = null;
      const el = sheet.current;
      const bd = backdrop.current;
      if (!el || reducedMotion()) {
        if (cleanedHistory && afterCloseRef.current) {
          const deferred = afterCloseRef.current;
          afterCloseRef.current = undefined;
          onCloseRef.current();
          window.setTimeout(deferred, 30);
          return;
        }
        finishClose();
        return;
      }
      // Keep the current drag offset for one frame, then transition straight to translateY(100%).
      void el.offsetHeight;
      el.style.transition = 'transform 220ms cubic-bezier(0.4, 0, 1, 1)';
      el.style.transform = 'translateY(100%)';
      if (bd) {
        bd.style.transition = 'opacity 220ms var(--ease-out)';
        bd.style.opacity = '0';
      }
      setPhase('closing');
      const done = (e: TransitionEvent) => {
        if (e.target !== el || e.propertyName !== 'transform') return;
        el.removeEventListener('transitionend', done);
        finishClose();
      };
      el.addEventListener('transitionend', done);
      closeTimerRef.current = window.setTimeout(() => {
        el.removeEventListener('transitionend', done);
        finishClose();
      }, 260);
    },
    [finishClose],
  );

  // Slide up cleanly on the next animation frame after mounting.
  useEffect(() => {
    if (phase !== 'entering') return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        if (!closingRef.current) setPhase('open');
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [phase]);

  // Register Escape, phone back stack, and clean focus restoration.
  useEffect(() => {
    const unregister = registerOverlayBack(() => requestClose(), {
      useBrowserHistory: !isCapacitor() && isMobileNow(),
    });
    unregisterOverlayRef.current = unregister;
    const key = (e: KeyboardEvent) => {
      if (!isComposing(e) && e.key === 'Escape') {
        closedByKeyboardRef.current = true;
        requestClose();
      }
    };
    document.addEventListener('keydown', key);
    const previous = document.activeElement as HTMLElement | null;
    sheet.current?.focus({ preventScroll: true });
    return () => {
      window.clearTimeout(closeTimerRef.current);
      unregisterOverlayRef.current?.();
      unregisterOverlayRef.current = null;
      document.removeEventListener('keydown', key);
      if (closedByKeyboardRef.current || !isMobileNow()) {
        previous?.focus?.({ preventScroll: true });
      }
    };
  }, [requestClose]);

  // Native-feeling drag physics with velocity flick detection and scroll handoff.
  useEffect(() => {
    const el = sheet.current;
    const bd = backdrop.current;
    if (!el) return;

    let mode: 'idle' | 'pending' | 'drag' | 'scroll' = 'idle';
    let fromHead = false;
    let startY = 0;
    let startX = 0;
    let lastY = 0;
    let lastTime = 0;
    let velocity = 0;
    let offset = 0;

    const resetInline = () => {
      el.style.transition = '';
      el.style.transform = '';
      if (bd) {
        bd.style.transition = '';
        bd.style.opacity = '';
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (closingRef.current || e.touches.length !== 1) return;
      const t = e.touches[0];
      fromHead = !!head.current?.contains(e.target as Node);
      mode = 'pending';
      startY = lastY = t.clientY;
      startX = t.clientX;
      lastTime = performance.now();
      velocity = 0;
      offset = 0;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (closingRef.current || mode === 'idle' || mode === 'scroll' || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dy = t.clientY - startY;
      const dx = t.clientX - startX;

      if (mode === 'pending') {
        if (fromHead) {
          if (Math.abs(dy) < 4) return;
          mode = 'drag';
        } else {
          if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) {
            mode = 'scroll';
            return;
          }
          if (dy < -6) {
            mode = 'scroll';
            return;
          }
          if (dy > 6) {
            if ((body.current?.scrollTop ?? 0) <= 0) mode = 'drag';
            else {
              mode = 'scroll';
              return;
            }
          } else {
            return;
          }
        }
      }

      e.preventDefault();
      const now = performance.now();
      const dt = Math.max(1, now - lastTime);
      const instant = (t.clientY - lastY) / dt;
      velocity = velocity * 0.4 + instant * 0.6;
      lastY = t.clientY;
      lastTime = now;

      // Rubber-band lightly above 0, follow 1:1 downward.
      offset = dy >= 0 ? dy : Math.max(-18, dy * 0.14);
      el.style.transition = 'none';
      el.style.transform = `translateY(${offset}px)`;
      if (bd) {
        const h = Math.max(el.offsetHeight, 260);
        bd.style.transition = 'none';
        bd.style.opacity = String(Math.max(0.15, 1 - (Math.max(0, offset) / h) * 0.85));
      }
    };

    const onTouchEnd = () => {
      if (mode !== 'drag') {
        mode = 'idle';
        return;
      }
      mode = 'idle';
      const threshold = Math.min(110, Math.max(70, el.offsetHeight * 0.28));
      if (offset > threshold || (offset > 28 && velocity > 0.45)) {
        requestClose();
      } else {
        resetInline();
      }
    };

    const onTouchCancel = () => {
      if (mode === 'drag') resetInline();
      mode = 'idle';
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchCancel);
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchCancel);
    };
  }, [requestClose]);

  const cls = `${phase === 'open' ? ' is-open' : ''}${phase === 'closing' ? ' is-closing' : ''}`;

  return createPortal(
    <div
      ref={backdrop}
      className={`sheet-backdrop${cls}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div
        ref={sheet}
        className={`sheet${cls}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
      >
        <div ref={head} className={`sheet-head${title ? ' has-title' : ''}`}>
          <div className="sheet-handle" aria-hidden="true" />
          {title && <h2 className="sheet-title">{title}</h2>}
        </div>
        <div ref={body} className="sheet-body">
          <SheetCloseContext.Provider value={requestClose}>{children}</SheetCloseContext.Provider>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** A rounded card grouping related sheet actions. */
export function SheetGroup({ children }: { children: ReactNode }) {
  return <div className="sheet-group">{children}</div>;
}

export function SheetItem({
  icon,
  label,
  onClick,
  danger,
  chevron,
  right,
  disabled,
}: {
  icon: ReactNode;
  label: ReactNode;
  onClick: () => void;
  danger?: boolean;
  chevron?: boolean;
  right?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <button type="button" className={`sheet-item${danger ? ' danger' : ''}`} onClick={onClick} disabled={disabled}>
      <span className="sheet-item-icon">{icon}</span>
      <span className="sheet-item-label">{label}</span>
      {right}
      {chevron && <ChevronRight size={18} className="sheet-item-chevron" />}
    </button>
  );
}

/** One "⋯" action shown in a page's sheet. Groups are separated into cards. */
export interface MenuAction {
  key: string;
  icon: ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
  group?: number;
}

function ActionSheetBody({ actions }: { actions: MenuAction[] }) {
  const close = useBottomSheetClose();
  const groups = new Map<number, MenuAction[]>();
  for (const a of actions) groups.set(a.group ?? 0, [...(groups.get(a.group ?? 0) ?? []), a]);
  return (
    <>
      {[...groups.entries()]
        .sort(([a], [b]) => a - b)
        .map(([g, items]) => (
          <SheetGroup key={g}>
            {items.map((a) => (
              <SheetItem
                key={a.key}
                icon={a.icon}
                label={a.label}
                danger={a.danger}
                onClick={() => close(a.onClick)}
              />
            ))}
          </SheetGroup>
        ))}
    </>
  );
}

export function ActionSheet({ actions, onClose, label }: { actions: MenuAction[]; onClose: () => void; label: string }) {
  return (
    <BottomSheet onClose={onClose} label={label}>
      <ActionSheetBody actions={actions} />
    </BottomSheet>
  );
}
