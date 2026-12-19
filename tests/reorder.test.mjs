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

const { projectTypeDrag } = await vite.ssrLoadModule('/src/lib/reorder.ts');
const boxes = (heights) => {
  let top = 100;
  return heights.map((height) => { const box = { top, height }; top += height; return box; });
};

test('only the empty shadow tracks the pointer, including fractional deltas', () => {
  assert.deepEqual(projectTypeDrag(boxes([32, 32, 32, 32]), 1, 9.5), { slot: 1, shadowY: 9.5, edge: null });
});

test('the target cue is before an upward destination and after a downward destination', () => {
  const rows = boxes([32, 32, 32, 32]);
  for (const [dy, slot, edge] of [[48, 3, 'after'], [-16, 0, 'before'], [16, 2, 'after'], [0, 1, null]])
    assert.deepEqual(projectTypeDrag(rows, 1, dy), { slot, shadowY: dy, edge });
});

test('clamp the shadow to the visible list even for an expanded collection group', () => {
  const rows = boxes([32, 96, 32, 64]);
  assert.deepEqual(projectTypeDrag(rows, 1, 999), { slot: 3, shadowY: 96, edge: 'after' });
  assert.deepEqual(projectTypeDrag(rows, 1, -999), { slot: 0, shadowY: -32, edge: 'before' });
  assert.equal(projectTypeDrag(rows, 2, -47).slot, 2);
  assert.equal(projectTypeDrag(rows, 2, -48).slot, 1);
});

test('the insertion cue and eventual saved order agree, retaining hidden type slots', () => {
  const visible = ['a', 'b', 'c', 'd'], all = ['a', '_', 'b', 'c', 'd'], rows = boxes([32, 64, 48, 32]);
  for (let from = 0; from < rows.length; from++) for (let dy = -200; dy <= 200; dy += 2) {
    const { slot, edge } = projectTypeDrag(rows, from, dy);
    const persisted = reorderVisible(all, visible, visible[from], edge === 'after' ? slot + 1 : slot);
    assert.equal(persisted[1], '_');
    assert.equal(persisted.filter(id => id !== '_').indexOf(visible[from]), slot);
  }
});

test('tiny pointer wobbles at the slot edge do not flicker; intentional reversals still work', () => {
  const rows = boxes([32, 32, 32, 32]);
  let last = 1;
  for (const [dy, target] of [[18, 1], [19, 2], [16, 2], [13, 2], [12, 1], [-18, 1], [-19, 0], [-15, 0], [-12, 1], [90, 3], [-90, 0]]) {
    const { slot } = projectTypeDrag(rows, 1, dy, last);
    assert.equal(slot, target, `pointer at ${dy} from slot ${last}`);
    last = slot;
  }
});
