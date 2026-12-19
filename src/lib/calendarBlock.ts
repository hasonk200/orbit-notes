import type { JSONContent, Obj, ObjType, PropertyDef } from '../db/schema';
import { normalizeTagName, supertagFor, type ItemFields, type TaggedItem } from './supertags';

export interface CalendarQuery {
  source: 'type' | 'tag';
  type?: string;   // type id, when source = 'type'
  tag?: string;    // normalized tag, when source = 'tag'
  field?: string;  // '' = automatic; 'note' = note's own date; else date property key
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
  objects: readonly Obj[];
  types: readonly ObjType[];
  items: readonly TaggedItem[];
  titleOf: (o: Obj) => string;
  createdDay: (o: Obj) => string;
}): Map<string, CalendarEntry[]> {
  const { query, objects, types, items, titleOf, createdDay } = args;
  const byDate = new Map<string, CalendarEntry[]>();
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
      if (o.deletedAt || o.typeId !== type.id) continue;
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
      if (!src) continue;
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
