import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({ configFile: false, appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
after(() => vite.close());
const { isPrivate, privacyMark } = await vite.ssrLoadModule('/src/lib/privacy.ts');
const { normalizeRoutine } = await vite.ssrLoadModule('/src/lib/routineRules.ts');
const { BUILTIN_TYPES } = await vite.ssrLoadModule('/src/lib/builtinTypes.ts');
const seed = await vite.ssrLoadModule('/src/db/seed.ts');

test('only an explicit private: true locks a note or routine', () => {
  assert.equal(isPrivate({ private: true }), true);
  for (const value of [{}, { private: false }, { private: 'true' }, { private: 1 }, null, undefined]) assert.equal(isPrivate(value), false);
  assert.deepEqual(privacyMark(true), { private: true });
  assert.deepEqual(privacyMark(false), {});
});

test('tidying a routine keeps the lock, and drops the mark once unlocked', () => {
  const base = { id: 'r', title: 'Diary', cadence: 'daily', completions: {}, order: 0, createdAt: 1, updatedAt: 1 };
  assert.equal(normalizeRoutine({ ...base, private: true }).private, true);
  assert.equal('private' in normalizeRoutine({ ...base, private: false }), false);
  assert.equal('private' in normalizeRoutine(base), false);
});

test('the built-in types the API falls back on are the ones the app seeds', () => {
  assert.equal(seed.BUILTIN_TYPES, BUILTIN_TYPES);
  assert.deepEqual(BUILTIN_TYPES.find((t) => t.id === 'project').properties.map((p) => p.key), ['status', 'start', 'due', 'people']);
});
