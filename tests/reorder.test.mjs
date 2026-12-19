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

test('before a swap the held row tracks the pointer exactly, even for a fraction of a pixel', () => {
  assert.deepEqual(projectTypeDrag(boxes([32, 32, 32, 32]), 1, 9.5), { slot: 1, offsets: [0, 9.5, 0, 0] });
});

test('neighbours make precisely one full slot and reverse without hysteresis or feedback', () => {
  const rows = boxes([32, 32, 32, 32]);
  for (const [dy, slot, offsets] of [
    [48, 3, [0, 48, -32, -32]], [-16, 0, [32, -16, 0, 0]], [16, 2, [0, 16, -32, 0]],
    [0, 1, [0, 0, 0, 0]], [48, 3, [0, 48, -32, -32]],
  ]) assert.deepEqual(projectTypeDrag(rows, 1, dy), { slot, offsets });
});

test('groups with collections move and reserve their full measured heights; bounds are clamped', () => {
  const rows = boxes([32, 96, 32, 64]);
  assert.deepEqual(projectTypeDrag(rows, 1, 15), { slot: 1, offsets: [0, 15, 0, 0] });
  assert.deepEqual(projectTypeDrag(rows, 1, 999), { slot: 3, offsets: [0, 96, -96, -96] });
  assert.deepEqual(projectTypeDrag(rows, 1, -999), { slot: 0, offsets: [96, -32, 0, 0] });
  assert.equal(projectTypeDrag(rows, 2, -47).slot, 2);
  assert.equal(projectTypeDrag(rows, 2, -48).slot, 1);
});

test('for all slots the preview gap and saved order agree, retaining hidden type slots', () => {
  const visible = ['a', 'b', 'c', 'd'], all = ['a', '_', 'b', 'c', 'd'], rows = boxes([32, 64, 48, 32]);
  for (let from = 0; from < rows.length; from++) {
    for (let dy = -200; dy <= 200; dy += 2) {
      const { slot, offsets } = projectTypeDrag(rows, from, dy);
      const to = slot > from ? slot + 1 : slot;
      const persisted = reorderVisible(all, visible, visible[from], to);
      assert.equal(persisted[1], '_');
      const next = persisted.filter((id) => id !== '_');
      assert.equal(next.indexOf(visible[from]), slot);
      let top = rows[0].top;
      for (const id of next) {
        const i = visible.indexOf(id);
        if (i !== from) assert.equal(rows[i].top + offsets[i], top);
        top += rows[i].height;
      }
    }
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
