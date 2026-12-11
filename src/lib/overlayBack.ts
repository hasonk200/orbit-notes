/**
 * LIFO dismiss stack for floating overlays (bottom sheets, modals, popovers).
 * Phone back buttons (Capacitor hardware back or mobile browser history) and desktop back
 * side-buttons dismiss the topmost overlay before navigating the page underneath.
 */

interface OverlayEntry {
  id: number;
  close: () => void;
  hasHistoryEntry: boolean;
  pushedHref: string;
  closedByPop: boolean;
}

const stack: OverlayEntry[] = [];
let nextId = 1;
let ignoringPop = 0;
let popInstalled = false;

function ensurePopListener() {
  if (popInstalled || typeof window === 'undefined') return;
  popInstalled = true;
  window.addEventListener('popstate', () => {
    if (ignoringPop > 0) {
      ignoringPop--;
      return;
    }
    const top = stack[stack.length - 1];
    if (!top || !top.hasHistoryEntry) return;
    top.closedByPop = true;
    top.close();
  });
}

export function registerOverlayBack(close: () => void, opts?: { useBrowserHistory?: boolean }): () => boolean {
  const id = nextId++;
  let hasHistoryEntry = false;
  let pushedHref = '';

  if (opts?.useBrowserHistory && typeof window !== 'undefined' && window.history?.pushState) {
    ensurePopListener();
    pushedHref = window.location.href;
    const prev = window.history.state && typeof window.history.state === 'object' ? window.history.state : {};
    window.history.pushState({ ...prev, __orbitOverlay: id }, '');
    hasHistoryEntry = true;
  }

  const entry: OverlayEntry = { id, close, hasHistoryEntry, pushedHref, closedByPop: false };
  stack.push(entry);

  let active = true;
  return () => {
    if (!active) return false;
    active = false;
    const idx = stack.findIndex((item) => item.id === id);
    if (idx >= 0) stack.splice(idx, 1);

    if (
      entry.hasHistoryEntry &&
      !entry.closedByPop &&
      typeof window !== 'undefined' &&
      window.location.href === entry.pushedHref &&
      window.history.state?.__orbitOverlay === id
    ) {
      ignoringPop++;
      window.history.back();
      return true;
    }
    return false;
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
