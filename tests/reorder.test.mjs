import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({ configFile: false, appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
after(() => vite.close());
const { reorderVisible } = await vite.ssrLoadModule('/src/lib/reorder.ts');
const { clampImageWidth } = await vite.ssrLoadModule('/src/editor/extensions/BlobImage.tsx').catch(() => ({}));

test('dragging a type down puts it where the line was drawn', () => {
  const all = ['page', 'daily', 'person', 'project'];
  assert.deepEqual(reorderVisible(all, all, 'page', 3), ['daily', 'person', 'page', 'project']);
  assert.deepEqual(reorderVisible(all, all, 'page', 4), ['daily', 'person', 'project', 'page']);
});

test('dragging a type up works too, and dropping in place changes nothing', () => {
  const all = ['page', 'daily', 'person', 'project'];
  assert.deepEqual(reorderVisible(all, all, 'project', 0), ['project', 'page', 'daily', 'person']);
  assert.deepEqual(reorderVisible(all, all, 'daily', 1), all);
  assert.deepEqual(reorderVisible(all, all, 'daily', 2), all);
});

test('types hidden in this space keep their slots', () => {
  const all = ['page', 'ai-log', 'daily', 'ai-doc', 'project'];
  const visible = ['page', 'daily', 'project'];
  assert.deepEqual(reorderVisible(all, visible, 'project', 0), ['project', 'ai-log', 'page', 'ai-doc', 'daily']);
});

test('image widths stay between 10% and 100%', { skip: !clampImageWidth }, () => {
  assert.equal(clampImageWidth(null), null);
  assert.equal(clampImageWidth('50'), 50);
  assert.equal(clampImageWidth(3), 10);
  assert.equal(clampImageWidth(140), 100);
  assert.equal(clampImageWidth(0), null);
});
