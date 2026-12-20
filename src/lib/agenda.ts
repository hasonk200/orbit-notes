import { addDays } from 'date-fns';
import type { Obj, TaskRec } from '../db/schema';
import { calendarContextMatches, type CalendarProjectScope } from './calendarBlock';
import { fromISODate, toISODate } from './dates';

export function agendaGroups(tasks: readonly TaskRec[], objects: ReadonlyMap<string, Obj>, today: string, scope: CalendarProjectScope = null) {
  const end = toISODate(addDays(fromISODate(today), 7)); // exclusive; exactly seven local dates
  const next: TaskRec[] = [], overdue: TaskRec[] = [];
  for (const t of tasks) {
    const src = objects.get(t.objectId);
    if (t.done || !t.due || t.due >= end || !t.text.trim() || !src || src.deletedAt
      || !calendarContextMatches(scope, t.contextId || t.objectId)) continue;
    (t.due < today ? overdue : next).push(t);
  }
  const byDue = (a: TaskRec, b: TaskRec) => a.due!.localeCompare(b.due!) || a.id.localeCompare(b.id);
  return { next: next.sort(byDue), overdue: overdue.sort(byDue) };
}
