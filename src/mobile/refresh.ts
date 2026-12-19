import { flushAllDrafts } from '../db/drafts';
import { isNewVersionOnline, reloadForUpdate, usePwa } from '../lib/pwa';
import { create } from 'zustand';
import { useSync } from '../sync/state';
import { syncWebDav, useWebDav } from '../sync/webdav';

type RefreshNote = 'updating' | 'latest' | 'unknown' | 'offline' | 'unsaved' | 'syncing' | 'error' | 'synced';
type RefreshState = { busy: boolean; note: RefreshNote | null };

/** A failed version check is not evidence that this build is current. A sync may also
 * be queued, offline or incomplete even when its Promise resolved. */
export async function refreshOrbit(): Promise<RefreshNote> {
  const update = usePwa.getState().updateReady || (navigator.onLine ? await isNewVersionOnline() : null);
  try {
    if (update) {
      await reloadForUpdate();
      return 'updating';
    }
    await flushAllDrafts();
  } catch {
    return 'unsaved';
  }
  if (!navigator.onLine) return 'offline';
  const google = !!useSync.getState().user;
  const webdav = !!useWebDav.getState().config;
  if (!google && !webdav) return update === false ? 'latest' : 'unknown';
  try {
    if (google) await (await import('../sync/engine')).syncNow();
    if (webdav) await syncWebDav();
    const cloud = useSync.getState();
    const statuses = [google && cloud.status, webdav && useWebDav.getState().status].filter(Boolean);
    if (!navigator.onLine || statuses.includes('offline')) return 'offline';
    if (statuses.includes('error') || (google && cloud.skipped.length)) return 'error';
    return statuses.every((s) => s === 'synced') ? 'synced' : 'syncing';
  } catch {
    return navigator.onLine ? 'error' : 'offline';
  }
}

/** Shared by the Orbit button on Home and the Home tab, so both show the same progress. */
export const useRefresh = create<RefreshState>(() => ({ busy: false, note: null }));

let clearNote = 0;

/** Scroll Home back to the top and refresh, like tapping a logo or the active tab in other apps. */
export async function refreshFromHome() {
  document.querySelector('.pane-main .pane-body')?.scrollTo({ top: 0, behavior: 'smooth' });
  if (useRefresh.getState().busy) return;
  window.clearTimeout(clearNote);
  useRefresh.setState({ busy: true, note: null });
  const note = await refreshOrbit().catch(() => 'error' as const);
  useRefresh.setState({ busy: note === 'updating', note });
  if (note !== 'updating') clearNote = window.setTimeout(() => useRefresh.setState({ note: null }), 3500);
}
