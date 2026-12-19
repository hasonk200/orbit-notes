import type { Obj, ObjType, PropertyDef } from '../db/schema';
import { normalizeTagName, supertagFor, type TaggedItem } from './supertags';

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

function firstDateProp(props: Record<string, unknown> | undefined, dateFields: readonly PropertyDef[]): string | null {
  if (!props) return null;
  for (const def of dateFields) {
    const d = parseCalendarDate(props[def.key]);
    if (d) return d;
  }
  return null;
}

function resolveTypeDate(
  obj: Obj,
  field: string,
  dateFields: readonly PropertyDef[],
  createdDay: (o: Obj) => string,
): string | null {
  if (field === 'note') return parseCalendarDate(obj.dailyDate) ?? parseCalendarDate(createdDay(obj));
  if (field) return parseCalendarDate(obj.props?.[field]);
  return parseCalendarDate(obj.dailyDate) ?? firstDateProp(obj.props, dateFields) ?? parseCalendarDate(createdDay(obj));
}

function resolveTagDate(
  item: TaggedItem,
  src: Obj,
  type: ObjType | undefined,
  field: string,
  dateFields: readonly PropertyDef[],
  createdDay: (o: Obj) => string,
): string | null {
  if (field === 'note') return parseCalendarDate(src.dailyDate) ?? parseCalendarDate(createdDay(src));
  if (field) return type ? parseCalendarDate(item.fields[type.id]?.[field]) : null;
  const supertagDate = type ? firstDateProp(item.fields[type.id], dateFields) : null;
  return supertagDate ?? parseCalendarDate(src.dailyDate);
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
      const date = resolveTypeDate(o, field, dateFields, createdDay);
      if (!date) continue;
      push({
        key: `o:${o.id}`,
        date,
        label: titleOf(o),
        icon: o.icon || type.icon,
        color: type.color,
        objectId: o.id,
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
      const date = resolveTagDate(it, src, type, field, dateFields, createdDay);
      if (!date) continue;
      push({
        key: `t:${it.objectId}:${it.path.join('.')}`,
        date,
        label: it.text || titleOf(src),
        icon: it.done != null ? (it.done ? '☑' : '☐') : (type?.icon || src.icon || undefined),
        color: type?.color,
        objectId: it.objectId,
        path: it.path,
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
