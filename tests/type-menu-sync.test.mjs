import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({ configFile: false, appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
after(() => vite.close());
const { typesForSpace } = await vite.ssrLoadModule('/src/lib/spaces.ts');
const { typeLabel } = await vite.ssrLoadModule('/src/lib/typeLabels.ts');
const { translators } = await vite.ssrLoadModule('/src/lib/i18n.ts');
const { suggestRender, useSuggest } = await vite.ssrLoadModule('/src/editor/suggestStore.ts');

test('the type menu projects every visible registry entry in persisted order, with live names in any language', () => {
  const types = ['page', 'daily', 'person', 'project', 'ai-log', 'book', 'meeting', 'idea', 'tag-my-app', 'tag-pages'].map((id, order) => ({
    id, order, builtin: false, icon: '✨', properties: [], name: ({ 'tag-pages': 'Pages', 'tag-my-app': 'My app' })[id] ?? id, ...(id === 'ai-log' ? { space: 'ai' } : {}),
  }));
  const ids = (rows) => rows.map((r) => r.id);
  assert.deepEqual(ids(typesForSpace(types, [], 'me')), ids(types).filter((id) => id !== 'ai-log'));
  assert.deepEqual(ids(typesForSpace(types, [
    { typeId: 'person', space: 'ai', deletedAt: 99 }, { typeId: 'tag-pages', space: 'ai' },
  ], 'ai')), ['page', 'ai-log', 'tag-pages']);
  // After reordering, removing, adding and renaming, no stale list or translated custom name survives.
  const next = [ { ...types[9], name: '報告', icon: '📝' }, ...types.slice(0, 8), { ...types[8], id: 'later', name: 'Later' } ];
  for (const tr of Object.values(translators)) {
    const rows = typesForSpace(next, [], 'me');
    assert.deepEqual(rows.map((t) => typeLabel(t, tr)), ['報告', 'page', 'daily', 'person', 'project', 'book', 'meeting', 'idea', 'Later']);
    assert.equal(rows[0].icon, '📝');
  }
});

test('an open Create suggestion updates by key without a keystroke; hidden/inactive pickers stay closed', () => {
  const row = (key) => ({ key, label: key, run() {} });
  const items = ['page', 'pages', 'my-app'].map(row);
  let feed, stops = 0, picked;
  const props = { items, query: 'test', clientRect: () => null, command: (it) => { picked = it.key; } };
  const renderer = suggestRender('Link an object', (query, fn) => {
    assert.equal(query, 'test');
    feed = fn;
    return () => { stops++; };
  })();
  renderer.onStart(props);
  useSuggest.setState({ index: 2 });
  feed([row('my-app'), row('page'), row('new-kind')]); // reorder/rename while open
  assert.equal(useSuggest.getState().index, 0);
  renderer.onKeyDown({ event: { key: 'Enter' } });
  assert.equal(picked, 'my-app');
  useSuggest.setState({ index: 2 });
  feed([row('page')]); // delete last focused item
  assert.equal(useSuggest.getState().index, 0);
  renderer.onKeyDown({ event: { key: 'Escape' } });
  feed(items);
  assert.equal(useSuggest.getState().open, false);

  // A second editor may already have taken ownership of the popup.
  const other = suggestRender('Other')();
  other.onStart({ ...props, items: [row('other')] });
  feed(items);
  renderer.onExit(props);
  assert.equal(stops, 1);
  assert.equal(useSuggest.getState().open, true);
  assert.deepEqual(useSuggest.getState().items.map((it) => it.key), ['other']);
  other.onExit(props);
});
