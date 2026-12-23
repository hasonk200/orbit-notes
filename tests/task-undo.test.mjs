// Deleting a to-do shows "Undo" for a few seconds; Undo must put it back where it was.
// Runs the real delete / undo on a fake IndexedDB.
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
const { saveObject, createTask, deleteTask, undoDeleteTask } = await vite.ssrLoadModule('/src/db/indexers.ts');
const { localReferenceOptions } = await vite.ssrLoadModule('/src/db/markdownReferences.ts');
const { markdownToBlocks } = await vite.ssrLoadModule('/src/lib/markdown.ts');
const { extractLinkIds, restoreTaskInDoc } = await vite.ssrLoadModule('/src/lib/content.ts');

const text = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });
const todo = (id, t) => ({ type: 'taskItem', attrs: { checked: false, taskId: id, status: 'open' }, content: [text(t)] });
const doc = (...content) => ({ type: 'doc', content });

const NOTE = doc(text('Shopping'), { type: 'taskList', content: [todo('t1', 'milk'), todo('t2', 'eggs'), todo('t3', 'bread')] }, text('After the list'));

beforeEach(async () => {
  await Promise.all([db.objects, db.tasks, db.links, db.types].map((t) => t.clear()));
  await db.objects.put({ id: 'n', typeId: 'page', title: 'n', props: {}, content: { type: 'doc', content: [] }, tags: [], createdAt: 1, updatedAt: 1 });
  await saveObject('n', { content: NOTE }); // also indexes the to-dos
});

const content = async () => (await db.objects.get('n')).content;
const taskIds = async () => (await db.tasks.where('objectId').equals('n').toArray()).map((t) => t.id).sort();

test('deleting a to-do removes it from the note and from the to-do list', async () => {
  assert.deepEqual(await taskIds(), ['t1', 't2', 't3']);
  const deleted = await deleteTask('t2');
  assert.ok(deleted);
  assert.deepEqual(await taskIds(), ['t1', 't3']);
  assert.ok(!JSON.stringify(await content()).includes('eggs'));
});

test('undo puts the to-do back in its old place, with the same id', async () => {
  const deleted = await deleteTask('t2');
  assert.equal(await undoDeleteTask(deleted), true);
  assert.deepEqual(await content(), NOTE);
  assert.deepEqual(await taskIds(), ['t1', 't2', 't3']);
});

test('undo after the note changed keeps the change and adds the to-do back at the end', async () => {
  const deleted = await deleteTask('t2');
  await saveObject('n', (cur) => ({ content: { ...cur.content, content: [...cur.content.content, text('typed later')] } }));
  assert.equal(await undoDeleteTask(deleted), true);
  const after = await content();
  assert.ok(JSON.stringify(after).includes('typed later'));
  assert.deepEqual(after.content.at(-1), { type: 'taskList', content: [todo('t2', 'eggs')] });
  assert.deepEqual(await taskIds(), ['t1', 't2', 't3']);
});

test('pressing undo twice does not add the to-do twice', async () => {
  const deleted = await deleteTask('t2');
  assert.equal(await undoDeleteTask(deleted), true);
  assert.equal(await undoDeleteTask(deleted), false);
  assert.equal(JSON.stringify(await content()).split('eggs').length - 1, 1);
});

test('a deleted tagged line cannot be put back once the note changed', () => {
  const tag = { type: 'taskTag', attrs: { taskId: 'x' } };
  const before = doc({ type: 'paragraph', content: [{ type: 'text', text: 'call Sam ' }, tag] });
  const afterDelete = doc(text('call Sam '));
  const changed = doc(text('call Sam today'));
  assert.equal(restoreTaskInDoc(changed, before, afterDelete, 'x'), null);
  assert.deepEqual(restoreTaskInDoc(afterDelete, before, afterDelete, 'x'), before);
});

test('owner quick-add and local Markdown import share the active local resolver, including own private notes', async () => {
  const base = { typeId:'page', title:'Fixture', props:{}, content:doc(text('Fixture')), tags:[], createdAt:1, updatedAt:1 };
  await db.objects.bulkPut([{ ...base, id:'local-private',private:true },{ ...base,id:'local-trash',deletedAt:123 }]);
  const source = '[[local-private]] [[local-trash]] [[missing]] #支出';
  const parsed = doc(...markdownToBlocks(source, await localReferenceOptions(source)));
  assert.deepEqual(extractLinkIds(parsed), ['local-private']);
  assert.ok(await createTask({text: source,targetObjectId:'n'}));
  assert.deepEqual(extractLinkIds(await content()), ['local-private']);
  assert.ok(JSON.stringify(await content()).includes('[[local-trash]] [[missing]]'));
  assert.deepEqual((await db.links.where('fromId').equals('n').toArray()).map(l=>l.toId), ['local-private']);
});
