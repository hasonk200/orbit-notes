// Restoring a backup on a device that syncs must not delete or overwrite anything in the cloud.
// Runs the real backup import on a fake IndexedDB, then a sync pass against an in-memory "cloud"
// that uses the same three-way decision as Firebase and WebDAV sync (chooseObjectSync).
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  appType: 'custom',
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
after(() => vite.close());

const { db } = await vite.ssrLoadModule('/src/db/schema.ts');
const { buildBackupZip, importBackupZip } = await vite.ssrLoadModule('/src/db/backup.ts');
const { chooseObjectSync, DELETED_OBJECT, objectFingerprint } = await vite.ssrLoadModule('/src/sync/objectVersions.ts');
const { planRecord } = await vite.ssrLoadModule('/src/sync/webdavPlan.ts');

const ACCOUNT = 'user-1';

const note = (id, text, updatedAt) => ({
  id,
  typeId: 'page',
  title: id,
  props: {},
  content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
  tags: [],
  createdAt: 1,
  updatedAt,
});

async function wipe() {
  await Promise.all([db.objects, db.objectSyncBases, db.meta, db.tasks, db.links, db.types, db.collections, db.blobs].map((t) => t.clear()));
}

/** This device and the cloud fully in sync: every note has a base equal on both sides. */
async function syncedDevice(cloud) {
  await wipe();
  for (const [id, obj] of cloud) {
    await db.objects.put(obj);
    const h = await objectFingerprint(obj);
    await db.objectSyncBases.put({ account: ACCOUNT, objectId: id, local: h, cloud: h });
  }
}

/** One sync pass over every note id, applied to the in-memory cloud the way syncObject does. */
async function syncPass(cloud, bases) {
  const local = new Map((await db.objects.toArray()).map((o) => [o.id, o]));
  const ids = new Set([...local.keys(), ...cloud.keys(), ...bases.keys()]);
  const actions = {};
  for (const id of ids) {
    const mine = local.get(id) ?? null;
    const theirs = cloud.get(id);
    const localHash = await objectFingerprint(mine);
    const cloudHash = theirs === 'deleted' ? DELETED_OBJECT : await objectFingerprint(theirs ?? null);
    const action = chooseObjectSync(localHash, cloudHash, bases.get(id));
    actions[id] = action;
    if (action === 'upload') cloud.set(id, mine ?? 'deleted');
    if (action === 'conflict' && mine) cloud.set(`conflict-${id}`, { ...mine, id: `conflict-${id}`, syncConflictOf: id });
  }
  return actions;
}

const basesNow = async () => new Map((await db.objectSyncBases.where('account').equals(ACCOUNT).toArray()).map((b) => [b.objectId, b]));

let backup;
beforeEach(async () => {
  // Last week's backup: only note A, in its old wording.
  await wipe();
  await db.objects.put(note('a', 'old text', 100));
  backup = await buildBackupZip();
});

test('before the fix: keeping the old sync record after a restore deletes and overwrites cloud notes', async () => {
  const cloud = new Map([['a', note('a', 'new text', 200)], ['b', note('b', 'written later', 300)]]);
  await syncedDevice(cloud);
  const kept = await basesNow(); // what the device still believed it had agreed with the cloud
  await importBackupZip(backup);
  const actions = await syncPass(cloud, kept);
  assert.equal(actions.b, 'upload');
  assert.equal(cloud.get('b'), 'deleted', 'B was tombstoned on every device');
  assert.equal(actions.a, 'upload');
  assert.equal(cloud.get('a').content.content[0].content[0].text, 'old text', 'A was rolled back on every device');
});

test('a restore clears the sync record, so the next sync merges: nothing in the cloud is deleted or overwritten', async () => {
  const cloud = new Map([['a', note('a', 'new text', 200)], ['b', note('b', 'written later', 300)]]);
  await syncedDevice(cloud);
  await db.objectSyncBases.put({ account: 'webdav:other', objectId: 'a', local: 'x', cloud: 'x' });
  await importBackupZip(backup);
  assert.equal(await db.objectSyncBases.count(), 0, 'every account’s sync record is cleared');

  const actions = await syncPass(cloud, await basesNow());
  assert.equal(actions.b, 'download', 'B, only in the cloud, comes back');
  assert.notEqual(cloud.get('b'), 'deleted');
  assert.equal(actions.a, 'conflict');
  assert.equal(cloud.get('a').content.content[0].content[0].text, 'new text', 'the newer cloud version of A stays');
  assert.equal(cloud.get('conflict-a').content.content[0].content[0].text, 'old text', 'the backup’s A is kept as a conflict copy');
});

test('a note only in the backup is uploaded, and an unchanged note is left alone', async () => {
  const cloud = new Map([['a', note('a', 'old text', 100)]]);
  await syncedDevice(new Map());
  await db.objects.put(note('c', 'local only', 50));
  await db.objects.put(note('a', 'old text', 100));
  const backupWithC = await buildBackupZip();
  await syncedDevice(cloud);
  await importBackupZip(backupWithC);
  const actions = await syncPass(cloud, await basesNow());
  assert.equal(actions.a, 'same');
  assert.equal(actions.c, 'upload');
  assert.equal(cloud.get('c').id, 'c');
});

test('the WebDAV account stays connected after a restore, and its record of the last sync is dropped', async () => {
  await syncedDevice(new Map());
  await db.meta.bulkPut([
    { key: 'webdavConfig', value: { server: 'https://dav.example.com/dav/', user: 'me', password: 'pw', folder: 'Orbit' } },
    { key: 'webdavBase', value: { 'types/t1': 500 } },
  ]);
  await importBackupZip(backup);
  assert.equal((await db.meta.get('webdavConfig'))?.value.user, 'me');
  assert.equal(await db.meta.get('webdavBase'), undefined);
  // Without that record, a type missing from the backup is downloaded again instead of deleted remotely.
  assert.equal(planRecord(null, { ts: 500, json: '{}' }, undefined), 'download');
  assert.equal(planRecord(null, { ts: 500, json: '{}' }, 500), 'upload-tombstone');
});
