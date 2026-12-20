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
  linkedNoteContent,
  MAX_WORKSTATION_QUOTE,
  moveBlock,
  normalizeLayout,
  sameLayout,
  shiftDate,
  stepBlock,
  toggleBlock,
  toggleWorkstation,
  visibleBlocks,
  workstationDiaryDays,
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

test('linked notes: outgoing and incoming links once each, newest first, no day notes, trash or self', () => {
  const objMap = new Map([
    ['ws', { id: 'ws', typeId: 'project', updatedAt: 1 }],
    ['a', { id: 'a', typeId: 'page', updatedAt: 10 }],
    ['b', { id: 'b', typeId: 'project', updatedAt: 30 }],
    ['day', { id: 'day', typeId: 'daily', dailyDate: '2026-12-11', updatedAt: 50 }],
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
  assert.deepEqual(workstationNotes('ws', links, objMap).map((o) => o.id), ['in', 'b', 'a']);
  assert.deepEqual([...workstationDiaryDays('ws', links, objMap)], ['2026-12-11']);
});

test('linkedNoteContent pre-links the workstation project', () => {
  const doc = linkedNoteContent('proj');
  assert.equal(doc.content[0].content[0].type, 'objectLink');
  assert.equal(doc.content[0].content[0].attrs.id, 'proj');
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

const texts = (list) => list.content.map((i) => i.content[0].content[0].text);

test('diary section: added once as a collapsible block with a link, then a time line inside it', () => {
  const t = [ul('出門：')];
  const first = writeDiarySection({ type: 'doc', content: [p()] }, project, t, '18:00');
  assert.equal(first.atEnd, true);
  assert.equal(first.doc.content.length, 1);
  const g = first.doc.content[0];
  assert.equal(g.type, 'blockGroup');
  assert.equal(g.attrs.title, '🛵 外送工作');
  assert.equal(g.attrs.collapsed, false);
  assert.ok(g.attrs.groupId, 'the block gets an id');
  assert.deepEqual(g.content.map((b) => b.type), ['paragraph', 'bulletList']);
  assert.equal(g.content[0].content[0].type, 'objectLink');
  assert.equal(g.content[0].content[0].attrs.id, 'proj');
  // The template in the project is left as it was.
  assert.deepEqual(t, [ul('出門：')]);

  // The editor keeps an empty line after the block: the block still counts as the end of the note.
  const saved = { type: 'doc', content: [...first.doc.content, p()] };
  const second = writeDiarySection(saved, project, t, '19:05');
  assert.equal(second.atEnd, true);
  assert.deepEqual(second.doc.content.map((b) => b.type), ['blockGroup', 'paragraph'], 'no second section');
  assert.deepEqual(texts(second.doc.content[0].content[1]), ['出門：', '19:05 ']);
  // A time line still empty is reused, not stacked.
  assert.equal(writeDiarySection(second.doc, project, t, '19:06').doc, second.doc);

  // A folded block is opened again for the new line; nothing else in it changes.
  const folded = { type: 'doc', content: [{ ...second.doc.content[0], attrs: { ...second.doc.content[0].attrs, collapsed: true } }] };
  const reopened = writeDiarySection(folded, project, t, '19:06');
  assert.equal(reopened.doc.content[0].attrs.collapsed, false);
  assert.equal(reopened.doc.content[0].attrs.groupId, g.attrs.groupId);
  assert.deepEqual(texts(reopened.doc.content[0].content[1]), ['出門：', '19:05 ']);

  // Text before and after the block stays; the time line goes inside the block.
  const around = { type: 'doc', content: [p('早上'), g, h('晚上'), p('later')] };
  const r = writeDiarySection(around, project, t, '20:00');
  assert.equal(r.atEnd, false);
  assert.deepEqual(r.doc.content.map((b) => b.type), ['paragraph', 'blockGroup', 'heading', 'paragraph']);
  assert.deepEqual(texts(r.doc.content[1].content[1]), ['出門：', '20:00 ']);
});

test('diary section: a hand-made block without a title is found by its link', () => {
  const link = { type: 'paragraph', content: [{ type: 'objectLink', attrs: { id: 'proj', display: 'inline' } }] };
  const mine = { type: 'blockGroup', attrs: { groupId: 'g1', title: '', collapsed: false, groupTasks: true }, content: [link, ul('上班：')] };
  const other = { type: 'blockGroup', attrs: { groupId: 'g2', title: 'Other', collapsed: false, groupTasks: true }, content: [p('x')] };
  const r = writeDiarySection({ type: 'doc', content: [other, mine] }, project, [ul('出門：')], '21:00');
  assert.equal(r.doc.content.length, 2);
  assert.deepEqual(r.doc.content[0], other);
  assert.deepEqual(texts(r.doc.content[1].content[1]), ['上班：', '21:00 ']);
});

test('diary section: an older heading section is still found and appended to', () => {
  const t = [ul('出門：')];
  const old = { type: 'doc', content: [h('🛵 外送工作'), p('link'), ul('出門：')] };
  const second = writeDiarySection(old, project, t, '19:05');
  assert.equal(second.atEnd, true);
  assert.equal(second.doc.content.length, 3, 'no block added next to it');
  assert.deepEqual(texts(second.doc.content[2]), ['出門：', '19:05 ']);
  assert.equal(writeDiarySection(second.doc, project, t, '19:06').doc, second.doc);

  // Text before and after the section stays; the time line goes before the next heading.
  const mixed = { type: 'doc', content: [p('早上'), h('🛵 外送工作'), p('note'), h('晚上'), p('later')] };
  const r = writeDiarySection(mixed, project, t, '20:00');
  assert.equal(r.atEnd, false);
  assert.deepEqual(r.doc.content.map((b) => b.type), ['paragraph', 'heading', 'paragraph', 'bulletList', 'heading', 'paragraph']);
});

test('diary section without a template creates a collapsible [[project]] block with a starter time line', () => {
  const res = writeDiarySection({ type: 'doc', content: [p()] }, project, [], '14:20');
  assert.equal(res.atEnd, true);
  assert.equal(res.doc.content.length, 1);
  const g = res.doc.content[0];
  assert.equal(g.type, 'blockGroup');
  assert.equal(g.attrs.title, '🛵 外送工作');
  assert.equal(g.content[0].content[0].type, 'objectLink');
  assert.equal(g.content[0].content[0].attrs.id, 'proj');
  assert.deepEqual(texts(g.content[1]), ['14:20 ']);
});

test('pre-linking a calendar note keeps its type template intact and does not mutate it', () => {
  const body = { type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Agenda' }] }] };
  const result = linkedNoteContent('project-id', body);
  assert.equal(result.content[0].content[0].attrs.id, 'project-id');
  assert.deepEqual(result.content.slice(1), body.content);
  assert.equal(body.content.length, 1);
});
