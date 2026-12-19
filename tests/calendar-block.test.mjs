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

const { calendarEntries, canDragCalendarEntry, dateFieldChoices, patchItemFieldInDoc, writableDateField } = await vite.ssrLoadModule('/src/lib/calendarBlock.ts');
const { collectTaggedItems } = await vite.ssrLoadModule('/src/lib/supertags.ts');
const { renameTagInDoc } = await vite.ssrLoadModule('/src/lib/content.ts');
const { blocksToMarkdown } = await vite.ssrLoadModule('/src/lib/markdown.ts');

const projectType = {
  id: 'project',
  name: 'Project',
  icon: '🚀',
  color: '#6d5efc',
  order: 0,
  properties: [
    { key: 'status', name: 'Status', kind: 'select', options: ['Active', 'Done'] },
    { key: 'due', name: 'Due', kind: 'date' },
    { key: 'kickoff', name: 'Kickoff', kind: 'date' },
  ],
};

const dailyType = {
  id: 'daily',
  name: 'Daily Note',
  icon: '📅',
  color: '#3f9bd8',
  order: 1,
  properties: [],
};

const expenseType = {
  id: 'expense',
  name: 'Expense',
  icon: '💰',
  color: '#2fa57a',
  tag: '支出',
  order: 2,
  properties: [
    { key: 'amount', name: 'Amount', kind: 'number' },
    { key: 'paidAt', name: 'Paid on', kind: 'date' },
  ],
};

const tag = (name) => ({ type: 'tag', attrs: { name } });
const para = (...content) => ({ type: 'paragraph', content });

test('dateFieldChoices returns only date properties', () => {
  assert.deepEqual(
    dateFieldChoices(projectType).map((p) => p.key),
    ['due', 'kickoff'],
  );
  assert.deepEqual(dateFieldChoices(undefined), []);
});

test('1. type source + explicit date field: only includes notes with valid values on that date', () => {
  const objects = [
    { id: 'p1', typeId: 'project', title: 'Alpha', props: { due: '2026-12-18T09:00:00Z' }, content: { type: 'doc', content: [] }, tags: [], createdAt: 0, updatedAt: 0 },
    { id: 'p2', typeId: 'project', title: 'No due', props: {}, content: { type: 'doc', content: [] }, tags: [], createdAt: 0, updatedAt: 0 },
    { id: 'p3', typeId: 'project', title: 'Other field', props: { kickoff: '2026-12-10' }, content: { type: 'doc', content: [] }, tags: [], createdAt: 0, updatedAt: 0 },
  ];
  const map = calendarEntries({
    query: { source: 'type', type: 'project', field: 'due' },
    objects,
    types: [projectType],
    items: [],
    titleOf: (o) => o.title,
    createdDay: () => '2026-12-01',
  });
  assert.deepEqual([...map.keys()], ['2026-12-18']);
  assert.equal(map.get('2026-12-18')[0].label, 'Alpha');
  assert.equal(map.get('2026-12-18')[0].icon, '🚀');
  assert.equal(map.get('2026-12-18')[0].color, '#6d5efc');
});

test('2. type source + automatic: prefers dailyDate, then first date field with value, then createdDay', () => {
  const objects = [
    { id: 'd1', typeId: 'project', title: 'With daily', dailyDate: '2026-12-05', props: { due: '2026-12-20' }, content: { type: 'doc', content: [] }, tags: [], createdAt: 0, updatedAt: 0 },
    { id: 'p1', typeId: 'project', title: 'With prop', props: { due: '2026-12-12' }, content: { type: 'doc', content: [] }, tags: [], createdAt: 0, updatedAt: 0 },
    { id: 'p2', typeId: 'project', title: 'Fallback created', props: {}, content: { type: 'doc', content: [] }, tags: [], createdAt: 1000, updatedAt: 1000 },
    { id: 'daily-2026-12-18', typeId: 'daily', title: 'Dec 18', dailyDate: '2026-12-18', props: {}, content: { type: 'doc', content: [] }, tags: [], createdAt: 0, updatedAt: 0 },
  ];
  const map = calendarEntries({
    query: { source: 'type', type: 'project', field: '' },
    objects,
    types: [projectType, dailyType],
    items: [],
    titleOf: (o) => o.title,
    createdDay: () => '2026-12-01',
  });
  assert.equal(map.get('2026-12-05')?.[0].objectId, 'd1');
  assert.equal(map.get('2026-12-12')?.[0].objectId, 'p1');
  assert.equal(map.get('2026-12-01')?.[0].objectId, 'p2');
  assert.equal(map.has('2026-12-18'), false);
});

test('3. tag source + supertag date field: places tagged items using fields[typeId][key]', () => {
  const note = {
    id: 'n1',
    typeId: 'page',
    title: 'Ledger',
    props: {},
    tags: ['支出'],
    createdAt: 0,
    updatedAt: 0,
    content: {
      type: 'doc',
      content: [
        {
          type: 'taskList',
          content: [
            { type: 'taskItem', attrs: { checked: true, fields: { expense: { paidAt: '2026-12-14' } } }, content: [para({ type: 'text', text: 'Phone bill ' }, tag('支出'))] },
            { type: 'taskItem', attrs: { checked: false, fields: { expense: { paidAt: '2026-12-14' } } }, content: [para({ type: 'text', text: 'Groceries ' }, tag('支出'))] },
          ],
        },
      ],
    },
  };
  const items = collectTaggedItems([note], () => 'Ledger');
  const map = calendarEntries({
    query: { source: 'tag', tag: '#支出', field: 'paidAt' },
    objects: [note],
    types: [expenseType],
    items,
    titleOf: (o) => o.title,
    createdDay: () => '2026-12-01',
  });
  const day = map.get('2026-12-14');
  assert.equal(day?.length, 2);
  // Undone items sort before done items.
  assert.equal(day[0].label, 'Groceries');
  assert.equal(day[0].done, false);
  assert.deepEqual(day[0].path, [0, 1]);
  assert.equal(day[1].label, 'Phone bill');
  assert.equal(day[1].done, true);
});

test('4. tag source + automatic: uses dailyDate when undated, omits undated items on regular pages', () => {
  const daily = {
    id: 'daily-2026-12-15',
    typeId: 'daily',
    title: 'Dec 15',
    dailyDate: '2026-12-15',
    props: {},
    tags: ['支出'],
    createdAt: 0,
    updatedAt: 0,
    content: {
      type: 'doc',
      content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [para({ type: 'text', text: 'Lunch ' }, tag('支出'))] }] }],
    },
  };
  const plain = {
    id: 'p1',
    typeId: 'page',
    title: 'Random Page',
    props: {},
    tags: ['支出'],
    createdAt: 0,
    updatedAt: 0,
    content: {
      type: 'doc',
      content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [para({ type: 'text', text: 'Undated ' }, tag('支出'))] }] }],
    },
  };
  const objects = [daily, plain];
  const items = collectTaggedItems(objects);
  const map = calendarEntries({
    query: { source: 'tag', tag: '支出', field: '' },
    objects,
    types: [expenseType],
    items,
    titleOf: (o) => o.title,
    createdDay: () => '2026-12-01',
  });
  assert.deepEqual([...map.keys()], ['2026-12-15']);
  assert.equal(map.get('2026-12-15')[0].label, 'Lunch');
});

test('5. deleted notes and invalid date strings are excluded', () => {
  const objects = [
    { id: 'del', typeId: 'project', title: 'Deleted', deletedAt: 123, props: { due: '2026-12-18' }, content: { type: 'doc', content: [] }, tags: [], createdAt: 0, updatedAt: 0 },
    { id: 'bad1', typeId: 'project', title: 'Bad format', props: { due: 'not-a-date' }, content: { type: 'doc', content: [] }, tags: [], createdAt: 0, updatedAt: 0 },
    { id: 'bad2', typeId: 'project', title: 'Feb 30', props: { due: '2026-02-30' }, content: { type: 'doc', content: [] }, tags: [], createdAt: 0, updatedAt: 0 },
  ];
  const map = calendarEntries({
    query: { source: 'type', type: 'project', field: 'due' },
    objects,
    types: [projectType],
    items: [],
    titleOf: (o) => o.title,
    createdDay: () => '2026-12-01',
  });
  assert.equal(map.size, 0);
});

test('6. renameTagInDoc updates tag-sourced calendarBlock nodes and preserves type-sourced ones', () => {
  const doc = {
    type: 'doc',
    content: [
      { type: 'calendarBlock', attrs: { query: { source: 'tag', tag: '支出', field: 'paidAt' } } },
      { type: 'calendarBlock', attrs: { query: { source: 'type', type: 'project', field: 'due' } } },
    ],
  };
  const updated = renameTagInDoc(doc, '支出', '開支');
  assert.equal(updated.content[0].attrs.query.tag, '開支');
  assert.equal(updated.content[0].attrs.query.field, 'paidAt');
  assert.equal(updated.content[1].attrs.query.type, 'project');
});

test('blocksToMarkdown keeps a readable line for calendarBlock', () => {
  assert.equal(
    blocksToMarkdown([
      { type: 'calendarBlock', attrs: { query: { source: 'tag', tag: '支出', field: '' } } },
      { type: 'calendarBlock', attrs: { query: { source: 'type', type: 'project', field: '' } } },
    ]),
    '📅 #支出\n📅 project',
  );
  assert.equal(
    blocksToMarkdown([{ type: 'calendarBlock', attrs: { query: { source: 'type', type: 'project', field: '' } } }], { typeName: (id) => (id === 'project' ? 'Project' : undefined) }),
    '📅 Project',
  );
});

test('writableDateField, canDragCalendarEntry, and patchItemFieldInDoc support Notion drag-reschedule', () => {
  assert.equal(writableDateField({ source: 'type', type: 'project', field: 'due' }, projectType), 'due');
  assert.equal(writableDateField({ source: 'type', type: 'project', field: '' }, projectType), 'due');
  assert.equal(writableDateField({ source: 'type', type: 'project', field: 'note' }, projectType), null);
  assert.equal(writableDateField({ source: 'type', type: 'daily', field: '' }, dailyType), null);

  assert.equal(
    canDragCalendarEntry({ key: 'o:p1', date: '2026-12-18', label: 'Alpha', objectId: 'p1', fieldKey: 'due', isItem: true, done: null }, { source: 'type', type: 'project', field: 'due' }, projectType),
    true,
  );
  // Page type has no date property: nothing to write (dailyDate is only for daily notes), so it can't be dragged.
  const pageType = { id: 'page', name: 'Page', icon: '📄', color: '#8b8a86', order: 0, properties: [] };
  assert.equal(
    canDragCalendarEntry({ key: 'o:n1', date: '2026-12-18', label: 'Note', objectId: 'n1', isItem: true, done: null }, { source: 'type', type: 'page', field: '' }, pageType),
    false,
  );
  // "Note date" can't be moved either, even when the type has a date field.
  assert.equal(
    canDragCalendarEntry({ key: 'o:p1', date: '2026-12-18', label: 'Alpha', objectId: 'p1', isItem: true, done: null }, { source: 'type', type: 'project', field: 'note' }, projectType),
    false,
  );
  assert.equal(
    canDragCalendarEntry({ key: 'o:daily-2026-12-18', date: '2026-12-18', label: 'Day', objectId: 'daily-2026-12-18', isItem: false, done: null }, { source: 'type', type: 'daily', field: '' }, dailyType),
    false,
  );
  assert.equal(
    canDragCalendarEntry({ key: 't:n1:0.0', date: '2026-12-18', label: 'Para', objectId: 'n1', path: [0], isItem: false, done: null }, { source: 'tag', tag: '支出', field: '' }, expenseType),
    false,
  );

  const doc = {
    type: 'doc',
    content: [
      {
        type: 'taskList',
        content: [
          { type: 'taskItem', attrs: { checked: false, fields: { expense: { amount: 50, paidAt: '2026-12-14' } } }, content: [para({ type: 'text', text: 'Lunch' })] },
        ],
      },
    ],
  };
  const moved = patchItemFieldInDoc(doc, [0, 0], 'expense', 'paidAt', '2026-12-20');
  assert.equal(moved.content[0].content[0].attrs.fields.expense.paidAt, '2026-12-20');
  assert.equal(moved.content[0].content[0].attrs.fields.expense.amount, 50);
  const cleared = patchItemFieldInDoc(moved, [0, 0], 'expense', 'paidAt', null);
  assert.equal('paidAt' in cleared.content[0].content[0].attrs.fields.expense, false);
  assert.equal(cleared.content[0].content[0].attrs.fields.expense.amount, 50);
  assert.equal(patchItemFieldInDoc(doc, [9, 0], 'expense', 'paidAt', '2026-12-20'), null);
});
