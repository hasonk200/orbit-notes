import type { JSONContent } from '../db/schema';
import { docText, nodeText } from './content';

/**
 * Small, exact edits AI apps make through the Orbit API: replace a piece of text, change a task's
 * text, set one table cell, delete one block. Each returns a new document and leaves the input as
 * it was. Problems throw an EditError the API turns into a clear message.
 */
export class EditError extends Error {
  constructor(public status: 400 | 404 | 409, message: string) {
    super(message);
  }
}

const TEXTBLOCKS = new Set(['paragraph', 'heading', 'codeBlock']);
const LISTS = new Set(['bulletList', 'orderedList', 'taskList']);
const ITEMS = new Set(['listItem', 'taskItem']);
/** Emoji presentation selectors: the same emoji can be saved with or without them. */
const VARIATION = /[\uFE0E\uFE0F]/;

type Piece = { node: JSONContent | null; start: number; end: number };
type Block = { node: JSONContent; text: string; pieces: Piece[] };
type Match = { block: Block; start: number; end: number; clean: boolean };

function blocksOf(doc: JSONContent): Block[] {
  const out: Block[] = [];
  const visit = (node: JSONContent) => {
    for (const child of node.content ?? []) {
      if (TEXTBLOCKS.has(child.type ?? '')) {
        let text = '';
        const pieces: Piece[] = [];
        for (const inline of child.content ?? []) {
          const value = inline.type === 'text' ? inline.text ?? '' : nodeText(inline, (key) => `[[${key}]]`);
          pieces.push({ node: inline.type === 'text' ? inline : null, start: text.length, end: text.length + value.length });
          text += value;
        }
        out.push({ node: child, text, pieces });
      } else visit(child);
    }
  };
  visit(doc);
  return out;
}

/** The text with variation selectors dropped, and where each kept character came from. */
function loose(value: string) {
  let text = '';
  const from: number[] = [];
  for (let i = 0; i < value.length; i++) {
    if (VARIATION.test(value[i])) continue;
    text += value[i];
    from.push(i);
  }
  return { text, from };
}

function findMatches(blocks: Block[], needle: string): Match[] {
  const want = loose(needle).text;
  if (!want) return [];
  const matches: Match[] = [];
  for (const block of blocks) {
    const hay = loose(block.text);
    let at = hay.text.indexOf(want);
    while (at !== -1) {
      const start = hay.from[at];
      let end = hay.from[at + want.length - 1] + 1;
      while (end < block.text.length && VARIATION.test(block.text[end])) end++;
      // A match may cross formatting (several text nodes) but not a link, tag or date chip.
      const clean = block.pieces.every((p) => p.node || p.end <= start || p.start >= end);
      matches.push({ block, start, end, clean });
      at = hay.text.indexOf(want, at + 1);
    }
  }
  return matches;
}

function applyMatch({ block, start, end }: Match, to: string, rich?: JSONContent[]) {
  // Never insert an atom into code or an existing hyperlink.
  const refs = rich?.some(n => n.type !== 'text') && block.node.type !== 'codeBlock' &&
    !block.pieces.some(p => p.start < end && p.end > start && p.node?.marks?.some(m => m.type === 'code' || m.type === 'link')) ? rich : undefined;
  const inline = block.node.content ?? [];
  const next: JSONContent[] = [];
  let placed = false;
  block.pieces.forEach((piece, i) => {
    const node = inline[i];
    if (piece.end <= start || piece.start >= end || !piece.node) {
      next.push(node);
      return;
    }
    const value = node.text ?? '';
    const head = start > piece.start ? value.slice(0, start - piece.start) : '';
    const tail = end < piece.end ? value.slice(end - piece.start) : '';
    if (!placed && refs) {
      if (head) next.push({ ...node, text: head });
      next.push(...refs.map(n => ({ ...n, ...(node.marks ? { marks: node.marks } : {}) })));
      if (tail) next.push({ ...node, text: tail });
    } else {
      const text = head + (placed ? '' : to) + tail;
      if (text) next.push({ ...node, text });
    }
    placed = true;
  });
  if (next.length) block.node.content = next;
  else delete block.node.content;
}

/**
 * Replace one piece of text. It may cross bold or italic text (several text nodes) and ignores
 * emoji variation selectors, but must stay inside one line. With `occurrence` (1 = first) it picks
 * one of several matches in reading order.
 */
export function replaceTextInDoc(doc: JSONContent, from: string, to: string, occurrence?: number, rich?: JSONContent[]): JSONContent {
  if (/[\r\n]/.test(to)) throw new EditError(400, 'To add new lines, use update_note with insert_text (or append_to_note for the end of the note).');
  const next = structuredClone(doc);
  const matches = findMatches(blocksOf(next), from);
  if (!matches.length) {
    throw new EditError(409, from.includes('\n')
      ? 'replace_text works inside one line. Replace each line separately, or use delete_block and insert_text.'
      : 'That text is not in the note. Read the note again and copy the text exactly (a match cannot run across two lines).');
  }
  let match: Match;
  if (occurrence !== undefined) {
    if (occurrence > matches.length) throw new EditError(409, `The text appears only ${matches.length} time(s) in the note.`);
    match = matches[occurrence - 1];
  } else {
    if (matches.length > 1) throw new EditError(409, `The text appears ${matches.length} times in the note. Use a longer fragment, or pass occurrence (1 = first in reading order).`);
    match = matches[0];
  }
  if (!match.clean) throw new EditError(409, 'The text runs across a link, tag or date. Replace only the plain text before or after it.');
  applyMatch(match, to, rich);
  return next;
}

/** Find the line that holds the task: a to-do item's first paragraph, or a line with a task tag. */
function taskLine(node: JSONContent, taskId: string): JSONContent | null {
  for (const child of node.content ?? []) {
    if (child.type === 'taskItem' && child.attrs?.taskId === taskId) {
      return child.content?.find((c) => c.type === 'paragraph') ?? null;
    }
    if (TEXTBLOCKS.has(child.type ?? '') && child.content?.some((c) => c.type === 'tag' && c.attrs?.taskId === taskId)) return child;
    const hit = taskLine(child, taskId);
    if (hit) return hit;
  }
  return null;
}

/**
 * Change the text of a task. Links, tags and dates on the line are kept, after the new text; only
 * the plain words (and their bold or italic) are replaced. Returns null when there is no such task.
 */
export function setTaskTextInDoc(doc: JSONContent, taskId: string, text: string, rich?: JSONContent[]): JSONContent | null {
  const value = text.trim();
  if (!value) throw new EditError(400, 'The task text cannot be empty.');
  if (/[\r\n]/.test(value)) throw new EditError(400, 'A task is one line of text.');
  const next = structuredClone(doc);
  const line = taskLine(next, taskId);
  if (!line) return null;
  const kept = (line.content ?? []).filter((c) => c.type !== 'text' && c.type !== 'hardBreak');
  const inserted = (rich ?? [{ type: 'text', text: value }]).map(n => {
    const attr = n.type === 'tag' ? 'name' : n.type === 'objectLink' ? 'id' : n.type === 'dateRef' ? 'date' : null;
    const i = attr ? kept.findIndex(k => k.type === n.type && k.attrs?.[attr] === n.attrs?.[attr]) : -1;
    return i < 0 ? n : kept.splice(i, 1)[0]; // keep task IDs, due dates and other native attrs
  });
  line.content = [...inserted, ...kept.flatMap((c) => [{ type: 'text', text: ' ' }, c])];
  return next;
}

function tablesOf(doc: JSONContent): JSONContent[] {
  const out: JSONContent[] = [];
  const visit = (node: JSONContent) => {
    for (const child of node.content ?? []) {
      if (child.type === 'table') out.push(child);
      else visit(child);
    }
  };
  visit(doc);
  return out;
}

/** Set one table cell's text. table, row and column count from 1; the header row is row 1. */
export function setTableCellInDoc(doc: JSONContent, at: { table: number; row: number; column: number; text: string }, rich?: JSONContent[]): JSONContent {
  if (/[\r\n]/.test(at.text)) throw new EditError(400, 'A table cell holds one line of text.');
  const next = structuredClone(doc);
  const tables = tablesOf(next);
  const table = tables[at.table - 1];
  if (!table) throw new EditError(404, tables.length ? `The note has ${tables.length} table(s).` : 'The note has no tables.');
  const rows = table.content ?? [];
  const row = rows[at.row - 1];
  if (!row) throw new EditError(404, `Table ${at.table} has ${rows.length} row(s), counting the header row as row 1.`);
  const cells = row.content ?? [];
  const cell = cells[at.column - 1];
  if (!cell) throw new EditError(404, `Row ${at.row} of table ${at.table} has ${cells.length} column(s).`);
  const value = at.text.trim();
  cell.content = [value ? { type: 'paragraph', content: rich ?? [{ type: 'text', text: value }] } : { type: 'paragraph' }];
  return next;
}

type Step = { parent: JSONContent; index: number };

/** Drop lists and items that a delete left empty, so no stray bullet stays behind. */
function pruneEmpty(node: JSONContent) {
  if (!node.content) return;
  node.content.forEach(pruneEmpty);
  node.content = node.content.filter((c) => {
    if (LISTS.has(c.type ?? '')) return !!c.content?.length;
    if (ITEMS.has(c.type ?? '')) return !!c.content?.length;
    return true;
  });
}

/**
 * Delete one block. Either `index`, a top-level block number from get_note's blocks list (works for
 * tables, calendar views, images and anything else), or `anchor`, a fragment of exactly one line
 * (paragraph, heading, list or to-do item; deleting an item also removes what is nested under it).
 */
export function deleteBlockInDoc(doc: JSONContent, target: { index?: number; anchor?: string }): JSONContent {
  const next = structuredClone(doc);
  const top = next.content ?? [];
  if (target.index !== undefined) {
    if (target.index < 1 || target.index > top.length) throw new EditError(404, `The note has ${top.length} block(s); see blocks in get_note.`);
    top.splice(target.index - 1, 1);
  } else {
    const anchor = target.anchor ?? '';
    const hits: Step[][] = [];
    const visit = (node: JSONContent, path: Step[]) => {
      (node.content ?? []).forEach((child, index) => {
        const here = [...path, { parent: node, index }];
        if (TEXTBLOCKS.has(child.type ?? '')) {
          if (loose(nodeText(child)).text.includes(loose(anchor).text)) hits.push(here);
          return;
        }
        visit(child, here);
      });
    };
    visit(next, []);
    if (!hits.length) throw new EditError(409, 'No line in the note contains the anchor text.');
    if (hits.length > 1) throw new EditError(409, `The anchor text appears in ${hits.length} lines. Use a longer fragment, or delete by index.`);
    const path = hits[0];
    if (path.some((s) => s.parent.type === 'tableCell' || s.parent.type === 'tableHeader')) {
      throw new EditError(409, 'That text is inside a table. Delete the whole table by its index from get_note’s blocks, or use set_table_cell to clear the cell.');
    }
    const line = path[path.length - 1];
    const itemStep = path[path.length - 2];
    const item = itemStep?.parent.content?.[itemStep.index];
    if (item && ITEMS.has(item.type ?? '') && line.index === 0) itemStep.parent.content!.splice(itemStep.index, 1);
    else line.parent.content!.splice(line.index, 1);
    pruneEmpty(next);
  }
  if (!next.content?.length) next.content = [{ type: 'paragraph' }];
  return next;
}

/** A one-line stand-in for a block that has no text of its own, so AI apps know it is there. */
function placeholder(node: JSONContent): string | null {
  const q = node.attrs?.query ?? {};
  const source = q.source === 'tag' ? `#${q.tag ?? ''}` : q.type || 'not set';
  switch (node.type) {
    case 'calendarBlock':
      return `[Calendar view: ${source}${q.field ? `, by ${q.field === 'note' ? 'note date' : q.field}` : ''}]`;
    case 'liveSearch':
      return `[Live search: ${source}]`;
    case 'blobImage':
      return `[Image${node.attrs?.alt ? `: ${node.attrs.alt}` : ''}]`;
    case 'horizontalRule':
      return '[Divider]';
    default:
      return null;
  }
}

const kindName: Record<string, string> = {
  paragraph: 'paragraph', heading: 'heading', bulletList: 'bullet list', orderedList: 'numbered list', taskList: 'to-do list',
  blockquote: 'quote', codeBlock: 'code', table: 'table', callout: 'callout', toggle: 'toggle', blockGroup: 'group',
  calendarBlock: 'calendar view', liveSearch: 'live search', blobImage: 'image', horizontalRule: 'divider',
};

/** Swap blocks without text for their placeholders (at any depth). */
function withPlaceholders(node: JSONContent): JSONContent {
  if (node.type === 'dateRef') return { type: 'text', text: '@' + String(node.attrs?.date ?? '') };
  if (!node.content) return node;
  return {
    ...node,
    content: node.content.map((child) => {
      const label = placeholder(child);
      return label ? { type: 'paragraph', content: [{ type: 'text', text: label }] } : withPlaceholders(child);
    }),
  };
}

/** Note text for AI apps, with a placeholder line for each calendar view, live search, image or divider. */
export function docTextForAi(doc: JSONContent | undefined, titleOf?: (id: string) => string): string {
  return doc ? docText(withPlaceholders(doc), titleOf) : '';
}

/** The note's top-level blocks, numbered from 1, for delete_block and for finding tables. */
export function blockOutline(doc: JSONContent | undefined, titleOf?: (id: string) => string, limit = 200) {
  let tablesBefore = 0;
  return (doc?.content ?? []).slice(0, limit).map((node, i) => {
    const text = placeholder(node) ?? nodeText(node, titleOf).replace(/\s+/g, ' ').trim();
    const tableNo = tablesBefore + 1;
    tablesBefore += node.type === 'table' ? 1 : tablesOf(node).length;
    return {
      index: i + 1,
      kind: kindName[node.type ?? ''] ?? node.type ?? 'block',
      ...(node.type === 'heading' ? { level: node.attrs?.level ?? 1 } : {}),
      ...(node.type === 'table' ? { table: tableNo, rows: node.content?.length ?? 0, columns: node.content?.[0]?.content?.length ?? 0 } : {}),
      text: text.length > 80 ? text.slice(0, 79) + '…' : text,
    };
  });
}
