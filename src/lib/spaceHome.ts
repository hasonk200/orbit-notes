import { saveDraftsBeforeNavigation } from '../db/drafts';
import { refreshLocalData } from '../store/dataStore';
import { useSync } from '../sync/state';
import { syncWebDav, useWebDav } from '../sync/webdav';

export type HomeRefresh = 'refreshed' | 'unsaved' | 'refresh-error' | 'sync-error' | 'cancelled';

/** Refresh data in place. Loading a new application version is a separate, explicit action. */
export async function openAndRefreshHome(showHome: () => boolean): Promise<HomeRefresh> {
  try {
    await saveDraftsBeforeNavigation();
  } catch {
    return 'unsaved';
  }
  if (!showHome()) return 'cancelled';

  try {
    await refreshLocalData();
  } catch {
    return 'refresh-error';
  }
  if (!navigator.onLine) return 'refreshed';
  const google = !!useSync.getState().user;
  const webdav = !!useWebDav.getState().config;
  const jobs = [];
  if (google) jobs.push(import('../sync/engine').then((m) => m.syncNow()));
  if (webdav) jobs.push(syncWebDav());
  const results = await Promise.allSettled(jobs);
  return results.some((result) => result.status === 'rejected') ||
    (google && useSync.getState().status === 'error') ||
    (webdav && useWebDav.getState().status === 'error')
    ? 'sync-error' : 'refreshed';
}
