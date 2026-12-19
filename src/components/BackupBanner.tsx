import { useT } from '../store/uiStore';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { useData } from '../store/dataStore';
import { showToast } from './Toast';
import { localizeError } from '../lib/i18n';
import { downloadBackup } from '../db/backup';
import { backupToFolder, getBackupFolder } from '../db/fsSync';

const DAY = 24 * 3600 * 1000;
const WEEK = 7 * DAY;
const SNOOZE_KEY = 'orbit-backup-snooze-until';

function snoozedUntil() {
  try {
    return Number(localStorage.getItem(SNOOZE_KEY)) || 0;
  } catch {
    return 0;
  }
}

export function BackupBanner() {
  const tr = useT();
  const last = useData((s) => s.lastBackupAt);
  const ready = useData((s) => s.ready);
  const count = useData((s) => s.objects.filter((o) => !o.deletedAt && o.typeId !== 'daily').length + s.objects.filter((o) => o.typeId === 'daily').length);
  const [hasFolder, setHasFolder] = useState(false);
  const bannerRef = useRef<HTMLDivElement>(null);
  const [dismissed, setDismissed] = useState(() => {
    if (snoozedUntil() > Date.now()) return true;
    try {
      return sessionStorage.getItem('orbit-backup-dismissed') === '1';
    } catch {
      return false;
    }
  });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getBackupFolder().then((h) => setHasFolder(!!h));
  }, [last]);

  const due = ready && count >= 3 && (!last || Date.now() - last > WEEK);

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!due || dismissed || !bannerRef.current) {
      root.style.removeProperty('--backup-banner-h');
      return;
    }
    const el = bannerRef.current;
    const syncHeight = () => root.style.setProperty('--backup-banner-h', `${el.offsetHeight + 10}px`);
    syncHeight();
    if (typeof ResizeObserver === 'undefined') return () => root.style.removeProperty('--backup-banner-h');
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty('--backup-banner-h');
    };
  }, [due, dismissed]);

  if (!due || dismissed) return null;

  const backup = async (folder: boolean) => {
    setBusy(true);
    try {
      if (!folder) await downloadBackup();
      else if (!(await backupToFolder(true))) showToast({ message: tr('Permission to the folder was not granted.') });
    } catch (error) {
      showToast({ message: localizeError(error, tr) });
    } finally {
      setBusy(false);
    }
  };

  const dismiss = () => {
    setDismissed(true);
    try {
      sessionStorage.setItem('orbit-backup-dismissed', '1');
    } catch {
      /* ignore */
    }
  };

  // Hide the reminder for three days, remembered across restarts (the ✕ only hides it until the app reopens).
  const snooze = () => {
    setDismissed(true);
    try {
      localStorage.setItem(SNOOZE_KEY, String(Date.now() + 3 * DAY));
    } catch {
      /* ignore */
    }
  };

  return (
    <div ref={bannerRef} className="backup-banner" role="status">
      <ShieldCheck size={16} />
      <span>{last ? tr('Your last backup is over a week old.') : tr('You haven’t backed up your notes yet.')}</span>
      {hasFolder && (
        <button
          type="button"
          className="btn small primary"
          disabled={busy}
          onClick={() => void backup(true)}
        >
          {tr('Back up to folder')}
        </button>
      )}
      <button
        type="button"
        className={`btn small${hasFolder ? '' : ' primary'}`}
        disabled={busy}
        onClick={() => void backup(false)}
      >
        {tr('Export .zip')}
      </button>
      <button type="button" className="btn-ghost small" onClick={snooze}>
        {tr('Hide for 3 days')}
      </button>
      <button type="button" className="icon-btn tiny" onClick={dismiss} title={tr('Remind me later')}>
        <X size={14} />
      </button>
    </div>
  );
}
