import { db, getMeta, setMeta, uid, type CollectionRec, type JSONContent, type LinkRec, type Obj, type ObjType, type TaskKind, type TaskPriority, type TaskRec, type TaskStatus } from './schema';
import { assignTaskIds, emptyDoc, extractBlobIds, extractLinkIds, extractTags, extractTasks, patchTaskInDoc, patchTasksInDoc, removeTaskFromDoc, renameTagInDoc, restoreTaskInDoc, ungroupBlockInDoc, type TaskPatch } from '../lib/content';
import { flushAllDrafts, flushDrafts } from './drafts';
import { localReferenceOptions } from './markdownReferences';
import { referenceInline } from '../lib/markdown';
import { appendTask } from '../lib/taskInput';
import { normalizeTagName } from '../lib/supertags';
import { dailyTitle, toISODate, todayISO } from '../lib/dates';
import { classifyTaskKind } from '../lib/tasks';
import { linkedNoteContent } from '../lib/workstation';
import { tagTaskKind } from '../lib/tagTasks';
import { defaultTemplate } from '../lib/typeLabels';
import { getT, useUI } from '../store/uiStore';
import { AI_LOG_TYPE, aiLogId, aiLogTitle, spaceMark, spaceOf } from '../lib/spaces';
import type { Space } from './schema';

/** Rebuild links / tasks / tags for one object. Must be called inside a rw transaction on objects, links, tasks. */
async function reindex(obj: Obj, type?: ObjType) {
  if (obj.syncConflictOf) {
    await db.links.where('fromId').equals(obj.id).delete();
    await db.tasks.where('objectId').equals(obj.id).delete();
    return;
  }
  type = type ?? (await db.types.get(obj.typeId));
  // ---- links (content + relation properties)
  const links: LinkRec[] = [];
  for (const toId of extractLinkIds(obj.content)) {
    if (toId !== obj.id) links.push({ id: `${obj.id}>${toId}>c`, fromId: obj.id, toId, source: 'content' });
  }
  for (const def of type?.properties ?? []) {
    if (def.kind !== 'relation') continue;
    const v = obj.props?.[def.key];
    const ids: string[] = Array.isArray(v) ? v : v ? [v] : [];
    for (const toId of ids) {
      if (toId !== obj.id) links.push({ id: `${obj.id}>${toId}>p:${def.key}`, fromId: obj.id, toId, source: 'property', propKey: def.key });
    }
  }
  await db.links.where('fromId').equals(obj.id).delete();
  if (links.length) await db.links.bulkPut(links);

  // ---- tasks
  const linkIds = extractLinkIds(obj.content);
  const linked = linkIds.length ? await db.objects.bulkGet(linkIds) : [];
  const titles = new Map(linked.filter(Boolean).map((o) => [o!.id, o!.title || 'Untitled']));
  const linkedTypesById = new Map(linked.filter(Boolean).map((o) => [o!.id, o!.typeId]));
  const titleOf = (id: string) => titles.get(id) ?? 'Deleted object';
  const extracted = extractTasks(obj.content, titleOf);
  const old = await db.tasks.where('objectId').equals(obj.id).toArray();
  const oldMap = new Map(old.map((t) => [t.id, t]));
  const now = Date.now();
  const rows: TaskRec[] = extracted.map((t) => {
    const prev = oldMap.get(t.id);
    const kind = classifyTaskKind({
      explicitKind: t.explicitKind,
      status: t.status,
      contextId: t.contextId,
      sourceTypeId: obj.typeId,
      linkedTypes: t.linkIds.map((lid) => linkedTypesById.get(lid)),
    });
    const changed =
      !prev ||
      prev.text !== t.text ||
      prev.done !== t.done ||
      prev.status !== t.status ||
      prev.kind !== kind ||
      (prev.explicitKind ?? null) !== t.explicitKind ||
      (prev.due ?? null) !== t.due ||
      (prev.priority ?? null) !== t.priority ||
      (prev.contextId ?? null) !== t.contextId ||
      (prev.groupId ?? null) !== t.groupId ||
      (prev.groupTitle ?? null) !== t.groupTitle ||
      JSON.stringify(prev.aiTodo ?? null) !== JSON.stringify(t.aiTodo);
    return {
      id: t.id,
      objectId: obj.id,
      contextId: t.contextId,
      text: t.text,
      done: t.done,
      status: t.status,
      kind,
      explicitKind: t.explicitKind,
      due: t.due,
      priority: t.priority,
      completedAt: t.done ? (t.completedAt ?? prev?.completedAt ?? now) : null,
      ...(t.aiTodo ? { aiTodo: t.aiTodo } : {}),
      ...(t.groupId ? { groupId: t.groupId, groupTitle: t.groupTitle } : {}),
      createdAt: prev?.createdAt ?? now,
      updatedAt: changed ? now : prev!.updatedAt,
    };
  });
  await db.tasks.where('objectId').equals(obj.id).delete();
  if (rows.length) await db.tasks.bulkPut(rows);
}

export async function createObject(typeId: string, init: Partial<Obj> = {}, options?: { linkedProjectId?: string }): Promise<Obj> {
  const type = await db.types.get(typeId);
  const template = defaultTemplate(type, getT());
  const now = Date.now();
  const obj: Obj = {
    id: uid(),
    typeId,
    title: '',
    icon: null,
    cover: null,
    props: {},
    content: template ? assignTaskIds(template, true) : emptyDoc(),
    tags: [],
    createdAt: now,
    updatedAt: now,
    dailyDate: null,
    deletedAt: null,
    // New notes go to the space you are in, unless the caller says otherwise.
    ...spaceMark(init.space ?? useUI.getState().space),
    ...init,
  };
  if (obj.space !== 'ai') delete obj.space;
  if (options?.linkedProjectId && !extractLinkIds(obj.content).includes(options.linkedProjectId)) {
    obj.content = linkedNoteContent(options.linkedProjectId, obj.content);
  }
  obj.tags = extractTags(obj.content);
  await db.transaction('rw', db.objects, db.links, db.tasks, db.types, async () => {
    await db.objects.add(obj);
    await reindex(obj, type);
  });
  return obj;
}

/** Lock a note so AI apps can never see or change it, or unlock it again. */
export async function setNotePrivate(id: string, locked: boolean) {
  await saveObject(id, { private: locked });
}

export async function saveObject(id: string, patchOrFn: Partial<Obj> | ((cur: Obj) => Partial<Obj>)) {
  await db.transaction('rw', db.objects, db.links, db.tasks, db.types, async () => {
    const cur = await db.objects.get(id);
    if (!cur) return;
    const patch = typeof patchOrFn === 'function' ? patchOrFn(cur) : patchOrFn;
    if (!Object.keys(patch).length) return;
    const next: Obj = { ...cur, ...patch, updatedAt: Date.now() };
    // My space is stored as no mark at all, so a note moved back is the same as one that never left.
    if (next.space !== 'ai') delete next.space;
    // Unlocked is stored as no mark, like My space, so unlocking leaves the note as it was.
    if (next.private !== true) delete next.private;
    if (patch.content) next.tags = extractTags(patch.content);
    await db.objects.put(next);
    if (patch.content || patch.props || patch.typeId) await reindex(next);
  });
}

/** Set one property, merging with the latest stored props (safe for quick successive edits). */
export async function setProp(id: string, key: string, value: any) {
  await saveObject(id, (cur) => ({ props: { ...cur.props, [key]: value } }));
}

export function dailyId(date: string) {
  return `daily-${date}`;
}

export async function getOrCreateDaily(date: string | Date): Promise<Obj> {
  const iso = typeof date === 'string' ? date : toISODate(date);
  const id = dailyId(iso);
  const existing = await db.objects.get(id);
  if (existing) {
    // A day's note that was trashed or moved to the AI workspace would stay hidden: bring it back.
    if (existing.deletedAt || spaceOf(existing) !== 'me' || existing.typeId !== 'daily') {
      await saveObject(id, { deletedAt: null, space: undefined, typeId: 'daily' });
      return (await db.objects.get(id))!;
    }
    return existing;
  }
  try {
    return await createObject('daily', { id, dailyDate: iso, title: dailyTitle(iso), space: 'me' });
  } catch (error) {
    // A concurrent tab may have created it. Don't swallow actual storage errors.
    const concurrent = await db.objects.get(id);
    if (!concurrent) throw error;
    return concurrent;
  }
}

/** Today's (or any day's) AI log: one per day, in the AI workspace. */
export async function getOrCreateAiLog(date: string | Date): Promise<Obj> {
  const iso = typeof date === 'string' ? date : toISODate(date);
  const id = aiLogId(iso);
  const existing = await db.objects.get(id);
  if (existing) {
    // Otherwise "+ AI log" does nothing for a log that was trashed, moved to My space, or synced without its AI mark.
    if (existing.deletedAt || spaceOf(existing) !== 'ai' || existing.typeId !== AI_LOG_TYPE) {
      await saveObject(id, { deletedAt: null, space: 'ai', typeId: AI_LOG_TYPE });
      return (await db.objects.get(id))!;
    }
    return existing;
  }
  try {
    return await createObject(AI_LOG_TYPE, { id, dailyDate: iso, title: aiLogTitle(iso), space: 'ai' });
  } catch (error) {
    const concurrent = await db.objects.get(id);
    if (!concurrent) throw error;
    return concurrent;
  }
}

/** The day's own note in a space: the daily note in my space, the AI log in the AI workspace. */
export function getOrCreateDayNote(date: string | Date, space: Space = useUI.getState().space) {
  return space === 'ai' ? getOrCreateAiLog(date) : getOrCreateDaily(date);
}

/** Opening a filtered diary is a read: don't create an unrelated empty day note. */
export async function prepareDiaryNavigation(date: string) {
  const { space, calendarProjects } = useUI.getState();
  if (!calendarProjects[space]) await getOrCreateDayNote(date, space);
}


/** Move a note to the other space. Only the mark changes; links and tasks stay as they are. */
export async function moveToSpace(id: string, space: Space) {
  await saveObject(id, (cur) => ((cur.space === 'ai') === (space === 'ai') ? {} : spaceMark(space)));
}

export async function softDelete(id: string) {
  await saveObject(id, { deletedAt: Date.now() });
}
export async function restoreObject(id: string) {
  await saveObject(id, { deletedAt: null });
}

type TrashItem = Pick<Obj, 'id' | 'deletedAt'> & { expectedSpace?: Space };

export function deletePermanently(id: string, deletedAt: number, expectedSpace?: Space) {
  return emptyTrash([{ id, deletedAt, expectedSpace }]);
}

/** A confirmation applies only to the entries shown, not a fresh scan after the dialog closes. */
export async function emptyTrash(confirmed: TrashItem[]) {
  // The orphan sweep must see images that are still in the other pane’s draft.
  await flushAllDrafts();
  const removed = await db.transaction('rw', db.objects, db.links, db.tasks, async () => {
    let count = 0;
    for (const { id, deletedAt, expectedSpace } of confirmed) {
      const current = await db.objects.get(id);
      if (!deletedAt || current?.deletedAt !== deletedAt || (expectedSpace && spaceOf(current) !== expectedSpace)) continue;
      await db.objects.delete(id);
      await db.links.where('fromId').equals(id).delete();
      await db.tasks.where('objectId').equals(id).delete();
      count++;
    }
    return count;
  });
  if (removed) await pruneOrphans();
  return removed;
}

/** Remove links/tasks whose source object is gone, and blobs nothing references. */
export async function pruneOrphans() {
  await db.transaction('rw', [db.objects, db.links, db.tasks, db.blobs, db.types], async () => {
    const objs = await db.objects.toArray();
    const ids = new Set(objs.map((o) => o.id));
    const usedBlobs = new Set<string>();
    for (const o of objs) {
      extractBlobIds(o.content).forEach((b) => usedBlobs.add(b));
      if (o.cover) usedBlobs.add(o.cover);
    }
    const types = await db.types.toArray();
    for (const t of types) extractBlobIds(t.defaultTemplate ?? undefined).forEach((b) => usedBlobs.add(b));
    await db.links.filter((l) => !ids.has(l.fromId)).delete();
    await db.tasks.filter((t) => !ids.has(t.objectId)).delete();
    await db.blobs.filter((b) => !usedBlobs.has(b.id)).delete();
  });
}

/** Change an object's type, keeping properties that also exist (same key + kind) on the new type. */
export async function convertType(id: string, newTypeId: string) {
  const [obj, newType] = await Promise.all([db.objects.get(id), db.types.get(newTypeId)]);
  if (!obj || !newType) return;
  const cur = await db.types.get(obj.typeId);
  const props: Record<string, any> = {};
  for (const def of newType.properties) {
    const oldDef = cur?.properties.find((d) => d.key === def.key && d.kind === def.kind);
    if (oldDef && obj.props[def.key] !== undefined) props[def.key] = obj.props[def.key];
  }
  await saveObject(id, { typeId: newTypeId, props, collectionIds: [], dailyDate: newTypeId === 'daily' || newTypeId === AI_LOG_TYPE ? obj.dailyDate : null });
}

export async function createCollection(typeId: string, name: string, icon?: string | null): Promise<CollectionRec> {
  const existing = await db.collections.where('typeId').equals(typeId).filter((c) => !c.deletedAt).toArray();
  const now = Date.now();
  const col: CollectionRec = {
    id: uid(),
    typeId,
    name: name.trim() || 'Untitled collection',
    icon: icon ?? '📁',
    color: null,
    order: existing.length,
    createdAt: now,
    updatedAt: now,
  };
  await db.collections.add(col);
  return col;
}

/** Save a new sidebar order for object types: `ids` is every type id, first to last. */
export async function reorderTypes(ids: readonly string[]) {
  await db.transaction('rw', db.types, async () => {
    const now = Date.now();
    const types = await db.types.bulkGet([...ids]);
    const changed: ObjType[] = [];
    types.forEach((t, order) => {
      if (t && t.order !== order) changed.push({ ...t, order, updatedAt: Math.max(now, (t.updatedAt ?? 0) + 1) });
    });
    if (changed.length) await db.types.bulkPut(changed);
  });
}

export async function updateCollection(id: string, patch: Partial<Pick<CollectionRec, 'name' | 'icon' | 'color' | 'order'>>) {
  await db.collections.where('id').equals(id).filter((c) => !c.deletedAt).modify((c) => {
    Object.assign(c, patch, { updatedAt: Math.max(Date.now(), (c.updatedAt ?? c.createdAt) + 1) });
  });
}

export async function deleteCollection(id: string) {
  await db.transaction('rw', [db.collections, db.objects], async () => {
    const c = await db.collections.get(id);
    if (!c || c.deletedAt) return;
    const updatedAt = Math.max(Date.now(), (c.updatedAt ?? c.createdAt) + 1);
    await db.collections.update(id, { updatedAt, deletedAt: updatedAt });
    const objs = await db.objects.toArray();
    for (const o of objs) {
      if (o.collectionIds?.includes(id)) {
        await db.objects.put({ ...o, collectionIds: o.collectionIds.filter((c) => c !== id), updatedAt: Date.now() });
      }
    }
  });
}

export async function resolveObjectConflict(copyId: string, useCopy: boolean) {
  await db.transaction('rw', db.objects, db.links, db.tasks, db.types, async () => {
    const copy = await db.objects.get(copyId);
    if (!copy?.syncConflictOf || copy.deletedAt) return;
    const { syncConflictOf: id, syncConflictDeleted, ...version } = copy;
    if (useCopy) {
      const original = await db.objects.get(id);
      const restored: Obj = {
        ...version,
        // Choosing the text of an older copy must never silently unlock the note.
        ...(original?.private ? { private: true } : {}),
        id,
        dailyDate: original?.dailyDate ?? (/^(?:daily|ai-log)-\d{4}-\d{2}-\d{2}$/.test(id) ? id.slice(-10) : null),
        deletedAt: syncConflictDeleted ? Date.now() : null,
        updatedAt: Date.now(),
      };
      await db.objects.put(restored);
      await reindex(restored);
    }
    const now = Date.now();
    await db.objects.put({ ...copy, deletedAt: now, updatedAt: now });
  });
}

export async function toggleObjectCollection(objectId: string, collectionId: string) {
  await saveObject(objectId, (cur) => {
    const list = cur.collectionIds ?? [];
    const next = list.includes(collectionId) ? list.filter((c) => c !== collectionId) : [...list, collectionId];
    return { collectionIds: next };
  });
}

export type RenameTagResult = { ok: true; name: string; changedObjects: number } | { ok: false; reason: 'empty' | 'exists' | 'task-tag' };

/**
 * Rename a tag everywhere it appears: every note's tag nodes (which re-derives `Obj.tags`),
 * any live-search or calendar block asking for it, and the supertag type bound to it (retagging that
 * type; if the new name already has its own unused supertag type, that empty shell is
 * dropped). Refuses when another tag already has that name, and refuses task tags
 * (#待辦/#todo/#任務/#task) whose name is the task kind itself. Runs in one transaction,
 * so a failure leaves everything untouched.
 */
export async function renameTag(oldName: string, newNameRaw: string): Promise<RenameTagResult> {
  const from = normalizeTagName(oldName);
  const to = normalizeTagName(newNameRaw);
  if (!to) return { ok: false, reason: 'empty' };
  if (from === to) return { ok: true, name: to, changedObjects: 0 };
  if (tagTaskKind(from) || tagTaskKind(to)) return { ok: false, reason: 'task-tag' };
  return db.transaction('rw', db.objects, db.types, db.links, db.tasks, async () => {
    const objects = await db.objects.toArray();
    const types = await db.types.toArray();
    const objectTags = new Set<string>();
    for (const o of objects) for (const t of o.tags) objectTags.add(t.toLowerCase());
    const oldType = types.find((t) => t.tag && String(t.tag).toLowerCase() === from);
    if (!from || (!objectTags.has(from) && !oldType)) return { ok: false, reason: 'empty' } as RenameTagResult;
    if (objectTags.has(to)) return { ok: false, reason: 'exists' } as RenameTagResult;

    let changedObjects = 0;
    for (const o of objects) {
      const renamed = renameTagInDoc(o.content, from, to);
      if (!renamed) continue;
      const next: Obj = { ...o, content: renamed, tags: extractTags(renamed), updatedAt: Math.max(Date.now(), (o.updatedAt ?? 0) + 1) };
      await db.objects.put(next);
      await reindex(next);
      changedObjects += 1;
    }
    const now = Date.now();
    if (oldType) {
      await db.types.put({ ...oldType, tag: to, name: oldType.name && String(oldType.name).toLowerCase() === from ? to : oldType.name, updatedAt: now });
    }
    // No note carries the new name yet, so a supertag type bound to it is an empty shell.
    const targetType = types.find((t) => t.tag && String(t.tag).toLowerCase() === to);
    if (targetType && targetType !== oldType) await db.types.delete(targetType.id);
    return { ok: true, name: to, changedObjects } as RenameTagResult;
  });
}

// Task actions may run alongside a debounced editor in the other pane. Flush it first,
// then transform the latest content inside saveObject's read/write transaction.
async function editTaskSource(id: string, change: (cur: Obj) => Partial<Obj>) {
  await flushDrafts(id);
  await saveObject(id, change);
}

/** Write a task change back into the exact node of its source object. */
export async function updateTask(taskId: string, patch: TaskPatch) {
  const task = await db.tasks.get(taskId);
  if (!task) return;
  await editTaskSource(task.objectId, (cur) => {
    const content = patchTaskInDoc(cur.content, taskId, patch);
    return content ? { content } : {};
  });
}

/** Reschedule many tasks in a single write per source note (1 sync update + 1 undo step per note). */
export async function rescheduleTasks(taskIds: string[], due: string | null) {
  if (!taskIds.length) return;
  const rows = (await db.tasks.bulkGet(taskIds)).filter(Boolean) as TaskRec[];
  const byObject = new Map<string, Record<string, TaskPatch>>();
  for (const row of rows) {
    const map = byObject.get(row.objectId) ?? {};
    map[row.id] = { due };
    byObject.set(row.objectId, map);
  }
  for (const [objectId, patches] of byObject.entries()) {
    await editTaskSource(objectId, (cur) => {
      const content = patchTasksInDoc(cur.content, patches);
      return content ? { content } : {};
    });
  }
}

/** Update status on many tasks in a single write per source note (e.g. moving a grouped bundle on Kanban). */
export async function updateTasksStatus(taskIds: string[], status: TaskStatus) {
  if (!taskIds.length) return;
  const rows = (await db.tasks.bulkGet(taskIds)).filter(Boolean) as TaskRec[];
  const byObject = new Map<string, Record<string, TaskPatch>>();
  for (const row of rows) {
    const map = byObject.get(row.objectId) ?? {};
    map[row.id] = { status };
    byObject.set(row.objectId, map);
  }
  for (const [objectId, patches] of byObject.entries()) {
    await editTaskSource(objectId, (cur) => {
      const content = patchTasksInDoc(cur.content, patches);
      return content ? { content } : {};
    });
  }
}

/** Unwrap a blockGroup in its source note so its tasks return to individual items. */
export async function ungroupBlockGroup(objectId: string, groupId: string) {
  await editTaskSource(objectId, (cur) => {
    const content = ungroupBlockInDoc(cur.content, groupId);
    return content ? { content } : {};
  });
}

/** What a task delete changed, so it can be undone (see undoDeleteTask). */
export interface DeletedTask {
  objectId: string;
  taskId: string;
  before: JSONContent;
  after: JSONContent;
}

/** Delete a task node cleanly from its source object. Returns what changed, for undo. */
export async function deleteTask(taskId: string): Promise<DeletedTask | null> {
  const task = await db.tasks.get(taskId);
  if (!task) return null;
  let deleted: DeletedTask | null = null;
  await editTaskSource(task.objectId, (cur) => {
    const next = removeTaskFromDoc(cur.content, taskId);
    if (!next) return {};
    deleted = { objectId: cur.id, taskId, before: cur.content, after: next };
    return { content: next };
  });
  return deleted;
}

/** Put a deleted task back (see restoreTaskInDoc). Returns false if it could not be put back. */
export async function undoDeleteTask(deleted: DeletedTask): Promise<boolean> {
  let restored = false;
  await editTaskSource(deleted.objectId, (cur) => {
    const content = restoreTaskInDoc(cur.content, deleted.before, deleted.after, deleted.taskId);
    if (!content) return {};
    restored = true;
    return { content };
  });
  return restored;
}

/** Create a new contextual task inside the chosen target object (or Today's Daily Note). */
export async function createTask(opts: {
  text: string;
  targetObjectId?: string | null;
  contextId?: string | null;
  status?: TaskStatus;
  kind?: TaskKind | null;
  due?: string | null;
  priority?: TaskPriority | null;
}): Promise<string | null> {
  const cleanText = opts.text.trim();
  if (!cleanText) return null;
  const targetId = opts.targetObjectId && opts.targetObjectId !== '__today' ? opts.targetObjectId : null;
  // Without a target, the task goes to today's note of the space you are in.
  const note = targetId ? await db.objects.get(targetId) : await getOrCreateDayNote(todayISO());
  if (!note) return null;
  const taskId = uid();
  const inline = referenceInline(cleanText, await localReferenceOptions(cleanText, true));
  let added = false;
  await editTaskSource(note.id, (cur) => {
    if (cur.deletedAt || cur.syncConflictOf) return {};
    added = true;
    return {
      content: appendTask(cur.content, taskId, cleanText, opts.due ?? null, opts.priority ?? null, {
        inline,
        kind: opts.kind,
        status: opts.status,
        contextId: opts.contextId === cur.id ? null : opts.contextId,
      }),
    };
  });
  return added ? taskId : null;
}

/** Rebuild links/tasks for these objects without touching updatedAt (used when sync applies remote changes). */
export async function reindexObjects(ids: string[]) {
  if (!ids.length) return;
  await db.transaction('rw', db.objects, db.links, db.tasks, db.types, async () => {
    for (const id of ids) {
      const o = await db.objects.get(id);
      if (o) await reindex(o);
      else {
        await db.links.where('fromId').equals(id).delete();
        await db.tasks.where('objectId').equals(id).delete();
      }
    }
  });
}

const TASK_INDEX_VERSION = 2; // bump when derived task fields change (1: task kind, 2: blockGroup bundling)

/**
 * Rebuild derived links/tasks once after an upgrade, so tasks indexed before
 * a new derived field existed get it. Notes themselves are not rewritten,
 * so nothing is re-uploaded to the cloud.
 */
export async function upgradeTaskIndex() {
  if (((await getMeta<number>('taskIndexVersion')) ?? 0) >= TASK_INDEX_VERSION) return;
  await db.transaction('rw', db.objects, db.links, db.tasks, db.types, async () => {
    const objs = await db.objects.toArray();
    const types = new Map((await db.types.toArray()).map((t) => [t.id, t]));
    for (const o of objs) await reindex(o, types.get(o.typeId));
  });
  await setMeta('taskIndexVersion', TASK_INDEX_VERSION);
}

export async function reindexAll() {
  await db.transaction('rw', db.objects, db.links, db.tasks, db.types, async () => {
    const objs = await db.objects.toArray();
    const types = new Map((await db.types.toArray()).map((t) => [t.id, t]));
    for (const o of objs) {
      const content = assignTaskIds(o.content);
      const next = { ...o, content, tags: extractTags(content) };
      await db.objects.put(next);
      await reindex(next, types.get(o.typeId));
    }
  });
}

export type { JSONContent };
