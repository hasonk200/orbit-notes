import { importBackupZip } from '../db/backup';
import { firebaseConfigured } from './config';
import { pauseWebDav } from './webdav';

/**
 * Restore a backup ZIP on this device with cloud and WebDAV sync held still meanwhile.
 * When syncing resumes, differences are merged (see importBackupZip): nothing in the cloud is deleted
 * or overwritten, and the backup's version of a note that changed since is kept as a conflict copy.
 */
export async function restoreBackup(file: Blob) {
  const resumeCloud = firebaseConfigured ? (await import('./engine')).pauseSync() : () => {};
  const resumeWebDav = await pauseWebDav();
  try {
    return await importBackupZip(file);
  } finally {
    resumeCloud();
    resumeWebDav();
  }
}
