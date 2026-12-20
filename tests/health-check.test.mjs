import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { createServer } from 'vite';
import JSZip from 'jszip';

const vite = await createServer({
  configFile: false, appType: 'custom',
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
const load = (name) => vite.ssrLoadModule('/src/' + name + '.ts');
const { db } = await load('db/schema');
const { registerDraft, flushAllDrafts } = await load('db/drafts');
const { buildBackupZip, readBackupZip, importBackupZip } = await load('db/backup');
const { createTask, saveObject, updateTask, softDelete, restoreObject, emptyTrash, deletePermanently, resolveObjectConflict } = await load('db/indexers');
const { createRoutine, toggleRoutine, updateRoutine, routineMetaKey } = await load('lib/routines');
const { togglePinned } = await load('store/dataStore');
const { parseQuickDate } = await load('lib/dates');
const { docText } = await load('lib/content');
const note = (id, title = id) => ({
  id, title, typeId: 'page', props: {}, tags: [], createdAt: 100, updatedAt: 101,
  content: { type: 'doc', content: [{ type: 'paragraph' }] },
});
after(async () => {
  db.close();
  await vite.close();
});
beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
  await db.objects.bulkPut([note('a'), note('b'), note('c')]);
});

test('rapid task creation appends to the latest note without losing parallel tasks', async () => {
  const ids = await Promise.all(['First', '第二項', 'Third'].map((text) => createTask({ targetObjectId: 'a', text })));
  const tasks = await db.tasks.where('objectId').equals('a').toArray();
  assert.deepEqual(new Set(tasks.map((t) => t.id)), new Set(ids));
  assert.equal(tasks.length, 3);
  assert.match(docText((await db.objects.get('a')).content), /第二項/);
});

test('external task actions wait for pending editor text and do not append to Trash', async (t) => {
  const id = await createTask({ targetObjectId: 'a', text: 'Finish' });
  const draft = (await db.objects.get('a')).content;
  draft.content.unshift({ type: 'paragraph', content: [{ type: 'text', text: 'Unsaved' }] });
  let pending = true;
  t.after(registerDraft('a', async () => {
    if (!pending) return;
    pending = false;
    await saveObject('a', { content: draft });
  }));
  await updateTask(id, { checked: true });
  await flushAllDrafts();
  assert.equal((await db.tasks.get(id)).done, true);
  assert.match(docText((await db.objects.get('a')).content), /Unsaved/);
  await softDelete('a');
  assert.equal(await createTask({ targetObjectId: 'a', text: 'Hidden' }), null);
});

test('backup captures the latest draft, not just the last debounced save', async (t) => {
  t.after(registerDraft('a', async () => saveObject('a', { title: 'Last keystroke' })));
  const backup = await readBackupZip(await buildBackupZip());
  assert.equal(backup.objects.find((o) => o.id === 'a').title, 'Last keystroke');
});

test('a failed draft blocks exports and reloads instead of silently continuing', async (t) => {
  t.after(registerDraft('a', async () => { throw new Error('Not saved'); }));
  await assert.rejects(flushAllDrafts());
  await assert.rejects(buildBackupZip());
});

test('a missing referenced attachment cannot produce an unrestorable “successful” ZIP', async () => {
  await saveObject('a', { cover: 'missing-cover' });
  await assert.rejects(buildBackupZip(), /missing referenced image/);
});

test('malformed note dates and pinned lists cannot replace a working database', async () => {
  for (const invalid of [{ objects: [{ ...note('x'), createdAt: 'invalid' }] }, { meta: [{ key: 'pinned', value: 3 }] }]) {
    const zip = new JSZip();
    zip.file('data.json', JSON.stringify({ app: 'orbit', objects: [note('x')], ...invalid }));
    await assert.rejects(importBackupZip(new Blob([await zip.generateAsync({ type: 'uint8array' })])));
    assert.equal(await db.objects.count(), 3);
  }
});

test('emptying Trash removes only the confirmed rows that are still in Trash', async () => {
  await softDelete('a');
  await softDelete('b');
  const confirmed = await db.objects.bulkGet(['a', 'b']);
  await restoreObject('a');
  await softDelete('c');
  assert.equal(await emptyTrash(confirmed), 1);
  assert.ok(await db.objects.get('a'));
  assert.equal(await db.objects.get('b'), undefined);
  assert.ok((await db.objects.get('c')).deletedAt);
});

test('a stale permanent-delete confirmation cannot delete a restored or re-trashed note', async () => {
  await softDelete('a');
  const { deletedAt } = await db.objects.get('a');
  await restoreObject('a');
  await deletePermanently('a', deletedAt);
  assert.ok(await db.objects.get('a'));
  await saveObject('a', { deletedAt: deletedAt + 10 });
  await deletePermanently('a', deletedAt);
  assert.ok(await db.objects.get('a'));
});

test('accepting a recovered version preserves a newer privacy lock', async () => {
  await saveObject('a', { private: true });
  await db.objects.put({ ...note('copy', 'Recovered'), syncConflictOf: 'a' });
  await resolveObjectConflict('copy', true);
  const restored = await db.objects.get('a');
  assert.equal(restored.title, 'Recovered');
  assert.equal(restored.private, true);
});

test('two quick pin actions preserve both notes', async () => {
  await Promise.all([togglePinned('a'), togglePinned('b')]);
  assert.deepEqual(new Set((await db.meta.get('pinned')).value), new Set(['a', 'b']));
});

test('a routine edit and adjacent night check-offs keep all three changes', async () => {
  const { id } = await createRoutine({ title: 'Run', cadence: 'daily' });
  await Promise.all([toggleRoutine(id, '2026-11-01'), toggleRoutine(id, '2026-11-02'), updateRoutine(id, { private: true })]);
  const { value } = await db.meta.get(routineMetaKey(id));
  assert.deepEqual(Object.keys(value.completions).sort(), ['2026-11-01', '2026-11-02']);
  assert.equal(value.private, true);
});

test('out-of-range quick dates stay plain text rather than crashing the command palette', () => {
  assert.equal(parseQuickDate('+99999999999999999999'), null);
  assert.equal(parseQuickDate('0026-01-01'), null);
  assert.equal(parseQuickDate('2028年2月29日'), '2028-02-29');
});

test('a draft attachment survives clearing unrelated Trash', async (t) => {
  await db.blobs.put({ id: 'photo', mimeType: 'image/png', createdAt: 10, data: new Blob(['photo']), size: 5 });
  t.after(registerDraft('a', async () => saveObject('a', { cover: 'photo' })));
  await softDelete('b');
  await emptyTrash([await db.objects.get('b')]);
  assert.ok(await db.blobs.get('photo'));
});

test('folder rotation touches only dated Orbit backups, never user-renamed archives', async () => {
  const { expiredBackups } = await load('db/fsSync');
  const { backupFileName } = await load('db/backup');
  const days = Array.from({ length: 16 }, (_, i) => backupFileName(new Date(2026, 11, i + 1)));
  assert.deepEqual(expiredBackups(['orbit-backup-2022-archive.zip', 'other.zip', ...days]), [days[1], days[0]]);
});

test('Chinese personal matches stay visible after 13 higher-ranked AI notes', async () => {
  const { buildNoteSearch, scopedResults } = await load('lib/search');
  const ai = Array.from({ length: 13 }, (_, i) => ({ id: 'ai' + i, title: '明信片', body: '', tags: '', props: '', space: 'ai' }));
  const docs = [...ai, { id: 'me', title: '旅行清單', body: '明信片寄回香港', tags: '', props: '' }];
  const objects = new Map(docs.map((doc) => [doc.id, doc]));
  const results = buildNoteSearch(docs)('明信片', Infinity);
  const mine = scopedResults(results, objects, 'me');
  assert.deepEqual(mine.visible.map((r) => r.id), ['me']);
  assert.equal(mine.elsewhere, 13);
  assert.equal(scopedResults(results, objects, 'ai').elsewhere, 1);
  assert.equal(scopedResults(results, objects, 'all').visible.length, 12);
});

test('offline refresh is truthful, and failed draft writes prevent an update reload', async (t) => {
  const { refreshOrbit } = await load('mobile/refresh');
  const { usePwa, reloadForUpdate } = await load('lib/pwa');
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousWindow = globalThis.window;
  let reloads = 0;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
  globalThis.window = { location: { reload: () => { reloads++; } } };
  t.after(() => {
    usePwa.setState({ updateReady: false });
    if (prior) Object.defineProperty(globalThis, 'navigator', prior);
    else delete globalThis.navigator;
    if (previousWindow) globalThis.window = previousWindow;
    else delete globalThis.window;
  });
  assert.equal(await refreshOrbit(), 'offline');
  usePwa.setState({ updateReady: true });
  const unregister = registerDraft('a', async () => { throw new Error('Out of space'); });
  t.after(unregister);
  assert.equal(await refreshOrbit(), 'unsaved');
  await assert.rejects(reloadForUpdate(), /save all edits/);
  assert.equal(reloads, 0);
  unregister();
  assert.equal(await refreshOrbit(), 'updating');
  assert.equal(reloads, 1);
});

test('sync recreates a reset WebDAV file without losing local data or overwriting a corrupt copy', async (t) => {
  const { connectWebDav, disconnectWebDav, syncWebDav } = await load('sync/webdav');
  const oldWindow = globalThis.window;
  let file = null;
  // No network traffic. Simulate the WebDAV transport using only this synthetic data file.
  globalThis.window = {
    clearInterval() {}, clearTimeout() {}, setInterval() {}, setTimeout() {},
    async fetch(_url, options) {
      if (options.method === 'MKCOL') return new Response('', { status: 201 });
      if (options.method === 'PUT') file = options.body;
      return new Response(file ?? '', { status: file === null ? 404 : 200 });
    },
  };
  t.after(async () => {
    await disconnectWebDav();
    if (oldWindow) globalThis.window = oldWindow;
    else delete globalThis.window;
  });
  await connectWebDav({ server: 'https://dav.example.test', user: 'test', password: 'test', folder: 'Orbit' });
  assert.ok(JSON.parse(file).records['objects/a']);
  file = null;
  await syncWebDav();
  assert.equal(await db.objects.count(), 3);
  assert.ok(JSON.parse(file).records['objects/a']);
  file = '';
  await assert.rejects(syncWebDav());
  assert.equal(file, '');
  assert.equal(await db.objects.count(), 3);
});

test('empty Trash only deletes the confirmed workspace, even if a trashed note was moved', async () => {
  for (const id of ['a', 'b', 'c']) await softDelete(id);
  const [a,b,c] = await db.objects.bulkGet(['a', 'b', 'c']);
  await db.objects.update('a', { space: 'ai' });
  await db.objects.update('c', { space: 'ai' });
  assert.equal(await deletePermanently(a.id, a.deletedAt, 'me'), 0);
  assert.equal(await emptyTrash([a, b].map(({id, deletedAt}) => ({ id, deletedAt, expectedSpace: 'me' }))), 1);
  assert.equal((await db.objects.get('a')).space, 'ai');
  assert.equal(await db.objects.get('b'), undefined);
  assert.ok((await db.objects.get('c')).deletedAt);
  assert.equal(await deletePermanently(c.id, c.deletedAt, 'ai'), 1);
});

test('next 7 days uses local dates, excludes a full week away and separates all overdue tasks', async () => {
  const { agendaGroups } = await load('lib/agenda');
  const { calendarProjectScope } = await load('lib/calendarBlock');
  const objects = [note('a'), { ...note('p'), typeId:'project' }, { ...note('q'), typeId:'project' }, { ...note('gone'), deletedAt: 1 }];
  const map = new Map(objects.map((o) => [o.id, o]));
  const mk = (id, due, extra = {}) => ({ id, text: id, objectId:'a', due, ...extra });
  const overdue = Array.from({length: 15}, (_, i) => mk('old'+i, '2026-12-27'));
  const rows = [...overdue, mk('today','2026-12-28'), mk('tomorrow','2026-12-29'),
    mk('last','2027-01-03'), mk('tooLate','2027-01-04'), mk('closed','2026-12-29',{done:true}),
    mk('blank','2026-12-29',{text:'  '}), mk('deleted','2026-12-30',{objectId:'gone'}),
    mk('otherProject','2026-12-31',{contextId:'q'}), mk('missing',null)];
  const scope = calendarProjectScope('p', objects, [{fromId:'a',toId:'p'}]);
  const res = agendaGroups(rows, map, '2026-12-28', scope);
  assert.deepEqual(res.next.map(t=>t.id), ['today','tomorrow','last']);
  assert.equal(res.overdue.length, 15);
  assert.equal(agendaGroups(rows, map, '2026-12-28').next.length,4);
});

test('paginating ranked search keeps its order and full count in either workspace', async () => {
  const { scopedResults } = await load('lib/search');
  const hits = Array.from({length: 31}, (_, i) => ({id: 'n'+i}));
  const objects = new Map(hits.map((h,i)=>[h.id, {space:i%3===2?'ai':'me'}]));
  const first = scopedResults(hits, objects, 'me',12), second = scopedResults(hits, objects,'me',24);
  assert.equal(first.matches,21); assert.equal(first.elsewhere,10);
  assert.deepEqual(first.visible, second.visible.slice(0,12));
  assert.deepEqual(second.visible,hits.filter((_,i)=>i%3!==2));
  assert.equal(scopedResults(hits, objects, 'all',24).matches,31);
});

test('opening the diary with an active project does not create unrelated notes; workspace choices are independent', async (t) => {
  const { useUI } = await load('store/uiStore');
  const { prepareDiaryNavigation } = await load('db/indexers');
  const original = useUI.getState();
  t.after(() => useUI.setState({ space: original.space, calendarProjects: original.calendarProjects }));
  useUI.setState({ space: 'me' });
  useUI.getState().setCalendarProject('me','p');
  await prepareDiaryNavigation('2026-12-20');
  assert.equal(await db.objects.get('daily-2026-12-20'), undefined);
  useUI.setState({ space: 'ai' });
  assert.equal(useUI.getState().calendarProjects.ai,'');
  await prepareDiaryNavigation('2026-12-20');
  assert.ok(await db.objects.get('ai-log-2026-12-20'));
  assert.equal(useUI.getState().calendarProjects.me,'p');
  useUI.getState().setCalendarProject('me','');
  useUI.setState({ space: 'me' });
  await prepareDiaryNavigation('2026-12-20');
  assert.ok(await db.objects.get('daily-2026-12-20'));
});
