import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  appType: 'custom',
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
after(() => vite.close());

const {
  cleanQuote,
  columnOf,
  diaryTemplate,
  defaultLayout,
  isDefaultLayout,
  isWorkstation,
  MAX_WORKSTATION_QUOTE,
  moveBlock,
  normalizeLayout,
  sameLayout,
  shiftDate,
  stepBlock,
  toggleBlock,
  toggleWorkstation,
  visibleBlocks,
  workstationNotes,
  workstationTasks,
  writeDiarySection,
} = await vite.ssrLoadModule('/src/lib/workstation.ts');

const task = (id, over = {}) => ({ id, objectId: 'ws', text: id, done: false, status: 'open', kind: 'todo', createdAt: 1, updatedAt: 1, ...over });

test('a note is a workstation only when the flag is set', () => {
  assert.equal(isWorkstation({ workstation: { quote: '' } }), true);
  assert.equal(isWorkstation({ workstation: null }), false);
  assert.equal(isWorkstation({}), false);
  assert.equal(isWorkstation(undefined), false);
  assert.equal(isWorkstation({ workstation: { quote: 'x', off: true } }), false);
});

test('turning the view off keeps the quote and layout for next time', () => {
  const layout = { order: ['notes', 'week', 'links', 'todos'] };
  const on = { quote: 'Keep going', layout };
  const off = toggleWorkstation(on);
  assert.deepEqual(off, { quote: 'Keep going', layout, off: true });
  assert.equal(isWorkstation({ workstation: off }), false);
  const back = toggleWorkstation(off);
  assert.deepEqual(back, { quote: 'Keep going', layout });
  assert.equal('off' in back, false);
  assert.equal(isWorkstation({ workstation: back }), true);
  // A note that never had the view gets it with nothing set yet.
  assert.deepEqual(toggleWorkstation(null), {});
  assert.equal(isWorkstation({ workstation: toggleWorkstation(undefined) }), true);
});

test('quotes are trimmed to one short line', () => {
  assert.equal(cleanQuote('  Do not be driven\n by fear.  '), 'Do not be driven by fear.');
  assert.equal(cleanQuote('x'.repeat(500)).length, MAX_WORKSTATION_QUOTE);
});

test('workstation to-dos: its own and those pointing to it, open only, dated first', () => {
  const objMap = new Map([
    ['ws', { deletedAt: null }],
    ['other', { deletedAt: null }],
    ['gone', { deletedAt: 5 }],
  ]);
  const tasks = [
    task('no-date-old', { createdAt: 1 }),
    task('no-date-new', { createdAt: 9 }),
    task('due-later', { due: '2026-12-20' }),
    task('due-soon', { due: '2026-12-01' }),
    task('done', { done: true, status: 'done' }),
    task('blank', { text: '   ' }),
    task('elsewhere', { objectId: 'other' }),
    task('points-here', { objectId: 'other', contextId: 'ws', due: '2026-12-10' }),
    task('in-trash', { objectId: 'gone', contextId: 'ws' }),
  ];
  const { open, done } = workstationTasks('ws', tasks, objMap);
  assert.deepEqual(open.map((t) => t.id), ['due-soon', 'points-here', 'due-later', 'no-date-new', 'no-date-old']);
  assert.equal(done, 1);
});

test('linked notes: outgoing links once each, newest first, no day notes, trash or self', () => {
  const objMap = new Map([
    ['ws', { id: 'ws', typeId: 'project', updatedAt: 1 }],
    ['a', { id: 'a', typeId: 'page', updatedAt: 10 }],
    ['b', { id: 'b', typeId: 'project', updatedAt: 30 }],
    ['day', { id: 'day', typeId: 'daily', updatedAt: 50 }],
    ['old', { id: 'old', typeId: 'page', updatedAt: 40, deletedAt: 3 }],
    ['in', { id: 'in', typeId: 'page', updatedAt: 60 }],
  ]);
  const links = [
    { fromId: 'ws', toId: 'a' },
    { fromId: 'ws', toId: 'a' },
    { fromId: 'ws', toId: 'b' },
    { fromId: 'ws', toId: 'day' },
    { fromId: 'ws', toId: 'old' },
    { fromId: 'ws', toId: 'ws' },
    { fromId: 'ws', toId: 'missing' },
    { fromId: 'in', toId: 'ws' },
  ];
  assert.deepEqual(workstationNotes('ws', links, objMap).map((o) => o.id), ['b', 'a']);
});

// ---------- layout ----------

const L = (over = {}) => ({ ...defaultLayout(), ...over });

test('the default layout: week and quick links on the side, to-dos and linked notes in the main column', () => {
  const l = defaultLayout();
  assert.deepEqual(l, { order: ['week', 'links', 'todos', 'notes'], side: ['week', 'links'], hidden: [], collapsed: [] });
  assert.deepEqual(visibleBlocks(l, 'side'), ['week', 'links']);
  assert.deepEqual(visibleBlocks(l, 'main'), ['todos', 'notes']);
  assert.deepEqual(visibleBlocks(l), ['week', 'links', 'todos', 'notes']);
  assert.equal(isDefaultLayout(l), true);
  // Each call gives a fresh copy, so changing one never changes the default.
  l.order.reverse();
  assert.deepEqual(defaultLayout().order, ['week', 'links', 'todos', 'notes']);
});

test('saved layouts are cleaned: unknown names, repeats and junk are dropped, missing blocks come back', () => {
  assert.deepEqual(normalizeLayout(undefined), defaultLayout());
  assert.deepEqual(normalizeLayout(null), defaultLayout());
  assert.deepEqual(normalizeLayout('nonsense'), defaultLayout());
  assert.deepEqual(normalizeLayout(42), defaultLayout());
  assert.deepEqual(
    normalizeLayout({ order: ['notes', 'weather', 'notes', 7, 'todos'], side: ['notes', 'ghost'], hidden: ['week', 'week', 'x'], collapsed: 'todos' }),
    { order: ['notes', 'todos', 'week', 'links'], side: ['notes'], hidden: ['week'], collapsed: [] },
  );
  // An empty side list is kept: everything in the main column.
  assert.deepEqual(normalizeLayout({ side: [] }).side, []);
  // The side list follows the order, so equal layouts compare equal.
  assert.deepEqual(normalizeLayout({ order: ['links', 'week', 'todos', 'notes'], side: ['week', 'links'] }).side, ['links', 'week']);
});

test('dragging within a column', () => {
  const l = defaultLayout();
  // links above week in the side column
  const a = moveBlock(l, 'links', { column: 'side', before: 'week' });
  assert.deepEqual(visibleBlocks(a, 'side'), ['links', 'week']);
  assert.deepEqual(visibleBlocks(a, 'main'), ['todos', 'notes']);
  // notes above todos in the main column
  const b = moveBlock(l, 'notes', { column: 'main', before: 'todos' });
  assert.deepEqual(visibleBlocks(b, 'main'), ['notes', 'todos']);
  // todos to the end of the main column
  const c = moveBlock(l, 'todos', { column: 'main', before: null });
  assert.deepEqual(visibleBlocks(c, 'main'), ['notes', 'todos']);
});

test('dropping a block where it already is changes nothing', () => {
  const l = defaultLayout();
  assert.equal(sameLayout(moveBlock(l, 'todos', { column: 'main', before: 'todos' }), l), true);
  assert.equal(sameLayout(moveBlock(l, 'todos', { column: 'main', before: 'notes' }), l), true);
  assert.equal(sameLayout(moveBlock(l, 'notes', { column: 'main', before: null }), l), true);
  assert.equal(sameLayout(moveBlock(l, 'week', { column: null, before: 'links' }), l), true);
});

test('dragging to the other column', () => {
  const l = defaultLayout();
  // To-dos into the side column, between week and quick links
  const a = moveBlock(l, 'todos', { column: 'side', before: 'links' });
  assert.deepEqual(visibleBlocks(a, 'side'), ['week', 'todos', 'links']);
  assert.deepEqual(visibleBlocks(a, 'main'), ['notes']);
  assert.equal(columnOf(a, 'todos'), 'side');
  // Week to the end of the main column
  const b = moveBlock(l, 'week', { column: 'main', before: null });
  assert.deepEqual(visibleBlocks(b, 'side'), ['links']);
  assert.deepEqual(visibleBlocks(b, 'main'), ['todos', 'notes', 'week']);
  // Into an empty column
  const empty = L({ side: [] });
  const c = moveBlock(empty, 'notes', { column: 'side', before: null });
  assert.deepEqual(visibleBlocks(c, 'side'), ['notes']);
  assert.deepEqual(visibleBlocks(c, 'main'), ['week', 'links', 'todos']);
});

test('narrow screens: one column in the saved order, and moves there leave the wide columns alone', () => {
  const l = defaultLayout();
  const a = moveBlock(l, 'notes', { column: null, before: 'week' });
  assert.deepEqual(visibleBlocks(a), ['notes', 'week', 'links', 'todos']);
  // Still in the main column on a wide screen, in the same order there
  assert.deepEqual(visibleBlocks(a, 'side'), ['week', 'links']);
  assert.deepEqual(visibleBlocks(a, 'main'), ['notes', 'todos']);
  const b = moveBlock(l, 'week', { column: null, before: null });
  assert.deepEqual(visibleBlocks(b), ['links', 'todos', 'notes', 'week']);
  assert.equal(columnOf(b, 'week'), 'side');
});

test('moving one place up or down', () => {
  const l = defaultLayout();
  // Wide: within the column only
  assert.deepEqual(visibleBlocks(stepBlock(l, 'links', -1, false), 'side'), ['links', 'week']);
  assert.deepEqual(visibleBlocks(stepBlock(l, 'todos', 1, false), 'main'), ['notes', 'todos']);
  // The top of a column stays put on a wide screen...
  assert.equal(sameLayout(stepBlock(l, 'todos', -1, false), l), true);
  assert.equal(sameLayout(stepBlock(l, 'links', 1, false), l), true);
  // ...but on a narrow screen the single column continues
  assert.deepEqual(visibleBlocks(stepBlock(l, 'todos', -1, true)), ['week', 'todos', 'links', 'notes']);
  assert.deepEqual(visibleBlocks(stepBlock(l, 'links', 1, true)), ['week', 'todos', 'links', 'notes']);
  // The ends of the single column
  assert.equal(sameLayout(stepBlock(l, 'week', -1, true), l), true);
  assert.equal(sameLayout(stepBlock(l, 'notes', 1, true), l), true);
});

test('hidden blocks are skipped when moving, and come back where they were', () => {
  const l = toggleBlock(defaultLayout(), 'hidden', 'links');
  assert.deepEqual(l.hidden, ['links']);
  assert.deepEqual(visibleBlocks(l), ['week', 'todos', 'notes']);
  assert.deepEqual(visibleBlocks(l, 'side'), ['week']);
  // On a narrow screen to-dos jumps over the hidden block to sit above week
  const a = stepBlock(l, 'todos', -1, true);
  assert.deepEqual(visibleBlocks(a), ['todos', 'week', 'notes']);
  // Showing it again puts it back in its place
  const b = toggleBlock(l, 'hidden', 'links');
  assert.deepEqual(b.hidden, []);
  assert.equal(sameLayout(b, defaultLayout()), true);
});

test('folding blocks', () => {
  const a = toggleBlock(toggleBlock(defaultLayout(), 'collapsed', 'notes'), 'collapsed', 'week');
  // Kept in block order, so the saved layout is stable
  assert.deepEqual(a.collapsed, ['week', 'notes']);
  assert.equal(isDefaultLayout(a), false);
  const b = toggleBlock(a, 'collapsed', 'notes');
  assert.deepEqual(b.collapsed, ['week']);
  // Folding does not move anything
  assert.deepEqual(b.order, defaultLayout().order);
});

const h = (text, level = 2) => ({ type: 'heading', attrs: { level }, content: [{ type: 'text', text }] });
const p = (text) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : undefined });
const ul = (...items) => ({ type: 'bulletList', content: items.map((t) => ({ type: 'listItem', content: [p(t)] })) });
const project = { id: 'proj', title: '🛵 外送工作' };

test('diary template: only projects with a 日記範本 heading opt in', () => {
  assert.equal(diaryTemplate({ type: 'doc', content: [h('Goal'), p('x')] }), null);
  const doc = { type: 'doc', content: [h('Notes'), h('日記範本', 3), ul('出門：', '上班：'), h('Other', 3), p('y')] };
  assert.deepEqual(diaryTemplate(doc), [ul('出門：', '上班：')]);
});

test('shift date: before 5 a.m. belongs to the previous day', () => {
  assert.equal(shiftDate(new Date(2026, 11, 10, 4, 59)), '2026-12-09');
  assert.equal(shiftDate(new Date(2026, 11, 10, 5, 0)), '2026-12-10');
  assert.equal(shiftDate(new Date(2027, 0, 1, 1, 0)), '2026-12-31');
});

test('diary section: added once with a link, then a time line at its end, never removing anything', () => {
  const t = [ul('出門：')];
  const first = writeDiarySection({ type: 'doc', content: [p()] }, project, t, '18:00');
  assert.equal(first.atEnd, true);
  assert.deepEqual(first.doc.content.map((b) => b.type), ['heading', 'paragraph', 'bulletList']);
  assert.equal(first.doc.content[1].content[0].type, 'objectLink');
  assert.equal(first.doc.content[1].content[0].attrs.id, 'proj');

  const second = writeDiarySection(first.doc, project, t, '19:05');
  assert.equal(second.doc.content.length, 3, 'no second section');
  assert.deepEqual(second.doc.content[2].content.map((i) => i.content[0].content[0].text), ['出門：', '19:05 ']);
  // A time line still empty is reused, not stacked.
  assert.equal(writeDiarySection(second.doc, project, t, '19:06').doc, second.doc);

  // Text before and after the section stays; the time line goes before the next heading.
  const mixed = { type: 'doc', content: [p('早上'), h('🛵 外送工作'), p('note'), h('晚上'), p('later')] };
  const r = writeDiarySection(mixed, project, t, '20:00');
  assert.equal(r.atEnd, false);
  assert.deepEqual(r.doc.content.map((b) => b.type), ['paragraph', 'heading', 'paragraph', 'bulletList', 'heading', 'paragraph']);
});
