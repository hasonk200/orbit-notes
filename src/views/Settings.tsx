import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef, useState } from 'react';
import { askConfirm } from '../components/ConfirmDialog';
import { Archive, Database, Download, FolderOpen, Keyboard, Monitor, Moon, Palette, RotateCcw, Sun, Sunrise, Upload } from 'lucide-react';
import { MenuSelect } from '../components/MenuSelect';
import { SettingsSection } from '../components/SettingsSection';
import { flushAllDrafts } from '../db/drafts';
import { downloadBackup } from '../db/backup';
import { restoreBackup } from '../sync/restore';
import { useSync } from '../sync/state';
import { useWebDav } from '../sync/webdav';
import { backupToFolder, chooseBackupFolder, forgetBackupFolder, fsSupported, getBackupFolder } from '../db/fsSync';
import { pruneOrphans, reindexAll } from '../db/indexers';
import { db } from '../db/schema';
import { MAX_DAY_START_HOUR, relativeTime } from '../lib/dates';
import { isChinese, localizeError } from '../lib/i18n';
import { useData } from '../store/dataStore';
import { useT, useUI, type Theme } from '../store/uiStore';
import { AiAccessSettings } from '../components/AiAccessSettings';
import { CloudSyncSettings, SyncConflicts } from '../components/CloudSync';
import { WebDavSyncSettings } from '../components/WebDavSync';
import { AppInstallSettings } from '../components/AppInstall';

export function Settings() {
  const tr = useT();
  const { theme, setTheme, language, setLanguage } = useUI();
  const lastBackupAt = useData((s) => s.lastBackupAt);
  const objects = useData((s) => s.objects);
  const tasks = useData((s) => s.tasks);
  // Restoring while syncing merges with the cloud instead of replacing it, so the dialog says so.
  const cloudSyncOn = !!useSync((s) => s.user);
  const webDavOn = !!useWebDav((s) => s.config);
  const [folder, setFolder] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ section: 'backup' | 'data'; kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const storage = useLiveQuery(async () => {
    const blobs = await db.blobs.toArray();
    return { blobs: blobs.length, bytes: blobs.reduce((sum, b) => sum + b.size, 0) };
  }, [], { blobs: 0, bytes: 0 });
  const fileRef = useRef<HTMLInputElement>(null);

  const refreshFolder = async () => setFolder(((await getBackupFolder()) as any)?.name ?? null);
  useEffect(() => {
    void refreshFolder();
  }, []);

  const run = async (fn: () => Promise<string | void>, section: 'backup' | 'data' = 'backup') => {
    setBusy(true);
    setMsg(null);
    try {
      const text = await fn();
      if (text) setMsg({ section, kind: 'ok', text });
    } catch (e: any) {
      if (e?.name !== 'AbortError') setMsg({ section, kind: 'err', text: localizeError(e, tr) });
    } finally {
      setBusy(false);
    }
  };

  const feedback = msg && <div role={msg.kind === 'ok' ? 'status' : 'alert'} className={`banner ${msg.kind === 'ok' ? 'ok' : 'warn'}`}>{msg.text}</div>;

  const themes: [Theme, string, React.ReactNode][] = [
    ['light', tr('Light'), <Sun size={16} />],
    ['dark', tr('Dark'), <Moon size={16} />],
    ['system', tr('System'), <Monitor size={16} />],
  ];
  const liveObjects = new Set(objects.filter((o) => !o.deletedAt).map((o) => o.id));
  const dataLine = tr('{objects} objects · {tasks} tasks · {images} images ({size} MB)', {
      objects: liveObjects.size,
      tasks: tasks.filter((t) => t.text.trim() && liveObjects.has(t.objectId)).length,
      images: storage.blobs,
      size: (storage.bytes / 1024 / 1024).toFixed(1),
    });

  return (
    <div className="page">
      <header className="page-head">
        <h1>{tr('Settings')}</h1>
      </header>

      <SettingsSection
        id="appearance"
        icon={<Palette size={18} />}
        tone="#e0864a"
        title={tr('Appearance')}
        summary={`${themes.find(([t]) => t === theme)?.[1] ?? ''} · ${language === 'zh-Hant' ? '繁體中文' : language === 'zh-Hans' ? '简体中文' : 'English'}`}
      >
        <div className="segmented">
          {themes.map(([t, label, icon]) => (
            <button key={t} type="button" className={theme === t ? 'active' : ''} onClick={() => setTheme(t)}>
              {icon} {label}
            </button>
          ))}
        </div>
        <h4>{tr('Language')}</h4>
        <div className="segmented" role="group" aria-label={tr('Language')}>
          <button type="button" lang="en" className={language === 'en' ? 'active' : ''} aria-pressed={language === 'en'} onClick={() => setLanguage('en')}>
            English
          </button>
          <button type="button" lang="zh-Hant" className={language === 'zh-Hant' ? 'active' : ''} aria-pressed={language === 'zh-Hant'} onClick={() => setLanguage('zh-Hant')}>
            繁體中文
          </button>
          <button type="button" lang="zh-Hans" className={language === 'zh-Hans' ? 'active' : ''} aria-pressed={language === 'zh-Hans'} onClick={() => setLanguage('zh-Hans')}>
            简体中文
          </button>
        </div>
      </SettingsSection>

      <DayStartSettings />
      <AppInstallSettings />
      <CloudSyncSettings />
      <WebDavSyncSettings />
      <SyncConflicts />
      <AiAccessSettings />

      <SettingsSection
        id="backup"
        icon={<Archive size={18} />}
        tone="#e5b12e"
        title={tr('Backup & restore')}
        summary={`${tr('Last backup')}${isChinese(tr.language) ? '：' : ': '}${lastBackupAt ? relativeTime(lastBackupAt, tr) : tr('never')}${folder ? ' · ' + tr('Folder: {folder}', { folder }) : ''}`}
      >
        <p className="muted">
          {tr('Orbit stores your data in this browser (IndexedDB).')} {tr('Last backup')}{isChinese(tr.language) ? '：' : ': '}
          <strong>{lastBackupAt ? relativeTime(lastBackupAt, tr) : tr('never')}</strong>
        </p>
        <div className="btn-row">
          <button type="button" className="btn primary" disabled={busy} onClick={() => run(async () => (await downloadBackup(), tr('Backup downloaded.')))}>
            <Download size={16} /> {tr('Export .zip backup')}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => fileRef.current?.click()}>
            <Upload size={16} /> {tr('Import backup…')}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".zip,application/zip"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              const syncing = cloudSyncOn || webDavOn;
              const ok = syncing
                ? await askConfirm({
                    title: tr('Restore this backup while syncing?'),
                    message: tr('Sync is on, so this also reaches your other devices. Orbit merges instead of replacing: nothing in the cloud is deleted or overwritten. Notes that exist only in the cloud come back here, notes only in the backup are uploaded, and where a note differs the cloud version stays and the backup’s version is saved as a conflict copy for you to compare. Export a backup first if unsure.'),
                    items: [f.name],
                    confirmLabel: tr('Restore and merge'),
                  })
                : await askConfirm({ title: tr('Replace all data?'), message: tr('Importing replaces ALL current data with the backup. Export a backup first if unsure. Continue?'), items: [f.name], confirmLabel: tr('Import'), danger: true });
              if (!ok) return;
              void run(async () => {
                const r = await restoreBackup(f);
                return tr('Imported {objects} objects and {images} images.', { objects: r.objects, images: r.blobs });
              });
            }}
          />
        </div>

        <h4>{tr('Backup to a local folder')}</h4>
        {fsSupported() ? (
          <>
            <p className="muted small">
              {tr('Orbit writes a dated ZIP to your chosen folder once a day when permission is active. It keeps the latest 14 backups.')}
            </p>
            <div className="btn-row">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await chooseBackupFolder();
                    await refreshFolder();
                    const name = await backupToFolder(true);
                    return name ? tr('Saved {name}', { name }) : tr('Folder selected.');
                  })
                }
              >
                <FolderOpen size={16} /> {folder ? tr('Change folder') : tr('Choose folder')}
              </button>
              {folder && (
                <>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        const name = await backupToFolder(true);
                        return name ? tr('Saved {name} to “{folder}”.', { name, folder }) : tr('Permission to the folder was not granted.');
                      })
                    }
                  >
                    {tr('Back up now')}
                  </button>
                  <button type="button" className="btn-ghost" onClick={() => run(async () => (await forgetBackupFolder(), await refreshFolder(), tr('Folder forgotten.')))}>
                    {tr('Forget folder')}
                  </button>
                </>
              )}
            </div>
            {folder && <p className="small">{tr('Folder: {folder}', { folder })}</p>}
          </>
        ) : (
          <p className="muted small">{tr('Folder backup needs Chrome or Edge. Use .zip export in this browser.')}</p>
        )}
        {msg?.section === 'backup' && feedback}
      </SettingsSection>

      <SettingsSection id="data" icon={<Database size={18} />} tone="#5b7083" title={tr('Data')} summary={dataLine}>
        <p className="muted small">{dataLine}</p>
        <div className="btn-row">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await flushAllDrafts();
                await reindexAll();
                await pruneOrphans();
                return tr('Links, tasks and tags rebuilt.');
              }, 'data')
            }
          >
            <RotateCcw size={16} /> {tr('Rebuild indexes')}
          </button>
        </div>
        {msg?.section === 'data' && feedback}
      </SettingsSection>

      <SettingsSection id="shortcuts" icon={<Keyboard size={18} />} tone="#8b8a86" title={tr('Shortcuts')} summary={tr('Keyboard shortcuts for the computer')}>
        <ul className="shortcuts">
          <li><kbd>Ctrl</kbd> + <kbd>K</kbd> {tr('Search & commands')} · {tr('with text selected in a note: add a link')}</li>
          <li><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>D</kbd> {tr('Today’s note')}</li>
          <li><kbd>Ctrl</kbd> + <kbd>\</kbd> {tr('Toggle sidebar')}</li>
          <li><kbd>Alt</kbd> + {tr('click a link: open in split view')}</li>
          <li><kbd>/</kbd> {tr('commands (Callout, Toggle, Table, Outliner…)')} · <kbd>[[</kbd> {tr('link')} · <kbd>#</kbd> {tr('tag')} · <kbd>@</kbd> {tr('date')}</li>
          <li><kbd>Tab</kbd> / <kbd>Shift</kbd> + <kbd>Tab</kbd> {tr('nest bullet points')} · <kbd>Ctrl</kbd> + <kbd>.</kbd> {tr('collapse / expand bullet branch')}</li>
          <li><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>↑</kbd> / <kbd>↓</kbd> {tr('move bullet up / down')} · <kbd>Ctrl</kbd> + <kbd>↑</kbd> / <kbd>↓</kbd> {tr('fold / unfold')}</li>
          <li><kbd>Ctrl</kbd> + <kbd>]</kbd> / <kbd>[</kbd> {tr('zoom in / out')} · {tr('click a bullet: zoom in')}</li>
        </ul>
      </SettingsSection>
    </div>
  );
}

/** "Day starts at": for people who stay up past midnight, the early hours can still count as the day before. */
function DayStartSettings() {
  const tr = useT();
  const hour = useUI((s) => s.dayStartHour);
  const setHour = useUI((s) => s.setDayStartHour);
  const label = (h: number) => (h === 0 ? tr('Midnight (default)') : `${h}:00`);
  const options = Array.from({ length: MAX_DAY_START_HOUR + 1 }, (_, h) => ({ value: String(h), label: label(h) }));
  return (
    <SettingsSection
      id="day-start"
      icon={<Sunrise size={18} />}
      tone="#4bb3a8"
      title={tr('Day starts at')}
      summary={hour === 0 ? tr('Midnight') : tr('{time} · earlier hours count as the day before', { time: `${hour}:00` })}
    >
      <p className="muted small">
        {tr('Before this time Orbit still treats it as the previous day: “today”, today’s to-dos, routine check-offs and today’s diary. Useful if you often work past midnight. Saved on this device only.')}
      </p>
      <MenuSelect look="field" label={tr('Day starts at')} value={String(hour)} options={options} onChange={(v) => setHour(Number(v))} />
    </SettingsSection>
  );
}
