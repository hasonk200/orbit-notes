import type { LinkRec, Obj, TaskRec } from '../db/schema';

/**
 * A workstation is an ordinary note shown as a dashboard: its cover becomes a banner with a
 * short quote, and above the note body it lists the note's open to-dos and the notes it links to.
 * Only that note changes; the rest of Orbit looks the same.
 */
export interface Workstation {
  quote?: string;
}

export const isWorkstation = (o: Pick<Obj, 'workstation'> | null | undefined) => !!o?.workstation;

/** Longest quote we keep, so the banner never turns into a paragraph. */
export const MAX_WORKSTATION_QUOTE = 160;

export function cleanQuote(raw: string) {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_WORKSTATION_QUOTE);
}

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
