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

const { cleanQuote, isWorkstation, MAX_WORKSTATION_QUOTE, workstationNotes, workstationTasks } = await vite.ssrLoadModule('/src/lib/workstation.ts');

const task = (id, over = {}) => ({ id, objectId: 'ws', text: id, done: false, status: 'open', kind: 'todo', createdAt: 1, updatedAt: 1, ...over });

test('a note is a workstation only when the flag is set', () => {
  assert.equal(isWorkstation({ workstation: { quote: '' } }), true);
  assert.equal(isWorkstation({ workstation: null }), false);
  assert.equal(isWorkstation({}), false);
  assert.equal(isWorkstation(undefined), false);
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
