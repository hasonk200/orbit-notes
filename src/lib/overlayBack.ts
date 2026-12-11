/**
 * LIFO dismiss stack for floating overlays (bottom sheets, modals, popovers).
 * Phone back buttons (Capacitor hardware back or mobile browser history) and desktop back
 * side-buttons dismiss the topmost overlay before navigating the page underneath.
 */

interface OverlayEntry {
  id: number;
  close: () => void;
  useBrowserHistory: boolean;
}

const stack: OverlayEntry[] = [];
let nextId = 1;
let ignoringPop = 0;
let popInstalled = false;
let historyGuardActive = false;
let historyGuardHref = '';
let cleanupTimer = 0;

function pushHistoryGuard() {
  if (typeof window === 'undefined' || !window.history?.pushState) return;
  if (historyGuardActive && window.history.state?.__orbitOverlay === true) return;
  historyGuardHref = window.location.href;
  const prev = window.history.state && typeof window.history.state === 'object' ? window.history.state : {};
  window.history.pushState({ ...prev, __orbitOverlay: true }, '');
  historyGuardActive = true;
}

function ensurePopListener() {
  if (popInstalled || typeof window === 'undefined') return;
  popInstalled = true;
  window.addEventListener('popstate', () => {
    if (ignoringPop > 0) {
      ignoringPop--;
      return;
    }
    historyGuardActive = false;
    const idx = stack.map((e) => e.useBrowserHistory).lastIndexOf(true);
    if (idx < 0) return;
    const entry = stack[idx];
    // If another history-backed overlay sits underneath, keep a guard for the next Back press.
    const hasUnderneath = stack.slice(0, idx).some((e) => e.useBrowserHistory);
    entry.close();
    if (hasUnderneath) pushHistoryGuard();
  });
}

export function registerOverlayBack(close: () => void, opts?: { useBrowserHistory?: boolean }): () => boolean {
  const id = nextId++;
  const useBrowserHistory = !!opts?.useBrowserHistory && typeof window !== 'undefined' && !!window.history?.pushState;

  if (useBrowserHistory) {
    if (cleanupTimer) {
      window.clearTimeout(cleanupTimer);
      cleanupTimer = 0;
    }
    ensurePopListener();
    pushHistoryGuard();
  }

  stack.push({ id, close, useBrowserHistory });

  let active = true;
  return () => {
    if (!active) return false;
    active = false;
    const idx = stack.findIndex((item) => item.id === id);
    if (idx >= 0) stack.splice(idx, 1);

    if (!useBrowserHistory || stack.some((e) => e.useBrowserHistory) || !historyGuardActive) {
      return false;
    }

    // Defer cleanup by 0ms so React StrictMode's synchronous unmount+remount cancels it instead of popping mid-mount.
    let scheduled = false;
    if (typeof window !== 'undefined') {
      scheduled = true;
      cleanupTimer = window.setTimeout(() => {
        cleanupTimer = 0;
        if (stack.some((e) => e.useBrowserHistory)) return;
        if (
          historyGuardActive &&
          window.location.href === historyGuardHref &&
          window.history.state?.__orbitOverlay === true
        ) {
          historyGuardActive = false;
          ignoringPop++;
          window.history.back();
        } else {
          historyGuardActive = false;
        }
      }, 0);
    }
    return scheduled;
  };
}

/** Dismiss the topmost registered overlay, if any. Returns true when an overlay handled it. */
export function dismissTopOverlay(): boolean {
  const top = stack[stack.length - 1];
  if (!top) return false;
  top.close();
  return true;
}

export function overlayCount(): number {
  return stack.length;
}
