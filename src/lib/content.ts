import type { AiTodo, JSONContent, TaskKind, TaskPriority, TaskStatus } from '../db/schema';
import { uid } from './uid';
import { tagReferenceText } from './orbitReferences';
import { resolveTaskStatus } from './tasks';
import { parseAiTodo } from './spaces';
import { eachTaggedLine, isTaskTag, lineDate, setLineDue, setLineText, tagTaskKind, tagTaskName, taskTagOf } from './tagTasks';

export const emptyDoc = (): JSONContent => ({ type: 'doc', content: [{ type: 'paragraph' }] });

export function walk(node: JSONContent | undefined, fn: (n: JSONContent, parent?: JSONContent) => void, parent?: JSONContent) {
  if (!node) return;
  fn(node, parent);
  node.content?.forEach((c) => walk(c, fn, node));
}

/** Plain text of a node; object links resolved through `titleOf` when given. */
export function nodeText(node: JSONContent | undefined, titleOf?: (id: string) => string, referenceSyntax = false): string {
  if (!node) return '';
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'objectLink') return titleOf ? titleOf(node.attrs?.id) : '';
  if (node.type === 'tag') return referenceSyntax ? tagReferenceText(node.attrs?.name ?? '') : '#' + (node.attrs?.name ?? '');
  if (node.type === 'dateRef') return (referenceSyntax ? '@' : '') + (node.attrs?.date ?? '');
  if (node.type === 'hardBreak') return ' ';
  const inner = (node.content ?? []).map((c) => nodeText(c, titleOf, referenceSyntax));
  if (node.type === 'toggle' || node.type === 'blockGroup') {
    const head = String(node.attrs?.title ?? '').trim();
    const body = inner.join('\n').trim();
    return [head, body].filter(Boolean).join('\n');
  }
  if (node.type === 'tableRow') return inner.join(' | ');
  const isBlockContainer = ['doc', 'bulletList', 'orderedList', 'taskList', 'listItem', 'taskItem', 'blockquote', 'callout', 'blockGroup', 'table'].includes(node.type ?? '');
  return inner.join(isBlockContainer ? '\n' : '');
}

/** The canonical read/anchor spelling for AI edits; human search and task display stay unchanged. */
export const nodeTextForAi = (node: JSONContent | undefined, titleOf = (id: string) => `[[${id}]]`) =>
  nodeText(node, titleOf, true);

export function docText(doc: JSONContent | undefined, titleOf?: (id: string) => string) {
  return nodeText(doc, titleOf).replace(/\n{2,}/g, '\n').trim();
}

export function extractLinkIds(doc: JSONContent | undefined): string[] {
  const ids = new Set<string>();
  walk(doc, (n) => {
    if (n.type === 'objectLink' && n.attrs?.id) ids.add(n.attrs.id);
  });
  return [...ids];
}

export function extractTags(doc: JSONContent | undefined): string[] {
  const tags = new Set<string>();
  walk(doc, (n) => {
    if (n.type === 'tag' && n.attrs?.name) tags.add(String(n.attrs.name).toLowerCase());
  });
  return [...tags];
}

/**
 * Rewrite every `tag` node named `from` (case-insensitive) to `to`, plus any live-search or
 * calendar block asking for `from`. Supertag field values live under the type id, which does not
 * change on a rename, so they need no moving. Returns a new doc, or null if nothing matched.
 */
export function renameTagInDoc(doc: JSONContent | undefined, from: string, to: string): JSONContent | null {
  if (!doc || !from || !to || from === to) return null;
  const copy: JSONContent = JSON.parse(JSON.stringify(doc));
  let found = false;
  walk(copy, (n) => {
    if (n.type === 'tag' && n.attrs?.name && String(n.attrs.name).toLowerCase() === from) {
      n.attrs = { ...n.attrs, name: to };
      found = true;
    }
    if (n.type === 'liveSearch') {
      const q = n.attrs?.query;
      if (q && String(q.tag ?? '').toLowerCase() === from) {
        n.attrs = { ...n.attrs, query: { ...q, tag: to } };
        found = true;
      }
    }
    if (n.type === 'calendarBlock') {
      const q = n.attrs?.query;
      if (q?.source === 'tag' && String(q.tag ?? '').toLowerCase() === from) {
        n.attrs = { ...n.attrs, query: { ...q, tag: to } };
        found = true;
      }
    }
  });
  return found ? copy : null;
}

export function extractBlobIds(doc: JSONContent | undefined): string[] {
  const ids = new Set<string>();
  walk(doc, (n) => {
    if (n.type === 'blobImage' && n.attrs?.blobId) ids.add(n.attrs.blobId);
  });
  return [...ids];
}

export interface ExtractedTask {
  id: string;
  text: string;
  done: boolean;
  status: TaskStatus;
  explicitKind: TaskKind | null;
  linkIds: string[];
  due: string | null;
  priority: TaskPriority | null;
  contextId: string | null;
  completedAt: number | null;
  aiTodo: AiTodo | null;
  groupId: string | null;
  groupTitle: string | null;
}

/** Derive a readable title for a blockGroup: explicit title, first heading, or first line/item. */
export function blockGroupTitle(node: JSONContent, titleOf?: (id: string) => string): string {
  const explicit = String(node.attrs?.title ?? '').trim();
  if (explicit) return explicit;
  let heading = '';
  let fallback = '';
  const scan = (n: JSONContent) => {
    if (heading) return;
    if (n.type === 'heading') {
      const t = nodeText(n, titleOf).trim();
      if (t) {
        heading = t;
        return;
      }
    }
    if (!fallback && n.type === 'paragraph') {
      const t = nodeText(n, titleOf).trim();
      if (t) fallback = t;
    }
    n.content?.forEach(scan);
  };
  node.content?.forEach(scan);
  const raw = heading || fallback;
  return raw.length > 60 ? raw.slice(0, 59) + '…' : raw;
}

/** Text of a task item, without nested task lists. */
function taskOwnText(n: JSONContent, titleOf?: (id: string) => string) {
  return (n.content ?? [])
    .filter((c) => c.type !== 'taskList' && c.type !== 'bulletList' && c.type !== 'orderedList')
    .map((c) => nodeText(c, titleOf))
    .join(' ')
    .trim();
}

/** Inline objectLink IDs inside a task item's own content (excluding nested lists). */
function taskOwnLinkIds(n: JSONContent): string[] {
  const ids = new Set<string>();
  for (const child of n.content ?? []) {
    if (child.type === 'taskList' || child.type === 'bulletList' || child.type === 'orderedList') continue;
    walk(child, (c) => {
      if (c.type === 'objectLink' && c.attrs?.id) ids.add(c.attrs.id);
    });
  }
  return [...ids];
}

export function extractTasks(doc: JSONContent | undefined, titleOf?: (id: string) => string): ExtractedTask[] {
  const taskItems: ExtractedTask[] = [];
  const taggedItems: ExtractedTask[] = [];
  const visit = (n: JSONContent, parent: JSONContent | undefined, activeGroup: { id: string; title: string } | null) => {
    let nextGroup = activeGroup;
    if (n.type === 'blockGroup' && !activeGroup && n.attrs?.groupTasks !== false && n.attrs?.groupId) {
      nextGroup = { id: String(n.attrs.groupId), title: blockGroupTitle(n, titleOf) };
    }
    if (n.type === 'taskItem' && n.attrs?.taskId) {
      const done = !!n.attrs.checked || n.attrs.status === 'done';
      const rawKind = n.attrs.kind;
      const explicitKind: TaskKind | null = rawKind === 'todo' || rawKind === 'task' ? rawKind : null;
      taskItems.push({
        id: n.attrs.taskId,
        text: taskOwnText(n, titleOf),
        done,
        status: resolveTaskStatus(done, n.attrs.status),
        explicitKind,
        linkIds: taskOwnLinkIds(n),
        due: n.attrs.due || null,
        priority: (n.attrs.priority as TaskPriority) || null,
        contextId: n.attrs.contextId || null,
        completedAt: typeof n.attrs.completedAt === 'number' ? n.attrs.completedAt : null,
        aiTodo: parseAiTodo(n.attrs.aiTodo),
        groupId: nextGroup?.id ?? null,
        groupTitle: nextGroup?.title ?? null,
      });
    }
    const tag = taskTagOf(n, parent);
    if (tag && tag.attrs?.taskId) {
      const a = tag.attrs;
      const done = !!a.checked || a.status === 'done';
      const dueRef = n.content?.find((c) => c.type === 'dateRef' && c.attrs?.date);
      const words = { ...n, content: (n.content ?? []).filter((c) => c !== tag && c !== dueRef) };
      const linkIds = new Set<string>();
      walk(words, (c) => {
        if (c.type === 'objectLink' && c.attrs?.id) linkIds.add(c.attrs.id);
      });
      taggedItems.push({
        id: a.taskId,
        text: nodeText(words, titleOf).replace(/\s+/g, ' ').trim(),
        done,
        status: resolveTaskStatus(done, a.status),
        explicitKind: tagTaskKind(a.name),
        linkIds: [...linkIds],
        due: lineDate(n) ?? a.due ?? null,
        priority: (a.priority as TaskPriority) || null,
        contextId: a.contextId || null,
        completedAt: typeof a.completedAt === 'number' ? a.completedAt : null,
        aiTodo: null,
        groupId: nextGroup?.id ?? null,
        groupTitle: nextGroup?.title ?? null,
      });
    }
    n.content?.forEach((c) => visit(c, n, nextGroup));
  };
  if (doc) visit(doc, undefined, null);
  return [...taskItems, ...taggedItems];
}

/** Give every task item and blockGroup a unique id (deep copy). Used for templates and imports. */
export function assignTaskIds(doc: JSONContent, fresh = false): JSONContent {
  const copy: JSONContent = JSON.parse(JSON.stringify(doc ?? emptyDoc()));
  const seenTasks = new Set<string>();
  const seenGroups = new Set<string>();
  walk(copy, (n) => {
    if (n.type === 'taskItem' || isTaskTag(n)) {
      n.attrs = n.attrs ?? {};
      if (fresh || !n.attrs.taskId || seenTasks.has(n.attrs.taskId)) n.attrs.taskId = uid();
      seenTasks.add(n.attrs.taskId);
    } else if (n.type === 'blockGroup') {
      n.attrs = n.attrs ?? {};
      if (fresh || !n.attrs.groupId || seenGroups.has(n.attrs.groupId)) n.attrs.groupId = uid();
      seenGroups.add(n.attrs.groupId);
    }
  });
  return copy;
}

export interface TaskPatch {
  checked?: boolean;
  status?: TaskStatus;
  kind?: TaskKind | null;
  due?: string | null;
  priority?: TaskPriority | null;
  contextId?: string | null;
  text?: string;
}

function applyTaskPatch(n: JSONContent, patch: TaskPatch) {
  const attrs = { ...(n.attrs ?? {}) };
  if (patch.status !== undefined) {
    attrs.status = patch.status;
    if (patch.status === 'done') {
      attrs.checked = true;
      attrs.completedAt = attrs.completedAt ?? Date.now();
    } else {
      attrs.checked = false;
      attrs.completedAt = null;
    }
  }
  if (patch.checked !== undefined) {
    attrs.checked = patch.checked;
    if (patch.checked) {
      attrs.status = 'done';
      attrs.completedAt = Date.now();
    } else {
      if (attrs.status === 'done') attrs.status = 'open';
      attrs.completedAt = null;
    }
  }
  if (patch.kind !== undefined) {
    if (patch.kind === null) delete attrs.kind;
    else attrs.kind = patch.kind;
  }
  if (patch.due !== undefined) attrs.due = patch.due;
  if (patch.priority !== undefined) attrs.priority = patch.priority;
  if (patch.contextId !== undefined) attrs.contextId = patch.contextId;
  n.attrs = attrs;

  if (patch.text !== undefined) {
    const rest = (n.content ?? []).filter((c) => c.type === 'taskList' || c.type === 'bulletList' || c.type === 'orderedList');
    const trimmed = patch.text;
    n.content = [{ type: 'paragraph', content: trimmed ? [{ type: 'text', text: trimmed }] : [] }, ...rest];
  }
}

/** Update multiple task nodes inside one document in a single atomic copy. Returns null if none matched. */
export function patchTasksInDoc(doc: JSONContent, patches: Record<string, TaskPatch>): JSONContent | null {
  const copy: JSONContent = JSON.parse(JSON.stringify(doc));
  let found = false;
  walk(copy, (n) => {
    const id = n.attrs?.taskId;
    if (n.type === 'taskItem' && id && Object.prototype.hasOwnProperty.call(patches, id)) {
      applyTaskPatch(n, patches[id]);
      found = true;
    }
  });
  eachTaggedLine(copy, (line, tag) => {
    const id = tag.attrs?.taskId;
    if (!id || !Object.prototype.hasOwnProperty.call(patches, id)) return;
    const { kind, due, text, ...rest } = patches[id];
    applyTaskPatch(tag, rest);
    // The kind is the tag itself; a task tag cannot be "unset" to auto, so null keeps it as it is.
    if (kind) tag.attrs = { ...tag.attrs, name: tagTaskName(kind, tag.attrs?.name) };
    if (due !== undefined) setLineDue(line, tag, due);
    if (text !== undefined) setLineText(line, text);
    found = true;
  });
  return found ? copy : null;
}

/** Update the attrs (and optionally text) of the task node with this id. Returns a new doc, or null if not found. */
export function patchTaskInDoc(doc: JSONContent, taskId: string, patch: TaskPatch): JSONContent | null {
  return patchTasksInDoc(doc, { [taskId]: patch });
}

/** Remove the task node with this id from a TipTap document (also cleans up now-empty taskLists). */
export function removeTaskFromDoc(doc: JSONContent, taskId: string): JSONContent | null {
  const copy: JSONContent = JSON.parse(JSON.stringify(doc));
  let removed = false;
  const prune = (node: JSONContent): JSONContent[] | null => {
    if (!node.content) return null;
    const next: JSONContent[] = [];
    for (const child of node.content) {
      if (child.type === 'taskItem' && child.attrs?.taskId === taskId) {
        removed = true;
        continue;
      }
      // A tagged line stays; only its task tag goes.
      if (isTaskTag(child) && child.attrs?.taskId === taskId) {
        removed = true;
        continue;
      }
      const sub = prune(child);
      if (sub) child.content = sub;
      if ((child.type === 'taskList' || child.type === 'blockGroup') && (!child.content || child.content.length === 0)) continue;
      next.push(child);
    }
    return next;
  };
  const nextRoot = prune(copy);
  if (!removed) return null;
  copy.content = nextRoot && nextRoot.length ? nextRoot : [{ type: 'paragraph' }];
  return copy;
}

/** The to-do item with this id anywhere in the document, or null. */
function findTaskItem(node: JSONContent, taskId: string): JSONContent | null {
  if (node.type === 'taskItem' && node.attrs?.taskId === taskId) return node;
  for (const child of node.content ?? []) {
    const hit = findTaskItem(child, taskId);
    if (hit) return hit;
  }
  return null;
}

function hasTask(node: JSONContent, taskId: string): boolean {
  if ((node.type === 'taskItem' || isTaskTag(node)) && node.attrs?.taskId === taskId) return true;
  return (node.content ?? []).some((child) => hasTask(child, taskId));
}

/**
 * Undo a task delete. `before` and `after` are the note's content just before and just after the delete.
 * If the note hasn't changed since, it goes back exactly as it was (the task in its old place).
 * If it has, a to-do item is added back at the end of the note, so the other edits are kept.
 * Returns null when there is nothing to do: the task is already there, or it was a tagged line,
 * which can't be put back safely once the note has changed.
 */
export function restoreTaskInDoc(current: JSONContent, before: JSONContent, after: JSONContent, taskId: string): JSONContent | null {
  if (JSON.stringify(current) === JSON.stringify(after)) return JSON.parse(JSON.stringify(before));
  if (hasTask(current, taskId)) return null;
  const item = findTaskItem(before, taskId);
  if (!item) return null;
  const copy: JSONContent = JSON.parse(JSON.stringify(current));
  copy.content = [...(copy.content ?? []), { type: 'taskList', content: [JSON.parse(JSON.stringify(item))] }];
  return copy;
}

/** Unwrap a blockGroup matching `groupId` in place, restoring its inner blocks directly into its parent. */
export function ungroupBlockInDoc(doc: JSONContent, groupId: string): JSONContent | null {
  const copy: JSONContent = JSON.parse(JSON.stringify(doc));
  let found = false;
  const unwrap = (node: JSONContent): JSONContent[] | null => {
    if (!node.content) return null;
    const next: JSONContent[] = [];
    for (const child of node.content) {
      if (child.type === 'blockGroup' && child.attrs?.groupId === groupId) {
        found = true;
        if (child.content?.length) next.push(...child.content);
        continue;
      }
      const sub = unwrap(child);
      if (sub) child.content = sub;
      next.push(child);
    }
    return next;
  };
  const nextRoot = unwrap(copy);
  if (!found) return null;
  copy.content = nextRoot && nextRoot.length ? nextRoot : [{ type: 'paragraph' }];
  return copy;
}

/** For backlinks: the text of each block that mentions `targetId`. */
export function snippetsFor(doc: JSONContent | undefined, targetId: string, titleOf: (id: string) => string): string[] {
  const out: string[] = [];
  const visit = (n: JSONContent) => {
    const isTextBlock = ['paragraph', 'heading'].includes(n.type ?? '');
    if (isTextBlock) {
      let has = false;
      walk(n, (c) => {
        if (c.type === 'objectLink' && c.attrs?.id === targetId) has = true;
      });
      if (has) out.push(nodeText(n, titleOf).trim());
      return;
    }
    n.content?.forEach(visit);
  };
  if (doc) visit(doc);
  return out;
}

export function firstText(doc: JSONContent | undefined, max = 180, titleOf?: (id: string) => string) {
  const t = docText(doc, titleOf).replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}
