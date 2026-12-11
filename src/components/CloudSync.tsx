import { useT } from '../store/uiStore';
import { askConfirm } from './ConfirmDialog';
import { useMemo, useState } from 'react';
import type { Obj } from '../db/schema';
import { docText } from '../lib/content';
import { diffCounts, diffHunks, diffLines } from '../lib/textDiff';
import { AlertTriangle, Cloud, CloudCheck, CloudOff, LogIn, LogOut, RefreshCw } from 'lucide-react';
import { relativeTime } from '../lib/dates';
import { useSync, type SyncStatus } from '../sync/state';
import { googleDirectAvailable } from '../sync/config';

// The Firebase SDK is a large download, so it is fetched when needed (main.tsx starts it after the first screen).
const syncNow = async () => (await import('../sync/engine')).syncNow();
const signInWithGoogle = async () => (await import('../sync/firebase')).signInWithGoogle();
const signInWithFirebasePopup = async () => (await import('../sync/firebase')).signInWithFirebasePopup();
const signInThroughBrowser = async () => (await import('../sync/firebase')).signInThroughBrowser();
const signOutOfCloud = async () => (await import('../sync/firebase')).signOutOfCloud();
import { isCapacitor, isNativeApp, isTauri } from '../lib/native';
import { resolveObjectConflict } from '../db/indexers';
import { displayTitle, useData } from '../store/dataStore';
import { objPath, useOpen } from '../store/pane';
import { SettingsSection } from './SettingsSection';

const LABEL: Record<SyncStatus, string> = {
  unconfigured: 'Cloud sync not set up',
  'signed-out': 'Not signed in to the cloud',
  connecting: 'Connecting…',
  syncing: 'Syncing…',
  synced: 'Synced',
  offline: 'Offline · changes saved locally',
  error: 'Sync error',
};

function StatusIcon({ status, size = 15 }: { status: SyncStatus; size?: number }) {
  if (status === 'synced') return <CloudCheck size={size} />;
  if (status === 'syncing' || status === 'connecting') return <RefreshCw size={size} className="spin" />;
  if (status === 'offline' || status === 'error' || status === 'unconfigured') return <CloudOff size={size} />;
  return <Cloud size={size} />;
}

/** Small status line for the sidebar. */
export function SyncIndicator() {
  const tr = useT();
  const status = useSync((s) => s.status);
  const lastSyncAt = useSync((s) => s.lastSyncAt);
  const conflicts = useData((s) => s.objects.filter((o) => o.syncConflictOf && !o.deletedAt).length);
  const open = useOpen();
  if (status === 'unconfigured' && !conflicts) return null;
  const label = conflicts ? tr(conflicts === 1 ? '{count} sync conflict' : '{count} sync conflicts', { count: conflicts }) : tr(LABEL[status]);
  // Hover to see when it last synced.
  const title = !conflicts && status === 'synced' && lastSyncAt ? `${label} · ${relativeTime(lastSyncAt, tr)}` : label;
  return (
    <button type="button" className={`sync-ind sync-${status}`} title={title} onClick={(e) => open('/settings', e)}>
      <StatusIcon status={status} size={14} />
      <span>{label}</span>
    </button>
  );
}

/** Settings section. */
export function CloudSyncSettings() {
  const tr = useT();
  const { status, user, error, lastSyncAt, skipped, signInPending, signInError } = useSync();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  // Phone app: Android's own Google sign-in failed, so offer the browser route.
  const [nativeFailed, setNativeFailed] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
    } catch (e: any) {
      const code = e?.code as string | undefined;
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return;
      if (code === 'orbit/native-google-failed') {
        setNativeFailed(true);
        const reason = String(e?.message ?? '');
        // Google refusing the app itself: its signing key or the OAuth consent screen isn't set up for it.
        if (/\[16\]|reauth failed|\[284\d\d\]|Developer console|\b10:/i.test(reason))
          setMsg(tr('Google doesn’t accept this app yet. Check that the app’s SHA-1 is registered in Firebase (Project settings → Your apps → Android), and that the Google sign-in consent screen is published or lists your account as a test user. Changes can take a few minutes. You can sign in through the browser meanwhile.'));
        else setMsg(tr('Google sign-in on this phone didn’t work ({reason}). You can sign in through the browser instead.', { reason }));
        return;
      }
      if (code === 'popup_failed_to_open') {
        setMsg(tr('The browser blocked the sign-in window. Allow pop-ups for this site and try again.'));
        return;
      }
      if (code === 'auth/operation-not-allowed' || code === 'auth/configuration-not-found')
        setMsg(tr('Google sign-in is not enabled for this Firebase project yet. Enable it in Firebase console → Authentication → Sign-in method → Google.'));
      else if (code === 'auth/unauthorized-domain')
        setMsg(tr('This app domain ({domain}) is not authorized in Firebase yet. Add it under Firebase console → Authentication → Settings → Authorized domains.', { domain: window.location.hostname || 'localhost' }));
      else setMsg(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection
      id="cloud-sync"
      icon={<Cloud size={18} />}
      tone="#3f9bd8"
      title={tr('Cloud sync')}
      summary={status === 'unconfigured' ? tr('Not set up') : user ? `${user.email ?? user.name ?? ''} · ${tr(LABEL[status])}` : tr(LABEL['signed-out'])}
    >
      {status === 'unconfigured' ? (
        <p className="muted small">{tr('Firebase isn’t configured. Copy .env.example to .env.local, fill in your Firebase web config and restart the dev server.')}</p>
      ) : !user ? (
        <>
          <p className="muted small">
            {tr('Sign in to sync notes, types, collections, pins and images across devices. Your data also stays in this browser for offline use.')}
          </p>
          <div className="btn-row">
            <button type="button" className="btn primary" disabled={busy} onClick={() => run(signInWithGoogle)}>
              <LogIn size={15} /> {tr('Sign in with Google')}
            </button>
            {isCapacitor() && nativeFailed && (
              <button type="button" className="btn" disabled={busy} onClick={() => run(signInThroughBrowser)}>
                {tr('Sign in through the browser')}
              </button>
            )}
            {/* Firebase's popup and redirect can't work inside the desktop or phone app. */}
            {!isNativeApp() && googleDirectAvailable && (
              <button type="button" className="btn-ghost" disabled={busy} onClick={() => run(signInWithFirebasePopup)} title={tr('Firebase\'s own popup. Use this if the main button doesn\'t work.')}>
                {tr('Other sign-in method')}
              </button>
            )}
          </div>
          {busy && isTauri() && (
            <p className="muted small">{tr('Finish signing in using your browser, then return to Orbit.')}</p>
          )}
          {signInPending && isCapacitor() && !signInError && (
            <p className="muted small">{tr('Finish signing in in your phone’s browser, then tap Open the Orbit app.')}</p>
          )}
          {signInError && <div className="banner warn">{tr(signInError)}</div>}
        </>
      ) : (
        <>
          <div className="sync-user">
            {user.photo && <img src={user.photo} alt="" referrerPolicy="no-referrer" />}
            <div>
              <div className="sync-user-name">{user.name ?? user.email}</div>
              <div className="muted small">{user.email}</div>
            </div>
          </div>
          <p className={`sync-line sync-${status}`}>
            <StatusIcon status={status} /> {tr(LABEL[status])}
            {lastSyncAt && status === 'synced' && <span className="muted"> · {relativeTime(lastSyncAt, tr)}</span>}
          </p>
          {error && status === 'error' && <div className="banner warn">{error}</div>}
          {skipped.length > 0 && (
            <p className="muted small">{tr('{count} image(s) are larger than 700 KB and stay on this device.', { count: skipped.length })}</p>
          )}
          <div className="btn-row">
            <button type="button" className="btn" disabled={busy} onClick={() => run(syncNow)}>
              <RefreshCw size={15} /> {tr('Sync now')}
            </button>
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => run(signOutOfCloud)}>
              <LogOut size={15} /> {tr('Sign out')}
            </button>
          </div>
          <p className="muted small">{tr('Signing out stops syncing. Notes already on this device stay here.')}</p>
        </>
      )}
      {msg && <div className="banner warn">{msg}</div>}
    </SettingsSection>
  );
}

export function SyncConflicts() {
  const tr = useT();
  const objects = useData((s) => s.objects);
  const conflicts = objects.filter((o) => o.syncConflictOf && !o.deletedAt);
  const open = useOpen();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = async (id: string, useCopy: boolean) => {
    if (useCopy && !(await askConfirm({ title: tr('Replace the current version with the recovered version?'), confirmLabel: tr('Replace'), danger: true }))) return;
    setBusy(true);
    setError(null);
    try {
      await resolveObjectConflict(id, useCopy);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!conflicts.length) return null;
  return (
    <SettingsSection
      id="sync-conflicts"
      icon={<AlertTriangle size={18} />}
      tone="#e0864a"
      title={tr('Sync conflicts')}
      summary={tr(conflicts.length === 1 ? '{count} sync conflict' : '{count} sync conflicts', { count: conflicts.length })}
      defaultOpen
    >
      <p className="muted small">{tr('Orbit kept both versions. Review them before choosing which version to use.')}</p>
      {conflicts.map((copy) => (
        <ConflictItem key={copy.id} copy={copy} current={objects.find((o) => o.id === copy.syncConflictOf)} busy={busy} choose={choose} />
      ))}
      {error && <div className="banner warn" role="alert">{error}</div>}
    </SettingsSection>
  );
}

/** One conflict: when each version was edited, how much differs, and the differing lines on request. */
function ConflictItem({ copy, current, busy, choose }: { copy: Obj; current?: Obj; busy: boolean; choose: (id: string, useCopy: boolean) => void }) {
  const tr = useT();
  const open = useOpen();
  const objects = useData((s) => s.objects);
  const [showDiff, setShowDiff] = useState(false);
  const live = current && !current.deletedAt ? current : undefined;
  // The kept copy has no date of its own; it is the same day as the note, so it gets the same localized title.
  const withDay = (o: Obj) => ({ ...o, dailyDate: o.dailyDate ?? current?.dailyDate ?? (copy.syncConflictOf?.startsWith('daily-') ? copy.syncConflictOf.slice(6) : null) });
  const lines = useMemo(() => {
    const titleOf = (id: string) => displayTitle(objects.find((o) => o.id === id), tr);
    // Compare the title too, as the first line, since a rename is a difference as well.
    const text = (o?: Obj) => (o ? [displayTitle(withDay(o), tr), docText(o.content, titleOf)].join('\n') : '');
    return diffLines(text(live), text(copy));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, copy, objects, tr]);
  const { removed, added } = diffCounts(lines);
  const same = removed === 0 && added === 0;
  return (
    <div className="conflict-item">
      <h4>{displayTitle(withDay(live ?? copy), tr)}</h4>
      <dl className="conflict-versions">
        <div>
          <dt>{tr('Current version')}</dt>
          <dd>{live ? tr('Edited {time}', { time: relativeTime(live.updatedAt, tr) }) : tr('Deleted')}</dd>
        </div>
        <div>
          <dt>{tr('Recovered version')}</dt>
          <dd>{tr('Edited {time}', { time: relativeTime(copy.updatedAt, tr) })}</dd>
        </div>
      </dl>
      {copy.syncConflictDeleted && <p className="muted small">{tr('This recovered version was moved to Trash.')}</p>}
      <p className="conflict-summary">
        {same
          ? tr('The text of both versions is the same; only formatting or details differ.')
          : tr('{removed} line(s) only in the current version, {added} line(s) only in the recovered version.', { removed, added })}
      </p>
      {!same && (
        <button type="button" className="btn" aria-expanded={showDiff} onClick={() => setShowDiff((v) => !v)}>
          {tr(showDiff ? 'Hide differences' : 'Compare differences')}
        </button>
      )}
      {showDiff && (
        <div className="conflict-diff" role="region" aria-label={tr('Differences')}>
          <div className="conflict-legend">
            <span className="is-removed">− {tr('Only in the current version')}</span>
            <span className="is-added">+ {tr('Only in the recovered version')}</span>
          </div>
          {diffHunks(lines).map((l, i) =>
            l === null ? (
              <div key={i} className="diff-gap">⋯</div>
            ) : (
              <div key={i} className={`diff-line is-${l.kind}`}>
                <span className="diff-mark" aria-hidden>{l.kind === 'removed' ? '−' : l.kind === 'added' ? '+' : ' '}</span>
                <span className="diff-text">{l.text || ' '}</span>
              </div>
            ),
          )}
        </div>
      )}
      <div className="btn-row">
        {live && (
          <button type="button" className="btn" onClick={(e) => open(objPath(live.id), e)}>{tr('Open current version')}</button>
        )}
        <button type="button" className="btn" onClick={(e) => open(objPath(copy.id), e)}>{tr('Open recovered version')}</button>
      </div>
      <div className="btn-row">
        <button type="button" className="btn" disabled={busy} onClick={() => choose(copy.id, false)}>
          {live ? tr('Keep current version') : tr('Keep deletion')}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => choose(copy.id, true)}>{tr('Use recovered version')}</button>
      </div>
    </div>
  );
}
