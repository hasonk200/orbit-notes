import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';
import { getSchema, Node } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TaskList } from '@tiptap/extension-task-list';
import { TaskItem } from '@tiptap/extension-task-item';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { history, undo } from '@tiptap/pm/history';

const vite = await createServer({
  configFile: false,
  appType: 'custom',
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
after(() => vite.close());

const BS = await vite.ssrLoadModule('/src/editor/extensions/BlockSelection.ts');
const {
  BlockSelection,
  selectableBlockAt,
  flatBlocks,
  deleteSelectedBlocks,
  duplicateSelectedBlocks,
  moveSelectedBlocks,
  indentSelectedBlocks,
  groupSelectedBlocks,
  ungroupSelectedBlock,
  selectionMarkdown,
} = BS;

const BlockGroup = Node.create({
  name: 'blockGroup',
  group: 'block',
  content: 'block+',
  addAttributes: () => ({ groupId: { default: '' }, title: { default: '' }, collapsed: { default: false }, groupTasks: { default: true } }),
  parseHTML: () => [{ tag: 'div[data-block-group]' }],
  renderHTML: () => ['div', { 'data-block-group': '' }, 0],
});

const schema = getSchema([StarterKit.configure({ heading: { levels: [1, 2, 3] } }), TaskList, TaskItem.configure({ nested: true }), BlockGroup]);

const p = (text) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });
const li = (text, ...nested) => ({ type: 'listItem', content: [p(text), ...nested] });
const ul = (...items) => ({ type: 'bulletList', content: items });

function stateOf(content) {
  const doc = schema.nodeFromJSON({ type: 'doc', content });
  return EditorState.create({ doc, plugins: [history()] });
}

/** Position of the block whose own text is `text` (a paragraph, heading or list item). */
function posOf(doc, text) {
  let found = null;
  doc.descendants((node, pos) => {
    if (found != null) return false;
    if (node.isTextblock && node.textContent === text) {
      const $p = doc.resolve(pos + 1);
      found = selectableBlockAt($p);
      return false;
    }
    return true;
  });
  assert.notEqual(found, null, `block "${text}" not found`);
  return found;
}

function select(state, texts) {
  const sel = BlockSelection.create(state.doc, texts.map((t) => posOf(state.doc, t)));
  assert.ok(sel);
  return state.apply(state.tr.setSelection(sel));
}

function apply(state, cmd) {
  let next = state;
  const ok = cmd(state, (tr) => (next = state.apply(tr)));
  assert.ok(ok);
  return next;
}

const texts = (state) => {
  const out = [];
  state.doc.descendants((n) => {
    if (n.isTextblock) out.push(n.textContent);
    return true;
  });
  return out;
};

const selectedTexts = (state) => state.selection.ranges.map((r) => state.doc.nodeAt(r.$from.pos).firstChild?.textContent ?? state.doc.nodeAt(r.$from.pos).textContent);

test('the caret inside a nested list item selects only that item', () => {
  const s = stateOf([ul(li('Parent', ul(li('Child A'), li('Child B')))), p('After')]);
  const pos = posOf(s.doc, 'Child A');
  assert.equal(s.doc.nodeAt(pos).type.name, 'listItem');
  assert.equal(s.doc.nodeAt(pos).textContent, 'Child A');
  const flat = flatBlocks(s.doc).map((x) => s.doc.nodeAt(x).firstChild?.textContent ?? s.doc.nodeAt(x).textContent);
  assert.deepEqual(flat, ['Parent', 'Child A', 'Child B', 'After']);
});

test('selecting a parent and its child keeps only the parent', () => {
  const s = select(stateOf([ul(li('Parent', ul(li('Child')))), p('After')]), ['Parent', 'Child', 'After']);
  assert.equal(s.selection.ranges.length, 2);
  assert.deepEqual(selectedTexts(s), ['Parent', 'After']);
});

test('block selection survives edits elsewhere and attribute changes on a selected block', () => {
  let s = select(stateOf([p('One'), p('Two'), p('Three')]), ['Two', 'Three']);
  s = s.apply(s.tr.insertText('Zero ', 1));
  assert.ok(s.selection instanceof BlockSelection);
  assert.deepEqual(selectedTexts(s), ['Two', 'Three']);
  const two = posOf(s.doc, 'Two');
  s = s.apply(s.tr.setNodeMarkup(two, schema.nodes.heading, { level: 2 }));
  assert.ok(s.selection instanceof BlockSelection);
  assert.deepEqual(selectedTexts(s), ['Two', 'Three']);
});

test('copy content keeps list items inside their list', () => {
  const s = select(stateOf([p('Intro'), ul(li('A'), li('B'), li('C'))]), ['Intro', 'B', 'C']);
  const slice = s.selection.content();
  assert.equal(slice.content.childCount, 2);
  assert.equal(slice.content.child(1).type.name, 'bulletList');
  assert.equal(slice.content.child(1).childCount, 2);
  const md = selectionMarkdown(s);
  assert.match(md, /Intro/);
  assert.match(md, /- B/);
  assert.doesNotMatch(md, /- A/);
});

test('delete removes only the selected blocks, and undo brings the selection back', () => {
  let s = select(stateOf([p('One'), p('Two'), p('Three'), p('Four')]), ['Two', 'Four']);
  s = apply(s, deleteSelectedBlocks);
  assert.deepEqual(texts(s), ['One', 'Three']);
  let undone = s;
  undo(s, (tr) => (undone = s.apply(tr)));
  assert.deepEqual(texts(undone), ['One', 'Two', 'Three', 'Four']);
  assert.ok(undone.selection instanceof BlockSelection);
  assert.deepEqual(selectedTexts(undone), ['Two', 'Four']);
});

test('deleting every block leaves one empty paragraph', () => {
  let s = select(stateOf([p('One'), ul(li('A'))]), ['One', 'A']);
  s = apply(s, deleteSelectedBlocks);
  assert.equal(s.doc.childCount, 1);
  assert.equal(s.doc.firstChild.type.name, 'paragraph');
});

test('duplicate copies each run after itself and selects the copies', () => {
  let s = select(stateOf([p('One'), p('Two'), p('Three')]), ['One', 'Two']);
  s = apply(s, duplicateSelectedBlocks);
  assert.deepEqual(texts(s), ['One', 'Two', 'One', 'Two', 'Three']);
  assert.ok(s.selection instanceof BlockSelection);
  assert.equal(s.selection.ranges[0].$from.pos, posOf(s.doc, 'Three') - s.doc.child(3).nodeSize - s.doc.child(2).nodeSize);
});

test('move up / down swaps the run with its neighbour and keeps it selected', () => {
  let s = select(stateOf([p('One'), p('Two'), p('Three'), p('Four')]), ['Two', 'Three']);
  s = apply(s, (st, d) => moveSelectedBlocks(st, d, -1));
  assert.deepEqual(texts(s), ['Two', 'Three', 'One', 'Four']);
  assert.deepEqual(selectedTexts(s), ['Two', 'Three']);
  s = apply(s, (st, d) => moveSelectedBlocks(st, d, 1));
  s = apply(s, (st, d) => moveSelectedBlocks(st, d, 1));
  assert.deepEqual(texts(s), ['One', 'Four', 'Two', 'Three']);
});

test('indent and outdent selected list items together', () => {
  let s = select(stateOf([ul(li('A'), li('B'), li('C'))]), ['B', 'C']);
  s = apply(s, (st, d) => indentSelectedBlocks(st, d, true));
  const a = s.doc.firstChild.firstChild;
  assert.equal(a.childCount, 2);
  assert.equal(a.child(1).childCount, 2);
  assert.ok(s.selection instanceof BlockSelection);
  assert.deepEqual(selectedTexts(s), ['B', 'C']);
  s = apply(s, (st, d) => indentSelectedBlocks(st, d, false));
  assert.equal(s.doc.firstChild.childCount, 3);
  assert.deepEqual(selectedTexts(s), ['B', 'C']);
});

test('group splits a partly selected list and selects the new group; ungroup restores it', () => {
  let s = select(stateOf([ul(li('A'), li('B')), p('Text'), p('Outside')]), ['B', 'Text']);
  s = apply(s, groupSelectedBlocks);
  const names = [];
  s.doc.forEach((n) => names.push(n.type.name));
  assert.deepEqual(names, ['bulletList', 'blockGroup', 'paragraph']);
  assert.equal(s.doc.child(0).childCount, 1);
  assert.equal(s.doc.child(1).textContent, 'BText');
  assert.equal(s.doc.nodeAt(s.selection.ranges[0].$from.pos).type.name, 'blockGroup');
  s = apply(s, ungroupSelectedBlock);
  assert.ok(!texts(s).includes(undefined));
  assert.deepEqual(texts(s), ['A', 'B', 'Text', 'Outside']);
});

test('group inside a nested list wraps only the selected children', () => {
  let s = select(stateOf([ul(li('Parent', ul(li('C1'), li('C2'), li('C3'))))]), ['C2', 'C3']);
  s = apply(s, groupSelectedBlocks);
  const parent = s.doc.firstChild.firstChild;
  assert.equal(parent.type.name, 'listItem');
  const kinds = [];
  parent.forEach((n) => kinds.push(n.type.name));
  assert.deepEqual(kinds, ['paragraph', 'bulletList', 'blockGroup']);
  assert.equal(parent.child(1).textContent, 'C1');
  assert.equal(parent.child(2).textContent, 'C2C3');
});

test('JSON round trip', () => {
  const s = select(stateOf([p('One'), p('Two')]), ['Two']);
  const json = s.selection.toJSON();
  const back = BlockSelection.fromJSON(s.doc, json);
  assert.ok(back.eq(s.selection));
});

test('a text selection is untouched by the helpers', () => {
  const s = stateOf([p('One')]);
  const t = s.apply(s.tr.setSelection(TextSelection.create(s.doc, 1, 3)));
  assert.equal(deleteSelectedBlocks(t, undefined), false);
});
