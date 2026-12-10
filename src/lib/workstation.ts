import type { JSONContent, LinkRec, Obj, TaskRec } from '../db/schema';
import { assignTaskIds } from './content';

/**
 * A workstation is an ordinary note shown as a dashboard: its cover becomes a banner with a
 * short quote, and above the note body it shows a few blocks (this week, quick links, the note's
 * open to-dos and the notes it links to). The blocks can be moved, folded and hidden; their
 * layout is saved on the note, so it syncs with it. Only that note changes; the rest of Orbit
 * looks the same.
 */
export interface Workstation {
  quote?: string;
  layout?: Partial<WorkstationLayout>;
  /** Set when the view is turned off, so turning it back on keeps the quote and the layout. */
  off?: boolean;
}

export const isWorkstation = (o: Pick<Obj, 'workstation'> | null | undefined) => !!o?.workstation && !o.workstation.off;

/** Turn the view on or off. Turning it off keeps the quote and the layout for next time. */
export function toggleWorkstation(w: Workstation | null | undefined): Workstation {
  if (w && !w.off) return { ...w, off: true };
  const next: Workstation = { ...(w ?? {}) };
  delete next.off;
  return next;
}

/** Longest quote we keep, so the banner never turns into a paragraph. */
export const MAX_WORKSTATION_QUOTE = 160;

export function cleanQuote(raw: string) {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_WORKSTATION_QUOTE);
}

// ---------- blocks and their layout ----------

export type WorkstationBlock = 'week' | 'links' | 'todos' | 'notes';
/** Wide screens show two columns: a narrow side column on the left and the main column. */
export type WorkstationColumn = 'side' | 'main';

export const WORKSTATION_BLOCKS: readonly WorkstationBlock[] = ['week', 'links', 'todos', 'notes'];
const DEFAULT_SIDE: readonly WorkstationBlock[] = ['week', 'links'];

export interface WorkstationLayout {
  /** Every block, top to bottom. A narrow screen shows them in this order in one column. */
  order: WorkstationBlock[];
  /** Blocks in the side column on wide screens; the others are in the main column. */
  side: WorkstationBlock[];
  hidden: WorkstationBlock[];
  collapsed: WorkstationBlock[];
}

const isBlock = (v: unknown): v is WorkstationBlock => typeof v === 'string' && (WORKSTATION_BLOCKS as readonly string[]).includes(v);
const blockList = (v: unknown): WorkstationBlock[] => (Array.isArray(v) ? [...new Set(v.filter(isBlock))] : []);

export function defaultLayout(): WorkstationLayout {
  return { order: [...WORKSTATION_BLOCKS], side: [...DEFAULT_SIDE], hidden: [], collapsed: [] };
}

/**
 * A complete, clean layout from whatever was saved (or synced from an older or newer app):
 * unknown names and repeats are dropped, and blocks missing from the order are added at the end.
 */
export function normalizeLayout(raw: unknown): WorkstationLayout {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const order = blockList(r.order);
  for (const b of WORKSTATION_BLOCKS) if (!order.includes(b)) order.push(b);
  const side = Array.isArray(r.side) ? blockList(r.side) : [...DEFAULT_SIDE];
  return { order, side: order.filter((b) => side.includes(b)), hidden: blockList(r.hidden), collapsed: blockList(r.collapsed) };
}

export const columnOf = (l: WorkstationLayout, id: WorkstationBlock): WorkstationColumn => (l.side.includes(id) ? 'side' : 'main');

/** The blocks shown, top to bottom: in one column on wide screens, or all of them (column null) on narrow ones. */
export function visibleBlocks(l: WorkstationLayout, column: WorkstationColumn | null = null) {
  return l.order.filter((b) => !l.hidden.includes(b) && (column === null || columnOf(l, b) === column));
}

/** Where a dragged block lands: in a column (null on narrow screens), right before a block, or at the end when before is null. */
export interface DropTarget {
  column: WorkstationColumn | null;
  before: WorkstationBlock | null;
}

/** Move a block to a drop target. Dropping it where it already is gives the same layout back. */
export function moveBlock(l: WorkstationLayout, id: WorkstationBlock, to: DropTarget): WorkstationLayout {
  if (to.before === id) return l;
  const column = to.column ?? columnOf(l, id);
  const side = new Set(l.side);
  if (column === 'side') side.add(id);
  else side.delete(id);
  const rest = l.order.filter((b) => b !== id);
  let at: number;
  if (to.before && rest.includes(to.before)) at = rest.indexOf(to.before);
  else {
    // The end of the column: right after its last block, or the very end when it has none.
    const inColumn = to.column === null ? rest : rest.filter((b) => side.has(b) === (column === 'side'));
    at = inColumn.length ? rest.indexOf(inColumn[inColumn.length - 1]) + 1 : rest.length;
  }
  const order = [...rest.slice(0, at), id, ...rest.slice(at)];
  return { ...l, order, side: order.filter((b) => side.has(b)) };
}

/**
 * Move a block one place up (-1) or down (1) among the blocks shown with it: its own column on
 * wide screens, the single column on narrow ones. At the top or bottom nothing changes.
 */
export function stepBlock(l: WorkstationLayout, id: WorkstationBlock, dir: -1 | 1, narrow: boolean): WorkstationLayout {
  const list = visibleBlocks(l, narrow ? null : columnOf(l, id));
  const i = list.indexOf(id);
  const other = list[i + dir];
  if (i < 0 || !other) return l;
  const rest = l.order.filter((b) => b !== id);
  const j = rest.indexOf(other) + (dir > 0 ? 1 : 0);
  return { ...l, order: [...rest.slice(0, j), id, ...rest.slice(j)] };
}

/** Fold or unfold a block (key 'collapsed'), or hide or show it again (key 'hidden'). */
export function toggleBlock(l: WorkstationLayout, key: 'hidden' | 'collapsed', id: WorkstationBlock): WorkstationLayout {
  const list = l[key].includes(id) ? l[key].filter((b) => b !== id) : [...l[key], id];
  return { ...l, [key]: l.order.filter((b) => list.includes(b)) };
}

export function sameLayout(a: WorkstationLayout, b: WorkstationLayout) {
  const key = (l: WorkstationLayout) => JSON.stringify(normalizeLayout(l));
  return key(a) === key(b);
}

export const isDefaultLayout = (l: WorkstationLayout) => sameLayout(l, defaultLayout());

// ---------- what the blocks show ----------

/**
 * Open to-dos that belong to the workstation: those written in the note itself and those
 * elsewhere that point to it (their context). Dated ones first (oldest date first), then the rest, newest first.
 */
export function workstationTasks(id: string, tasks: TaskRec[], objMap: Map<string, Pick<Obj, 'deletedAt'>>) {
  const open: TaskRec[] = [];
  let done = 0;
  for (const t of tasks) {
    if (!t.text.trim()) continue;
    if (t.objectId !== id && t.contextId !== id) continue;
    const src = objMap.get(t.objectId);
    if (!src || src.deletedAt) continue;
    if (t.done) done++;
    else open.push(t);
  }
  open.sort((a, b) => {
    if (a.due && b.due) return a.due.localeCompare(b.due) || a.createdAt - b.createdAt;
    if (a.due) return -1;
    if (b.due) return 1;
    return b.createdAt - a.createdAt;
  });
  return { open, done };
}

/** Notes the workstation links to (in its text or its properties), most recently edited first. Day notes are left out. */
export function workstationNotes<T extends Pick<Obj, 'id' | 'typeId' | 'deletedAt' | 'updatedAt'>>(id: string, links: Pick<LinkRec, 'fromId' | 'toId'>[], objMap: Map<string, T>): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const l of links) {
    if (l.fromId !== id || l.toId === id || seen.has(l.toId)) continue;
    seen.add(l.toId);
    const o = objMap.get(l.toId);
    if (!o || o.deletedAt || o.typeId === 'daily') continue;
    out.push(o);
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

// ---------- project diary: 「今日日記」 writes a section in the day's note ----------

const plain = (n: JSONContent) => (n.content ?? []).map((c) => c.text ?? '').join('').trim();
/** The blocks under a heading up to the next heading of the same or a higher level, as [start, end) indexes. */
function sectionAt(blocks: JSONContent[], name: string): [number, number] | null {
  const i = blocks.findIndex((b) => b.type === 'heading' && plain(b) === name.trim());
  if (i < 0) return null;
  const level = blocks[i].attrs?.level ?? 1;
  const j = blocks.findIndex((b, k) => k > i && b.type === 'heading' && (b.attrs?.level ?? 1) <= level);
  return [i, j < 0 ? blocks.length : j];
}

/** A project opts in with a 「日記範本」 heading: the blocks under it are the template. Null when it has none. */
export function diaryTemplate(doc: JSONContent | undefined): JSONContent[] | null {
  const blocks = doc?.content ?? [];
  const s = sectionAt(blocks, '日記範本');
  return s ? blocks.slice(s[0] + 1, s[1]) : null;
}

/** The day a shift belongs to: before 5 a.m. it is still the previous day's shift. */
export function shiftDate(now: Date) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getHours() < 5 ? 1 : 0));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Add the project's section to a day's note (its title as a heading, a [[link]] to it, the template), or,
 * when the section is there, a "- HH:MM " line at its end. Nothing is ever removed. atEnd: the new text is
 * the last thing in the note, so the caret can go to the end.
 */
export function writeDiarySection(doc: JSONContent | undefined, project: { id: string; title: string }, template: JSONContent[], hhmm: string) {
  const blocks = [...(doc?.content ?? [])];
  const s = sectionAt(blocks, project.title);
  if (!s) {
    const empty = blocks.length === 1 && blocks[0].type === 'paragraph' && !blocks[0].content?.length;
    const add = [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: project.title.trim() }] },
      { type: 'paragraph', content: [{ type: 'objectLink', attrs: { id: project.id, display: 'inline' } }] },
      ...(assignTaskIds({ type: 'doc', content: template }, true).content ?? []),
    ];
    return { doc: { ...doc, type: 'doc', content: [...(empty ? [] : blocks), ...add] }, atEnd: true };
  }
  const item = { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: `${hhmm} ` }] }] };
  const last = blocks[s[1] - 1];
  const atEnd = s[1] === blocks.length;
  if (last.type === 'bulletList' && /^\d{1,2}:\d{2}$/.test(plain(last.content?.at(-1)?.content?.[0] ?? {}))) return { doc, atEnd };
  if (last.type === 'bulletList') blocks[s[1] - 1] = { ...last, content: [...(last.content ?? []), item] };
  else blocks.splice(s[1], 0, { type: 'bulletList', content: [item] });
  return { doc: { ...doc, type: 'doc', content: blocks }, atEnd };
}
