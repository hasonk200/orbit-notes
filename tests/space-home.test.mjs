import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false, appType: 'custom',
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
const { openAndRefreshHome } = await vite.ssrLoadModule('/src/lib/spaceHome.ts');
const { registerDraft } = await vite.ssrLoadModule('/src/db/drafts.ts');
const { db } = await vite.ssrLoadModule('/src/db/schema.ts');
const { useData } = await vite.ssrLoadModule('/src/store/dataStore.ts');
const { useUI } = await vite.ssrLoadModule('/src/store/uiStore.ts');
const priorNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
after(async () => {
  if (priorNavigator) Object.defineProperty(globalThis, 'navigator', priorNavigator);
  else delete globalThis.navigator;
  db.close();
  await vite.close();
});

const note = {
  id: 'home-test', title: 'Before', typeId: 'page', createdAt: 1, updatedAt: 1,
  props: {}, tags: [], content: { type: 'doc', content: [{ type: 'paragraph' }] },
};

test('the logo saves open drafts before navigation and reads fresh IndexedDB data even offline', async (t) => {
  await db.objects.put(note);
  useData.setState({ objects: [] });
  useUI.setState({ space: 'ai' });
  let flushed = false;
  t.after(registerDraft(note.id, async () => {
    await db.objects.update(note.id, { title: 'Just saved' });
    flushed = true;
  }));
  const result = await openAndRefreshHome(() => {
    assert.equal(flushed, true);
    return true;
  });
  assert.equal(result, 'refreshed');
  assert.equal(useUI.getState().space, 'ai');
  assert.equal(useData.getState().objects.find((item) => item.id === note.id)?.title, 'Just saved');
});

test('a failed draft save stops Home navigation and refresh', async (t) => {
  t.after(registerDraft(note.id, async () => { throw new Error('Storage unavailable'); }));
  let opened = false;
  assert.equal(await openAndRefreshHome(() => { opened = true; return true; }), 'unsaved');
  assert.equal(opened, false);
});

test('a cancelled navigation does not publish a local-data refresh', async () => {
  await db.objects.update(note.id, { title: 'Changed' });
  useData.setState({ objects: [] });
  assert.equal(await openAndRefreshHome(() => false), 'cancelled');
  assert.deepEqual(useData.getState().objects, []);
});
