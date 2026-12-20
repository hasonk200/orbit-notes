import type { JSONContent, LinkRec, Obj, ObjType, PropertyDef } from '../db/schema';
import { normalizeTagName, supertagFor, type ItemFields, type TaggedItem } from './supertags';
import { taskTagOf } from './tagTasks';

export interface CalendarQuery {
  source: 'type' | 'tag';
  type?: string;   // type id, when source = 'type'
  tag?: string;    // normalized tag, when source = 'tag'
  projectId?: string; // stable ID of a project note, omitted = all projects
  field?: string;  // '' = automatic; 'note' = note's own date; else date property key
}

/** The same one-hop content links and relation properties used by the workstation, in either direction. */
export function calendarProjectScope(projectId: string | undefined, objects: readonly Obj[], links: readonly Pick<LinkRec, 'fromId' | 'toId'>[]) {
  if (!projectId) return null;
  const projects = objects.filter((o) => !o.deletedAt && o.typeId === 'project');
  const project = projects.find((o) => o.id === projectId);
  const noteIds = new Set<string>();
  if (project) {
    noteIds.add(projectId);
    for (const { fromId, toId } of links) {
      if (fromId === projectId) noteIds.add(toId);
      if (toId === projectId) noteIds.add(fromId);
    }
  }
  return { project, noteIds, projectIds: new Set(projects.map((o) => o.id)) };
}

export type CalendarProjectScope = ReturnType<typeof calendarProjectScope>;

/** Shared choices for embedded calendars and the main diary. Keep an unavailable ID explicit. */
export function calendarProjectOptions(objects: readonly Obj[], id: string | undefined, titleOf: (o: Obj) => string, all: string, unavailable: string) {
  const projects = objects.filter((o) => !o.deletedAt && o.typeId === 'project')
    .map((o) => ({ value: o.id, label: titleOf(o) }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  return [{ value: '', label: all }, ...(id && !projects.some((p) => p.value === id) ? [{ value: id, label: unavailable }] : []), ...projects];
}

/** An explicit task/routine context takes precedence over the note where the task was written. */
export function calendarContextMatches(scope: CalendarProjectScope, ownerId: string | null | undefined) {
  if (!scope) return true;
  if (!scope.project || !ownerId) return false;
  return scope.projectIds.has(ownerId) ? scope.project.id === ownerId : scope.noteIds.has(ownerId);
}

type ProjectScope = NonNullable<ReturnType<typeof calendarProjectScope>>;

/** For a tagged row, an explicit project on the row or diary section beats the enclosing note. */
function tagMatchesProject(it: TaggedItem, src: Obj, type: ObjType | undefined, scope: ProjectScope) {
  const id = scope.project!.id;
  const inlineProjects = (line?: JSONContent) =>
    (line?.content ?? []).filter((n) => n.type === 'objectLink' && scope.projectIds.has(n.attrs?.id)).map((n) => n.attrs!.id as string);
  let node: JSONContent | undefined = src.content;
  let groupProjects: string[] = [];
  for (const idx of it.path) {
    node = node?.content?.[idx];
    if (node?.type === 'blockGroup') {
      const owners = inlineProjects(node.content?.[0]);
      if (owners.length) groupProjects = owners;
    }
  }
  if (!node) return false;
  const line = it.isItem ? node.content?.[0] : node;
  const ctx = node.type === 'taskItem' ? node.attrs?.contextId : line && taskTagOf(line)?.attrs?.contextId;
  if (ctx && scope.projectIds.has(ctx)) return ctx === id;

  const related: string[] = [];
  for (const def of type?.properties ?? []) {
    if (def.kind !== 'relation') continue;
    const value = it.fields[type!.id]?.[def.key];
    for (const v of Array.isArray(value) ? value : [value]) {
      if (typeof v === 'string' && v && (def.targetTypeId === 'project' || scope.projectIds.has(v))) related.push(v);
    }
  }
  if (related.length) return related.includes(id);
  const explicit = inlineProjects(line);
  if (explicit.length) return explicit.includes(id);
  if (groupProjects.length) return groupProjects.includes(id);
  return scope.noteIds.has(src.id);
}

export interface CalendarEntry {
  key: string;
  date: string;          // yyyy-MM-dd
  label: string;
  icon?: string;
  color?: string;        // type color, for --type-color
  objectId: string;
  path?: number[];       // only for tagged items, used by requestJump
  fieldKey?: string;     // date property key backing this entry when editable
  isItem?: boolean;      // true for type notes and list/task items (paragraphs have no fields)
  done: boolean | null;  // only for tasks/to-dos
}

/** Take the leading yyyy-MM-dd prefix and verify it is a valid calendar date. */
export function parseCalendarDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const iso = value.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d ? iso : null;
}

/** Date properties available on an object type or supertag. */
export function dateFieldChoices(type?: ObjType): PropertyDef[] {
  return (type?.properties ?? []).filter((p) => p.kind === 'date');
}

function firstDateProp(props: Record<string, unknown> | undefined, dateFields: readonly PropertyDef[]): { key: string; date: string } | null {
  if (!props) return null;
  for (const def of dateFields) {
    const d = parseCalendarDate(props[def.key]);
    if (d) return { key: def.key, date: d };
  }
  return null;
}

function resolveTypeDate(
  obj: Obj,
  field: string,
  dateFields: readonly PropertyDef[],
  createdDay: (o: Obj) => string,
): { date: string; fieldKey?: string } | null {
  if (field === 'note') {
    const date = parseCalendarDate(obj.dailyDate) ?? parseCalendarDate(createdDay(obj));
    return date ? { date } : null;
  }
  if (field) {
    const date = parseCalendarDate(obj.props?.[field]);
    return date ? { date, fieldKey: field } : null;
  }
  const daily = parseCalendarDate(obj.dailyDate);
  if (daily) return { date: daily };
  const prop = firstDateProp(obj.props, dateFields);
  if (prop) return { date: prop.date, fieldKey: prop.key };
  const created = parseCalendarDate(createdDay(obj));
  return created ? { date: created } : null;
}

function resolveTagDate(
  item: TaggedItem,
  src: Obj,
  type: ObjType | undefined,
  field: string,
  dateFields: readonly PropertyDef[],
  createdDay: (o: Obj) => string,
): { date: string; fieldKey?: string } | null {
  if (field === 'note') {
    const date = parseCalendarDate(src.dailyDate) ?? parseCalendarDate(createdDay(src));
    return date ? { date } : null;
  }
  if (field) {
    if (!type) return null;
    const date = parseCalendarDate(item.fields[type.id]?.[field]);
    return date ? { date, fieldKey: field } : null;
  }
  const supertagDate = type ? firstDateProp(item.fields[type.id], dateFields) : null;
  if (supertagDate) return { date: supertagDate.date, fieldKey: supertagDate.key };
  const daily = parseCalendarDate(src.dailyDate);
  return daily ? { date: daily } : null;
}

/** Which date property key new or dragged items should write to, or null when the source has no writable date field. */
export function writableDateField(query: CalendarQuery, type?: ObjType): string | null {
  if (!type) return null;
  const field = query.field ?? '';
  if (field === 'note') return null;
  const dateFields = dateFieldChoices(type);
  if (field) return dateFields.some((p) => p.key === field) ? field : null;
  return dateFields[0]?.key ?? null;
}

/**
 * Whether dragging this entry onto another day can update a date field. Only real date fields are
 * written: `dailyDate` belongs to daily notes and AI logs, and a note's created date can't move.
 */
export function canDragCalendarEntry(entry: CalendarEntry, query: CalendarQuery, type?: ObjType): boolean {
  if (query.source === 'tag') {
    return Boolean(writableDateField(query, type) && entry.isItem && entry.path);
  }
  if (!type || type.id === 'daily' || type.id === 'ai-log') return false;
  if (entry.objectId.startsWith('daily-') || entry.objectId.startsWith('ai-log-')) return false;
  return Boolean(entry.fieldKey ?? writableDateField(query, type));
}

/** Return a copy of `doc` with `fields[typeId][fieldKey]` updated (or deleted when null) on the list/task item at `path`. */
export function patchItemFieldInDoc(
  doc: JSONContent | undefined,
  path: readonly number[],
  typeId: string,
  fieldKey: string,
  value: string | null,
): JSONContent | null {
  if (!doc || !path.length) return null;
  const copy: JSONContent = JSON.parse(JSON.stringify(doc));
  let node: JSONContent | undefined = copy;
  for (const idx of path) {
    node = node?.content?.[idx];
    if (!node) return null;
  }
  if (node.type !== 'listItem' && node.type !== 'taskItem') return null;
  const fields: ItemFields = { ...((node.attrs?.fields as ItemFields | null) ?? {}) };
  const bucket = { ...(fields[typeId] ?? {}) };
  if (value === null || value === '') delete bucket[fieldKey];
  else bucket[fieldKey] = value;
  fields[typeId] = bucket;
  node.attrs = { ...(node.attrs ?? {}), fields };
  return copy;
}

/** Group matching notes or tagged items by yyyy-MM-dd for the inline calendar block. */
export function calendarEntries(args: {
  query: CalendarQuery;
  /** Resolve once with calendarProjectScope; also used to constrain day actions in the UI. */
  projectScope?: ReturnType<typeof calendarProjectScope>;
  objects: readonly Obj[];
  types: readonly ObjType[];
  items: readonly TaggedItem[];
  titleOf: (o: Obj) => string;
  createdDay: (o: Obj) => string;
}): Map<string, CalendarEntry[]> {
  const { query, objects, types, items, titleOf, createdDay } = args;
  const byDate = new Map<string, CalendarEntry[]>();
  const scope = query.projectId ? args.projectScope : null;
  // A deleted/retyped project (or a stale/missing scope) must not silently reveal every note.
  if (query.projectId && scope?.project?.id !== query.projectId) return byDate;
  const field = query.field ?? '';
  const push = (entry: CalendarEntry) => {
    const list = byDate.get(entry.date);
    if (list) list.push(entry);
    else byDate.set(entry.date, [entry]);
  };

  if (query.source === 'type') {
    const type = query.type ? types.find((t) => t.id === query.type) : undefined;
    if (!type) return byDate;
    const dateFields = dateFieldChoices(type);
    for (const o of objects) {
      if (o.deletedAt || o.typeId !== type.id || (scope && !scope.noteIds.has(o.id))) continue;
      const resolved = resolveTypeDate(o, field, dateFields, createdDay);
      if (!resolved) continue;
      push({
        key: `o:${o.id}`,
        date: resolved.date,
        label: titleOf(o),
        icon: o.icon || type.icon,
        color: type.color,
        objectId: o.id,
        fieldKey: resolved.fieldKey,
        isItem: !o.dailyDate,
        done: null,
      });
    }
  } else {
    const tag = normalizeTagName(query.tag ?? '');
    if (!tag) return byDate;
    const type = supertagFor(types, tag);
    const dateFields = dateFieldChoices(type);
    const activeById = new Map<string, Obj>();
    for (const o of objects) if (!o.deletedAt) activeById.set(o.id, o);

    for (const it of items) {
      if (!it.tags.includes(tag)) continue;
      const src = activeById.get(it.objectId);
      if (!src || (scope && !tagMatchesProject(it, src, type, scope))) continue;
      const resolved = resolveTagDate(it, src, type, field, dateFields, createdDay);
      if (!resolved) continue;
      push({
        key: `t:${it.objectId}:${it.path.join('.')}`,
        date: resolved.date,
        label: it.text || titleOf(src),
        icon: it.done != null ? (it.done ? '☑' : '☐') : (type?.icon || src.icon || undefined),
        color: type?.color,
        objectId: it.objectId,
        path: it.path,
        fieldKey: resolved.fieldKey,
        isItem: it.isItem,
        done: it.done,
      });
    }
  }

  for (const list of byDate.values()) {
    list.sort((a, b) => {
      const da = a.done === true ? 1 : 0;
      const db = b.done === true ? 1 : 0;
      if (da !== db) return da - db;
      return a.label.localeCompare(b.label, undefined, { numeric: true });
    });
  }
  return byDate;
}
