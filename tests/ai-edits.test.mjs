import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({ configFile: false, appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
after(() => vite.close());
const E = await vite.ssrLoadModule('/src/lib/aiEdits.ts');
const { docText } = await vite.ssrLoadModule('/src/lib/content.ts');
const { referenceInline } = await vite.ssrLoadModule('/src/lib/markdown.ts');
const { insertMarkdown } = await vite.ssrLoadModule('/src/lib/insertMarkdown.ts');

const t = (text, marks) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const p = (...content) => ({ type: 'paragraph', content });
const task = (id, ...content) => ({ type: 'taskItem', attrs: { taskId: id, checked: false }, content: [p(...content)] });
const cell = (text, type = 'tableCell') => ({ type, content: [p(t(text))] });
const doc = (...content) => ({ type: 'doc', content });

test('replace_text works in a to-do item and across bold text', () => {
  const d = doc({ type: 'taskList', content: [task('t1', t('Call '), t('the bank', [{ type: 'bold' }]), t(' today'))] });
  const out = E.replaceTextInDoc(d, 'Call the bank', 'Email the bank');
  assert.equal(docText(out), 'Email the bank today');
  assert.equal(docText(d), 'Call the bank today', 'input untouched');
});

test('replace_text ignores emoji variation selectors and can pick one of several matches', () => {
  const d = doc(p(t('18 · 🛵\uFE0F 有開工（晚班）')), p(t('17')), p(t('17')));
  assert.equal(docText(E.replaceTextInDoc(d, '18 · 🛵 有開工', '18 · 🛵 沒開工')).split('\n')[0], '18 · 🛵 沒開工（晚班）');
  assert.throws(() => E.replaceTextInDoc(d, '17', '18'), /appears 2 times/);
  assert.equal(docText(E.replaceTextInDoc(d, '17', '18', 2)), '18 · 🛵\uFE0F 有開工（晚班）\n17\n18');
});

test('replace_text refuses to cut through a link or tag, and explains', () => {
  const d = doc(p(t('see '), { type: 'tag', attrs: { name: 'work' } }, t(' later')));
  assert.throws(() => E.replaceTextInDoc(d, 'see #work later', 'x'), /link, tag or date/);
  assert.equal(docText(E.replaceTextInDoc(d, 'later', 'soon')), 'see #work soon');
});

test('a task can be renamed and keeps its links and tags', () => {
  const d = doc({ type: 'taskList', content: [task('t1', t('Old'), { type: 'objectLink', attrs: { id: 'p1' } }), task('t2', t('Other'))] });
  const out = E.setTaskTextInDoc(d, 't1', 'New name');
  const line = out.content[0].content[0].content[0].content;
  assert.deepEqual(line.map((n) => n.type), ['text', 'text', 'objectLink']);
  assert.equal(line[0].text, 'New name');
  assert.equal(E.setTaskTextInDoc(d, 'missing', 'x'), null);
});

test('a table cell is set by table, row and column', () => {
  const table = { type: 'table', content: [{ type: 'tableRow', content: [cell('日', 'tableHeader'), cell('單')] }, { type: 'tableRow', content: [cell('17'), cell('17')] }] };
  const d = doc(p(t('17')), table);
  const out = E.setTableCellInDoc(d, { table: 1, row: 2, column: 2, text: '20' });
  assert.equal(out.content[1].content[1].content[1].content[0].content[0].text, '20');
  assert.equal(out.content[1].content[1].content[0].content[0].content[0].text, '17');
  assert.throws(() => E.setTableCellInDoc(d, { table: 2, row: 1, column: 1, text: 'x' }), /1 table/);
  assert.throws(() => E.setTableCellInDoc(d, { table: 1, row: 3, column: 1, text: 'x' }), /2 row/);
});

test('delete_block removes a block by index or one line by anchor', () => {
  const cal = { type: 'calendarBlock', attrs: { query: { source: 'type', type: 'pages-c1d3bf', field: '' } } };
  const d = doc(p(t('Intro')), cal, { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('only item'))] }] }, p(t('End')));
  assert.equal(E.deleteBlockInDoc(d, { index: 2 }).content.length, 3);
  const out = E.deleteBlockInDoc(d, { anchor: 'only item' });
  assert.deepEqual(out.content.map((n) => n.type), ['paragraph', 'calendarBlock', 'paragraph'], 'the emptied list goes too');
  assert.throws(() => E.deleteBlockInDoc(d, { index: 9 }), /4 block/);
  assert.throws(() => E.deleteBlockInDoc(d, { anchor: 'nope' }), /No line/);
});

test('get_note text shows blocks without text, and the outline numbers blocks and tables', () => {
  const cal = { type: 'calendarBlock', attrs: { query: { source: 'type', type: 'pages-c1d3bf', field: '' } } };
  const table = { type: 'table', content: [{ type: 'tableRow', content: [cell('a'), cell('b')] }] };
  const d = doc({ type: 'heading', attrs: { level: 2 }, content: [t('Plan')] }, cal, table, { type: 'blobImage', attrs: { blobId: 'b', alt: 'shot.png' } });
  assert.equal(E.docTextForAi(d), 'Plan\n[Calendar view: pages-c1d3bf]\na | b\n[Image: shot.png]');
  const outline = E.blockOutline(d);
  assert.deepEqual(outline.map((b) => [b.index, b.kind]), [[1, 'heading'], [2, 'calendar view'], [3, 'table'], [4, 'image']]);
  assert.equal(outline[2].table, 1);
  assert.equal(outline[2].columns, 2);
});

test('the date-bearing line copied from get_note works as an insertion anchor', () => {
  const d = doc(p(t('交租 '), { type: 'dateRef', attrs: { date: '2028-02-29' } }));
  const anchor = E.docTextForAi(d);
  assert.equal(anchor, '交租 @2028-02-29');
  assert.equal(E.docTextForAi(insertMarkdown(d, anchor, 'Receipt')), anchor + '\nReceipt');
});
test('the date-bearing line copied from get_note works as a delete anchor and appears in the outline', () => {
  const d = doc(p(t('交租 '), { type: 'dateRef', attrs: { date: '2028-02-29' } }), p(t('Other')));
  const anchor = E.docTextForAi(d).split('\n')[0];
  assert.equal(E.docTextForAi(E.deleteBlockInDoc(d, { anchor })), 'Other');
  assert.equal(E.blockOutline(d)[0].text, anchor);
});

test('get_note, outline, and anchors use the same syntax even with a native link and explicit ambiguous tag', () => {
  const d = doc(p(t('交租 '), { type: 'objectLink', attrs: { id: 'fixture' } }, t(' '), { type: 'tag', attrs: { name: 'fee' } }, t(' '), { type: 'dateRef', attrs: { date: '2028-02-29' } }));
  const anchor = E.docTextForAi(d);
  assert.equal(anchor, '交租 [[fixture]] #{fee} @2028-02-29');
  assert.equal(E.blockOutline(d)[0].text, anchor);
  assert.equal(E.docTextForAi(insertMarkdown(d, anchor, 'Receipt')), anchor + '\nReceipt');
  assert.equal(E.docTextForAi(E.deleteBlockInDoc(d, { anchor })), '');
});
test('exact replace converts escaped literal markers only when explicitly in Orbit mode', () => {
  const d = doc(p(t('Old')));
  const text = String.raw`\#支出 \@2028-02-29`;
  assert.equal(docText(E.replaceTextInDoc(d, 'Old', text)), text);
  assert.equal(docText(E.replaceTextInDoc(d, 'Old', text, undefined, referenceInline(text))), '#支出 @2028-02-29');
  const c = doc({ type: 'codeBlock', content: [t('Old')] });
  assert.equal(docText(E.replaceTextInDoc(c, 'Old', text, undefined, referenceInline(text))), text);
});
