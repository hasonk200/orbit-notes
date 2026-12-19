import { Extension, type Editor } from '@tiptap/core';
import { Fragment, Slice, type Node as PMNode, type ResolvedPos } from '@tiptap/pm/model';
import { EditorState, Plugin, PluginKey, Selection, SelectionRange, TextSelection, type Transaction } from '@tiptap/pm/state';
import type { Mappable } from '@tiptap/pm/transform';
import { liftListItem, sinkListItem } from '@tiptap/pm/schema-list';
import type { EditorView } from '@tiptap/pm/view';
import { blocksToMarkdown } from '../../lib/markdown';
import { calendarTypeName } from './CalendarBlock';
import type { JSONContent } from '../../db/schema';
import { uid } from '../../lib/uid';

/**
 * Notion / SiYuan-style block selection.
 *
 * Selected blocks live in a real ProseMirror selection (one range per block, like the
 * table extension's CellSelection), so they survive scrolling, blur and remote edits,
 * and copy, cut, paste and undo work the way they do for text.
 */

export const LIST_TYPES = new Set(['bulletList', 'orderedList', 'taskList']);
export const ITEM_TYPES = new Set(['listItem', 'taskItem']);
/** Containers whose children can be selected one by one. Callouts, quotes and tables count as one block. */
const OPEN_CONTAINERS = new Set(['doc', 'blockGroup', 'toggle']);
/** Containers a new block group may be created in (list items hold their sub-items' group). */
const GROUP_CONTAINERS = new Set(['doc', 'toggle', 'callout', 'blockquote', 'blockGroup', 'listItem', 'taskItem']);

/** True when the node starting at `pos` is a block that can be selected on its own. */
export function isSelectableAt(doc: PMNode, pos: number): boolean {
  if (pos < 0 || pos >= doc.content.size) return false;
  const node = doc.nodeAt(pos);
  if (!node || !node.isBlock || LIST_TYPES.has(node.type.name)) return false;
  const $pos = doc.resolve(pos);
  const parent = $pos.parent;
  if (OPEN_CONTAINERS.has(parent.type.name)) return true;
  if (LIST_TYPES.has(parent.type.name)) return ITEM_TYPES.has(node.type.name);
  if (ITEM_TYPES.has(parent.type.name)) return $pos.index() >= 1;
  return false;
}

/** The innermost selectable block around a position (a list item, or a block in the note or a group). */
export function selectableBlockAt($pos: ResolvedPos): number | null {
  const doc = $pos.doc;
  // A position right in front of a block (e.g. from a click on a node view) picks that block.
  if ($pos.nodeAfter?.isBlock && isSelectableAt(doc, $pos.pos)) return $pos.pos;
  for (let d = $pos.depth; d > 0; d--) {
    const p = $pos.before(d);
    if (isSelectableAt(doc, p)) return p;
  }
  return null;
}

/** The selectable blocks directly inside a node, with lists unwrapped into their items. */
export function selectableChildren(node: PMNode, pos: number): { pos: number; node: PMNode }[] {
  const out: { pos: number; node: PMNode }[] = [];
  const isItem = ITEM_TYPES.has(node.type.name);
  if (!isItem && !OPEN_CONTAINERS.has(node.type.name)) return out;
  const start = node.type.name === 'doc' ? 0 : pos + 1;
  node.forEach((child, offset, index) => {
    if (isItem && index === 0) return;
    const cpos = start + offset;
    if (LIST_TYPES.has(child.type.name)) child.forEach((item, io) => out.push({ pos: cpos + 1 + io, node: item }));
    else out.push({ pos: cpos, node: child });
  });
  return out;
}

/** Every selectable block in document (reading) order. Pass `visible` to skip hidden ones. */
export function flatBlocks(doc: PMNode, visible?: (pos: number) => boolean): number[] {
  const out: number[] = [];
  const walk = (node: PMNode, pos: number) => {
    for (const c of selectableChildren(node, pos)) {
      if (visible && !visible(c.pos)) continue;
      out.push(c.pos);
      walk(c.node, c.pos);
    }
  };
  walk(doc, 0);
  return out;
}

/** Sort, de-duplicate, and drop blocks already covered by a selected ancestor. */
export function normalizeBlocks(doc: PMNode, blocks: readonly number[]): number[] {
  const sorted = [...new Set(blocks)].filter((p) => isSelectableAt(doc, p)).sort((a, b) => a - b);
  const out: number[] = [];
  let coverEnd = -1;
  for (const p of sorted) {
    if (p < coverEnd) continue;
    out.push(p);
    coverEnd = p + doc.nodeAt(p)!.nodeSize;
  }
  return out;
}

/** A collapsed position at the end of the text of a block, where typing continues. */
function caretIn(doc: PMNode, pos: number): ResolvedPos {
  const node = doc.nodeAt(pos)!;
  const end = pos + node.nodeSize;
  const found = Selection.findFrom(doc.resolve(end - 1), -1, true);
  if (found && found.head > pos && found.head < end) return found.$head;
  const fwd = Selection.findFrom(doc.resolve(pos), 1, true);
  if (fwd && fwd.head < end) return fwd.$head;
  return doc.resolve(pos);
}

export class BlockSelection extends Selection {
  /** The block a Shift+arrow or Shift+click extends from. */
  readonly anchorBlock: number;
  /** The block keyboard moves start from; typing continues at its end. */
  readonly headBlock: number;

  constructor($caret: ResolvedPos, ranges: SelectionRange[], anchorBlock: number, headBlock: number) {
    super($caret, $caret, ranges);
    // Hide the browser's caret and text highlight; the blocks get their own tint.
    this.visible = false;
    this.anchorBlock = anchorBlock;
    this.headBlock = headBlock;
  }

  /** Build a selection of the given blocks, or null when none of them can be selected. */
  static create(doc: PMNode, blocks: readonly number[], anchorBlock?: number, headBlock?: number): BlockSelection | null {
    const list = normalizeBlocks(doc, blocks);
    if (!list.length) return null;
    const ranges = list.map((p) => new SelectionRange(doc.resolve(p), doc.resolve(p + doc.nodeAt(p)!.nodeSize)));
    const head = headBlock != null && isSelectableAt(doc, headBlock) ? headBlock : list[list.length - 1];
    const anchor = anchorBlock != null && isSelectableAt(doc, anchorBlock) ? anchorBlock : list[0];
    const caretBlock = list.includes(head) ? head : list[list.length - 1];
    return new BlockSelection(caretIn(doc, caretBlock), ranges, anchor, head);
  }

  get blocks(): number[] {
    return this.ranges.map((r) => r.$from.pos);
  }

  map(doc: PMNode, mapping: Mappable): Selection {
    const blocks = mapBlockRanges(doc, mapping, this.ranges.map((r) => [r.$from.pos, r.$to.pos]));
    const sel = BlockSelection.create(doc, blocks, mapping.map(this.anchorBlock, 1), mapping.map(this.headBlock, 1));
    if (sel) return sel;
    const pos = Math.min(Math.max(0, mapping.map(this.$head.pos)), doc.content.size);
    return Selection.near(doc.resolve(pos));
  }

  content(): Slice {
    const doc = this.$from.doc;
    const nodes: PMNode[] = [];
    let list: PMNode | null = null;
    let items: PMNode[] = [];
    const flush = () => {
      if (list && items.length) nodes.push(list.copy(Fragment.from(items)));
      list = null;
      items = [];
    };
    for (const r of this.ranges) {
      const node = doc.nodeAt(r.$from.pos)!;
      const parent = r.$from.parent;
      if (ITEM_TYPES.has(node.type.name) && LIST_TYPES.has(parent.type.name)) {
        if (list !== parent) flush();
        list = parent;
        items.push(node);
      } else {
        flush();
        nodes.push(node);
      }
    }
    flush();
    return new Slice(Fragment.from(nodes), 0, 0);
  }

  replace(tr: Transaction, content: Slice = Slice.empty) {
    if (content.size) return super.replace(tr, content);
    deleteBlockRanges(tr, this.ranges.map((r) => ({ from: r.$from.pos, to: r.$to.pos })));
  }

  eq(other: Selection): boolean {
    return (
      other instanceof BlockSelection &&
      other.headBlock === this.headBlock &&
      other.ranges.length === this.ranges.length &&
      other.ranges.every((r, i) => r.$from.pos === this.ranges[i].$from.pos && r.$to.pos === this.ranges[i].$to.pos)
    );
  }

  toJSON() {
    return { type: 'orbitBlocks', blocks: this.blocks, anchor: this.anchorBlock, head: this.headBlock };
  }

  static fromJSON(doc: PMNode, json: { blocks?: number[]; anchor?: number; head?: number }): Selection {
    return BlockSelection.create(doc, json.blocks ?? [], json.anchor, json.head) ?? Selection.atStart(doc);
  }

  getBookmark() {
    return new BlockBookmark(this.ranges.map((r) => [r.$from.pos, r.$to.pos] as [number, number]), this.anchorBlock, this.headBlock);
  }
}

/**
 * Map selected block ranges through a change. A block stays selected while both of its edges
 * survive (attribute and text changes keep it; deleting it drops it).
 */
function mapBlockRanges(doc: PMNode, mapping: Mappable, ranges: [number, number][]): number[] {
  const out: number[] = [];
  for (const [from, to] of ranges) {
    const a = mapping.map(from, 1);
    const b = mapping.map(to, -1);
    const node = b > a ? doc.nodeAt(a) : null;
    if (node && a + node.nodeSize === b && isSelectableAt(doc, a)) out.push(a);
  }
  return out;
}

Selection.jsonID('orbitBlocks', BlockSelection);

/** Lets undo and redo bring a block selection back. */
class BlockBookmark {
  constructor(readonly ranges: [number, number][], readonly anchor: number, readonly head: number) {}
  map(mapping: Mappable): BlockBookmark {
    const ranges = this.ranges
      .map(([a, b]) => [mapping.map(a, 1), mapping.map(b, -1)] as [number, number])
      .filter(([a, b]) => b > a);
    return new BlockBookmark(ranges, mapping.map(this.anchor, 1), mapping.map(this.head, 1));
  }
  resolve(doc: PMNode): Selection {
    const blocks = this.ranges.filter(([a, b]) => doc.nodeAt(a)?.nodeSize === b - a).map(([a]) => a);
    return BlockSelection.create(doc, blocks, this.anchor, this.head) ?? Selection.near(doc.resolve(Math.min(Math.max(0, this.head), doc.content.size)));
  }
}

/* ------------------------------------------------------------------ */
/* Plugin state: the phone's "select blocks" mode                      */
/* ------------------------------------------------------------------ */

export const blockSelectKey = new PluginKey<{ mode: boolean }>('orbitBlockSelect');

export const isBlockSelection = (sel: Selection): sel is BlockSelection => sel instanceof BlockSelection;
export const inSelectMode = (state: EditorState) => !!blockSelectKey.getState(state)?.mode;

/* ------------------------------------------------------------------ */
/* Commands (ProseMirror style so they can be unit tested)             */
/* ------------------------------------------------------------------ */

type Dispatch = ((tr: Transaction) => void) | undefined;

/** Delete block ranges last to first, keeping the note non-empty. */
function deleteBlockRanges(tr: Transaction, ranges: { from: number; to: number }[]) {
  const sorted = [...ranges].sort((a, b) => b.from - a.from);
  const first = sorted[sorted.length - 1]?.from ?? 0;
  for (const r of sorted) tr.deleteRange(tr.mapping.map(r.from, 1), tr.mapping.map(r.to, -1));
  if (tr.doc.childCount === 0 || (tr.doc.content.size === 0 && tr.doc.type.schema.nodes.paragraph)) {
    tr.insert(0, tr.doc.type.schema.nodes.paragraph.create());
  }
  const at = Math.min(Math.max(0, tr.mapping.map(first, -1)), tr.doc.content.size);
  tr.setSelection(Selection.near(tr.doc.resolve(at), -1));
}

export function selectBlocks(state: EditorState, dispatch: Dispatch, blocks: readonly number[], anchor?: number, head?: number): boolean {
  const sel = BlockSelection.create(state.doc, blocks, anchor, head);
  if (!sel) return false;
  dispatch?.(state.tr.setSelection(sel));
  return true;
}

export function deleteSelectedBlocks(state: EditorState, dispatch: Dispatch): boolean {
  const sel = state.selection;
  if (!isBlockSelection(sel)) return false;
  if (dispatch) {
    const tr = state.tr;
    deleteBlockRanges(tr, sel.ranges.map((r) => ({ from: r.$from.pos, to: r.$to.pos })));
    dispatch(tr.scrollIntoView());
  }
  return true;
}

/** Selected blocks grouped into runs of neighbours that sit next to each other in the same parent. */
function contiguousRuns(sel: BlockSelection) {
  const runs: { from: number; to: number; nodes: PMNode[]; starts: number[] }[] = [];
  const doc = sel.$from.doc;
  for (const r of sel.ranges) {
    const node = doc.nodeAt(r.$from.pos)!;
    const last = runs[runs.length - 1];
    if (last && last.to === r.$from.pos) {
      last.to = r.$to.pos;
      last.nodes.push(node);
      last.starts.push(r.$from.pos);
    } else {
      runs.push({ from: r.$from.pos, to: r.$to.pos, nodes: [node], starts: [r.$from.pos] });
    }
  }
  return runs;
}

/** Duplicate every run of selected blocks right after itself, then select the copies. */
export function duplicateSelectedBlocks(state: EditorState, dispatch: Dispatch): boolean {
  const sel = state.selection;
  if (!isBlockSelection(sel)) return false;
  if (dispatch) {
    const tr = state.tr;
    const runs = contiguousRuns(sel);
    const created: { pos: number; step: number }[] = [];
    for (let i = runs.length - 1; i >= 0; i--) {
      const run = runs[i];
      const copies = run.nodes.map((n) => freshCopy(n));
      tr.insert(run.to, copies);
      let p = run.to;
      for (const c of copies) {
        created.push({ pos: p, step: tr.steps.length });
        p += c.nodeSize;
      }
    }
    const blocks = created.map((c) => tr.mapping.slice(c.step).map(c.pos, 1));
    const next = BlockSelection.create(tr.doc, blocks);
    if (next) tr.setSelection(next);
    dispatch(tr.scrollIntoView());
  }
  return true;
}

/** A copy whose task and group ids are new, so a duplicate is not mistaken for the original. */
function freshCopy(node: PMNode): PMNode {
  const json = node.toJSON() as JSONContent;
  const walk = (n: JSONContent) => {
    if (n.attrs) {
      if (n.type === 'taskItem' && 'taskId' in n.attrs) n.attrs = { ...n.attrs, taskId: uid() };
      if (n.type === 'blockGroup' && 'groupId' in n.attrs) n.attrs = { ...n.attrs, groupId: uid() };
    }
    n.content?.forEach(walk);
  };
  walk(json);
  return node.type.schema.nodeFromJSON(json);
}

/** Move one run of neighbouring selected blocks past the block above or below it. */
export function moveSelectedBlocks(state: EditorState, dispatch: Dispatch, dir: -1 | 1): boolean {
  const sel = state.selection;
  if (!isBlockSelection(sel)) return false;
  const runs = contiguousRuns(sel);
  if (runs.length !== 1) return true;
  const run = runs[0];
  const $from = state.doc.resolve(run.from);
  const parent = $from.parent;
  const firstIdx = $from.index();
  const lastIdx = firstIdx + run.nodes.length - 1;
  const j = dir < 0 ? firstIdx - 1 : lastIdx + 1;
  if (j < 0 || j >= parent.childCount) return true;
  const sibling = parent.child(j);
  if (dispatch) {
    const tr = state.tr.delete(run.from, run.to);
    const insertAt = dir < 0 ? run.from - sibling.nodeSize : run.from + sibling.nodeSize;
    tr.insert(insertAt, run.nodes);
    const shift = insertAt - run.from;
    const next = BlockSelection.create(
      tr.doc,
      run.starts.map((p) => p + shift),
      sel.anchorBlock + shift,
      sel.headBlock + shift,
    );
    if (next) tr.setSelection(next);
    dispatch(tr.scrollIntoView());
  }
  return true;
}

/** Run a text-selection command over a range and copy its steps into one transaction. */
function runOnRange(state: EditorState, from: number, to: number, cmd: (s: EditorState, d: (t: Transaction) => void) => boolean): Transaction | null {
  const temp = EditorState.create({ doc: state.doc, selection: TextSelection.create(state.doc, from, to) });
  let produced: Transaction | null = null;
  if (!cmd(temp, (t) => (produced = t)) || !produced) return null;
  const tr = state.tr;
  for (const step of (produced as Transaction).steps) tr.step(step);
  return tr;
}

/** Indent (or outdent) selected list items that sit next to each other in one list. */
export function indentSelectedBlocks(state: EditorState, dispatch: Dispatch, deeper: boolean): boolean {
  const sel = state.selection;
  if (!isBlockSelection(sel)) return false;
  const runs = contiguousRuns(sel);
  if (runs.length !== 1) return true;
  const run = runs[0];
  const first = state.doc.nodeAt(run.from)!;
  if (!ITEM_TYPES.has(first.type.name) || run.nodes.some((n) => n.type !== first.type)) return true;
  const textFrom = Selection.findFrom(state.doc.resolve(run.from), 1, true);
  const textTo = Selection.findFrom(state.doc.resolve(run.from + first.nodeSize - 1), -1, true);
  const lastStart = run.starts[run.starts.length - 1];
  const lastNode = state.doc.nodeAt(lastStart)!;
  const lastText = Selection.findFrom(state.doc.resolve(lastStart + 1), 1, true);
  if (!textFrom || !textTo || !lastText || lastText.head > lastStart + lastNode.nodeSize) return true;
  const cmd = deeper ? sinkListItem(first.type) : liftListItem(first.type);
  const tr = runOnRange(state, textFrom.head, lastText.head, cmd);
  if (!tr) return true;
  if (dispatch) {
    const blocks = run.starts.map((p) => tr.mapping.map(p + 1, 1) - 1);
    const next = BlockSelection.create(tr.doc, blocks);
    if (next) tr.setSelection(next);
    dispatch(tr.scrollIntoView());
  }
  return true;
}

/**
 * Split the children of the nearest group-able container around [from, to): blocks before,
 * the blocks to wrap, and blocks after. Lists that are only partly covered are split cleanly.
 */
export function partitionRange(doc: PMNode, firstBlock: number, lastBlock: number) {
  const lastNode = doc.nodeAt(lastBlock)!;
  const $a = doc.resolve(firstBlock);
  const $b = doc.resolve(lastBlock);
  let d = $a.sharedDepth(lastBlock + lastNode.nodeSize);
  d = Math.min(d, $a.depth, $b.depth);
  while (d > 0 && !GROUP_CONTAINERS.has($a.node(d).type.name)) d--;
  const container = $a.node(d);
  const cStart = d === 0 ? 0 : $a.start(d);
  const iFirst = $a.index(d);
  const iLast = $b.index(d);
  let offset = 0;
  for (let i = 0; i < iFirst; i++) offset += container.child(i).nodeSize;
  const topStart = cStart + offset;
  let topEnd = topStart;
  const outerBefore: PMNode[] = [];
  const innerNodes: PMNode[] = [];
  const outerAfter: PMNode[] = [];
  for (let i = iFirst; i <= iLast; i++) {
    const child = container.child(i);
    topEnd += child.nodeSize;
    if (!LIST_TYPES.has(child.type.name)) {
      innerNodes.push(child);
      continue;
    }
    const startIdx = i === iFirst && $a.depth > d ? $a.index(d + 1) : 0;
    const endIdx = i === iLast && $b.depth > d ? $b.index(d + 1) : child.childCount - 1;
    const before: PMNode[] = [];
    const mid: PMNode[] = [];
    const after: PMNode[] = [];
    child.forEach((item, _o, k) => (k < startIdx ? before : k <= endIdx ? mid : after).push(item));
    if (before.length) outerBefore.push(child.copy(Fragment.from(before)));
    if (mid.length) innerNodes.push(child.copy(Fragment.from(mid)));
    if (after.length) outerAfter.push(child.copy(Fragment.from(after)));
  }
  return { topStart, topEnd, outerBefore, innerNodes, outerAfter };
}

/** Wrap the selected blocks in one collapsible block group, and select the new group. */
export function groupSelectedBlocks(state: EditorState, dispatch: Dispatch): boolean {
  const sel = state.selection;
  const groupType = state.schema.nodes.blockGroup;
  if (!isBlockSelection(sel) || !groupType) return false;
  const blocks = sel.blocks;
  const { topStart, topEnd, outerBefore, innerNodes, outerAfter } = partitionRange(state.doc, blocks[0], blocks[blocks.length - 1]);
  if (!innerNodes.length) return false;
  if (innerNodes.length === 1 && innerNodes[0].type.name === 'blockGroup') return false;
  if (dispatch) {
    const group = groupType.create({ groupId: uid(), title: '', collapsed: false, groupTasks: true }, Fragment.from(innerNodes));
    const tr = state.tr.replaceWith(topStart, topEnd, Fragment.from([...outerBefore, group, ...outerAfter]));
    const groupPos = topStart + outerBefore.reduce((n, p) => n + p.nodeSize, 0);
    const next = BlockSelection.create(tr.doc, [groupPos]);
    if (next) tr.setSelection(next);
    dispatch(tr.scrollIntoView());
  }
  return true;
}

/** When exactly one block group is selected, put its blocks back in place. */
export function ungroupSelectedBlock(state: EditorState, dispatch: Dispatch): boolean {
  const sel = state.selection;
  if (!isBlockSelection(sel) || sel.ranges.length !== 1) return false;
  const pos = sel.blocks[0];
  const node = state.doc.nodeAt(pos);
  if (!node || node.type.name !== 'blockGroup') return false;
  if (dispatch) {
    const tr = state.tr.replaceWith(pos, pos + node.nodeSize, node.content);
    const starts: number[] = [];
    node.forEach((_c, offset) => starts.push(pos + offset));
    const next = BlockSelection.create(tr.doc, starts.filter((p) => isSelectableAt(tr.doc, p)));
    if (next) tr.setSelection(next);
    dispatch(tr.scrollIntoView());
  }
  return true;
}

/** The single selected block group, if that is the whole selection. */
export function selectedGroup(state: EditorState): { pos: number; node: PMNode } | null {
  const sel = state.selection;
  if (!isBlockSelection(sel) || sel.ranges.length !== 1) return null;
  const node = state.doc.nodeAt(sel.blocks[0]);
  return node?.type.name === 'blockGroup' ? { pos: sel.blocks[0], node } : null;
}

/** True when every selected block is a list or to-do item (so indenting makes sense). */
export function selectionIsListItems(state: EditorState): boolean {
  const sel = state.selection;
  return isBlockSelection(sel) && sel.ranges.every((r) => ITEM_TYPES.has(state.doc.nodeAt(r.$from.pos)?.type.name ?? ''));
}

/** Leave block selection with a caret at the end of the last block, ready to type. */
export function editSelectedBlock(state: EditorState, dispatch: Dispatch): boolean {
  const sel = state.selection;
  if (!isBlockSelection(sel)) return false;
  dispatch?.(state.tr.setSelection(TextSelection.near(sel.$head)));
  return true;
}

/** Markdown for the selected blocks, the way Orbit exports notes. */
export function selectionMarkdown(state: EditorState): string {
  const sel = state.selection;
  if (!isBlockSelection(sel)) return '';
  return blocksToMarkdown(sel.content().content.toJSON() as JSONContent[], { typeName: calendarTypeName }).trim();
}

/** HTML for the selected blocks, in the same format a Ctrl+C would put on the clipboard. */
export function selectionHTML(view: EditorView): string {
  const { dom } = view.serializeForClipboard(view.state.selection.content());
  return dom.innerHTML;
}

/** Put the selected blocks on the clipboard as rich text plus Markdown. */
export async function copySelectedBlocks(view: EditorView, markdownOnly = false): Promise<boolean> {
  const text = selectionMarkdown(view.state);
  if (!text && !view.state.selection.content().size) return false;
  try {
    if (!markdownOnly && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      const html = selectionHTML(view);
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' }),
        }),
      ]);
      return true;
    }
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Editor helpers                                                      */
/* ------------------------------------------------------------------ */

/** True when the block's element takes up space on screen (not folded away or zoomed out). */
export function blockIsVisible(view: EditorView, pos: number): boolean {
  const dom = view.nodeDOM(pos);
  const el = dom instanceof HTMLElement ? dom : dom?.parentElement;
  if (!el) return false;
  return el.getClientRects().length > 0 && !el.closest('[hidden]');
}

export function visibleFlatBlocks(view: EditorView): number[] {
  return flatBlocks(view.state.doc, (p) => blockIsVisible(view, p));
}

/** Blocks between two blocks (inclusive) in reading order, as Shift+click / Shift+arrow pick them. */
export function blocksBetween(view: EditorView, a: number, b: number): number[] {
  const flat = visibleFlatBlocks(view);
  let i = flat.indexOf(a);
  let j = flat.indexOf(b);
  if (i < 0 || j < 0) return [a, b];
  if (i > j) [i, j] = [j, i];
  return flat.slice(i, j + 1);
}

export function selectAllBlocks(view: EditorView): boolean {
  const flat = visibleFlatBlocks(view);
  const sel = BlockSelection.create(view.state.doc, flat, flat[0], flat[flat.length - 1]);
  if (!sel) return false;
  view.dispatch(view.state.tr.setSelection(sel));
  return true;
}

/** Turn the phone's "select blocks" mode on or off (optionally picking the block at the caret). */
export function setSelectMode(editor: Editor, on: boolean, pickCurrent = false) {
  const { state, view } = editor;
  const tr = state.tr.setMeta(blockSelectKey, { mode: on });
  if (on && pickCurrent && !isBlockSelection(state.selection)) {
    const pos = selectableBlockAt(state.selection.$from);
    const sel = pos == null ? null : BlockSelection.create(state.doc, [pos]);
    if (sel) tr.setSelection(sel);
  }
  if (!on && isBlockSelection(state.selection)) tr.setSelection(TextSelection.near(state.selection.$head));
  view.dispatch(tr);
  if (on) {
    view.dom.blur();
    (document.activeElement as HTMLElement | null)?.blur?.();
  }
}

/** Run a ProseMirror-style command against an editor. */
export function runBlockCommand(editor: Editor, cmd: (s: EditorState, d: Dispatch) => boolean) {
  return cmd(editor.state, (tr) => editor.view.dispatch(tr));
}

function moveHead(view: EditorView, dir: -1 | 1, extend: boolean): boolean {
  const sel = view.state.selection as BlockSelection;
  const flat = visibleFlatBlocks(view);
  const idx = flat.indexOf(sel.headBlock);
  const from = idx >= 0 ? idx : flat.indexOf(dir < 0 ? sel.blocks[0] : sel.blocks[sel.blocks.length - 1]);
  const nextIdx = Math.max(0, Math.min(flat.length - 1, from + dir));
  const next = flat[nextIdx];
  if (next == null) return true;
  const blocks = extend ? blocksBetween(view, sel.anchorBlock, next) : [next];
  const ns = BlockSelection.create(view.state.doc, blocks, extend ? sel.anchorBlock : next, next);
  if (ns) view.dispatch(view.state.tr.setSelection(ns).scrollIntoView());
  return true;
}

/* ------------------------------------------------------------------ */
/* Extensions                                                          */
/* ------------------------------------------------------------------ */

/** Keys while blocks are selected. Runs before the outliner so its Tab / move keys act on the blocks. */
export const BlockSelectionKeys = Extension.create({
  name: 'orbitBlockSelectionKeys',
  priority: 1100,

  addKeyboardShortcuts() {
    const ed = () => this.editor;
    const when = (fn: (view: EditorView) => boolean) => () => {
      const editor = ed();
      if (!isBlockSelection(editor.state.selection)) return false;
      return fn(editor.view);
    };
    const run = (cmd: (s: EditorState, d: Dispatch) => boolean) => when((view) => cmd(view.state, view.dispatch) || true);
    return {
      Escape: when((view) => {
        const sel = view.state.selection as BlockSelection;
        view.dispatch(view.state.tr.setSelection(TextSelection.near(sel.$head)).setMeta(blockSelectKey, { mode: false }));
        view.dom.blur();
        return true;
      }),
      ArrowUp: when((view) => moveHead(view, -1, false)),
      ArrowDown: when((view) => moveHead(view, 1, false)),
      'Shift-ArrowUp': when((view) => moveHead(view, -1, true)),
      'Shift-ArrowDown': when((view) => moveHead(view, 1, true)),
      ArrowLeft: run(editSelectedBlock),
      ArrowRight: run(editSelectedBlock),
      Enter: run(editSelectedBlock),
      Backspace: run(deleteSelectedBlocks),
      Delete: run(deleteSelectedBlocks),
      'Mod-d': run(duplicateSelectedBlocks),
      'Mod-a': when((view) => selectAllBlocks(view) || true),
      Tab: run((s, d) => indentSelectedBlocks(s, d, true)),
      'Shift-Tab': run((s, d) => indentSelectedBlocks(s, d, false)),
      'Mod-Shift-ArrowUp': run((s, d) => moveSelectedBlocks(s, d, -1)),
      'Mod-Shift-ArrowDown': run((s, d) => moveSelectedBlocks(s, d, 1)),
      'Alt-Shift-ArrowUp': run((s, d) => moveSelectedBlocks(s, d, -1)),
      'Alt-Shift-ArrowDown': run((s, d) => moveSelectedBlocks(s, d, 1)),
      'Mod-Alt-g': run((s, d) => ungroupSelectedBlock(s, d) || groupSelectedBlocks(s, d)),
    };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin<{ mode: boolean }>({
        key: blockSelectKey,
        state: {
          init: () => ({ mode: false }),
          apply(tr, prev) {
            const meta = tr.getMeta(blockSelectKey) as { mode: boolean } | undefined;
            return meta ? { mode: meta.mode } : prev;
          },
        },
        props: {
          editable: (state) => !blockSelectKey.getState(state)?.mode,
          attributes: (state): Record<string, string> => {
            const cls = [isBlockSelection(state.selection) ? 'has-block-selection' : '', blockSelectKey.getState(state)?.mode ? 'is-block-select-mode' : '']
              .filter(Boolean)
              .join(' ');
            return cls ? { class: cls } : {};
          },
          clipboardTextSerializer: (slice, view) => {
            if (!isBlockSelection(view.state.selection)) return '';
            return blocksToMarkdown(slice.content.toJSON() as JSONContent[], { typeName: calendarTypeName }).trim();
          },
          handleKeyDown(view, event) {
            if (!isBlockSelection(view.state.selection)) return false;
            // Typing a character continues writing at the end of the last selected block.
            if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
              view.dispatch(view.state.tr.setSelection(TextSelection.near((view.state.selection as BlockSelection).$head)));
            }
            return false;
          },
          handleDOMEvents: {
            mousedown(view, event) {
              const sel = view.state.selection;
              if (!isBlockSelection(sel)) return false;
              if (event.button === 2) {
                // Right-click on a selected block keeps the selection (the block menu opens instead).
                const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
                if (at && sel.ranges.some((r) => at.pos >= r.$from.pos && at.pos <= r.$to.pos)) {
                  event.preventDefault();
                  return true;
                }
                return false;
              }
              if (event.button !== 0) return false;
              const mod = event.metaKey || event.ctrlKey;
              if (!event.shiftKey && !mod) return false;
              const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
              const pos = hit ? selectableBlockAt(view.state.doc.resolve(hit.inside >= 0 ? hit.inside : hit.pos)) : null;
              if (pos == null) return false;
              event.preventDefault();
              let next: BlockSelection | null;
              if (event.shiftKey) next = BlockSelection.create(view.state.doc, blocksBetween(view, sel.anchorBlock, pos), sel.anchorBlock, pos);
              else {
                const has = sel.blocks.includes(pos);
                const blocks = has ? sel.blocks.filter((p) => p !== pos) : [...sel.blocks, pos];
                next = BlockSelection.create(view.state.doc, blocks, sel.anchorBlock, has ? sel.headBlock : pos);
              }
              view.dispatch(view.state.tr.setSelection(next ?? TextSelection.near(sel.$head)));
              return true;
            },
            click(view, event) {
              // In the phone's select mode a tap picks or unpicks a block instead of editing it.
              if (!blockSelectKey.getState(view.state)?.mode) return false;
              event.preventDefault();
              event.stopPropagation();
              const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
              if (!hit) return true;
              const pos = selectableBlockAt(view.state.doc.resolve(hit.inside >= 0 ? hit.inside : hit.pos));
              if (pos == null) return true;
              const sel = view.state.selection;
              const current = isBlockSelection(sel) ? sel.blocks : [];
              const has = current.includes(pos);
              const blocks = has ? current.filter((p) => p !== pos) : [...current, pos];
              const next = BlockSelection.create(view.state.doc, blocks, blocks[0], pos);
              view.dispatch(view.state.tr.setSelection(next ?? TextSelection.near(view.state.doc.resolve(pos))));
              return true;
            },
          },
        },
      }),
    ];
  },
});

/**
 * Esc in text selects the block around the caret, and Ctrl+A picks the block's text
 * first and every block on the second press. Low priority, so open menus get Esc first.
 */
export const BlockSelectionEntry = Extension.create({
  name: 'orbitBlockSelectionEntry',
  priority: 50,

  addKeyboardShortcuts() {
    return {
      Escape: () => {
        const { state, view } = this.editor;
        if (isBlockSelection(state.selection) || !view.editable) return false;
        const pos = selectableBlockAt(state.selection.$from);
        if (pos == null) return false;
        return selectBlocks(state, view.dispatch, [pos]);
      },
      'Mod-a': () => {
        const { state, view } = this.editor;
        const sel = state.selection;
        if (isBlockSelection(sel)) return selectAllBlocks(view);
        if (!(sel instanceof TextSelection) || !sel.$from.sameParent(sel.$to) || !sel.$from.parent.isTextblock) return selectAllBlocks(view);
        const start = sel.$from.start();
        const end = sel.$from.end();
        if (sel.from === start && sel.to === end) return selectAllBlocks(view);
        view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, start, end)));
        return true;
      },
    };
  },
});
