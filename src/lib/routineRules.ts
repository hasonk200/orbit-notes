/**
 * Routine rules without the app's database or UI, so the Orbit API (functions/) can share them.
 * The app's routine helpers live in ./routines, which re-exports everything here.
 */
import { addDays, differenceInCalendarDays, isValid, startOfWeek, subMonths } from 'date-fns';
import type { Space } from '../db/schema';
import { fromISODate, logicalDay, toISODate, todayISO } from './dates';

export type RoutineCadence = 'daily' | 'weekdays' | 'weekends' | 'weekly' | 'monthly';
export type RoutineTimeSlot = 'anytime' | 'morning' | 'afternoon' | 'evening';

export interface RoutineRec {
  id: string;
  title: string;
  note?: string;
  icon?: string | null;
  cadence: RoutineCadence;
  /** For 'weekly': 0 (Sun) .. 6 (Sat), sorted unique. */
  weekdays?: number[];
  /** For 'monthly': 1..31. */
  monthDay?: number;
  /** For 'monthly': show the routine this many days before its day (1..MAX_ROUTINE_LEAD_DAYS). */
  remindDaysBefore?: number;
  /**
   * Just a heads-up (e.g. "the card statement is out"): acknowledged with "Got it" rather than done,
   * left out of progress and streaks, and gone once its day has passed even if never acknowledged.
   */
  notice?: boolean;
  timeSlot?: RoutineTimeSlot;
  contextId?: string | null;
  space?: Space;
  /** Locked by the user: AI apps can never see or change it. Left off when unlocked. */
  private?: boolean;
  /** ISO date `yyyy-MM-dd` -> completion timestamp (ms). */
  completions: Record<string, number>;
  order: number;
  createdAt: number;
  updatedAt: number;
}

export const ROUTINE_KEY_PREFIX = 'routine-';
export const routineMetaKey = (id: string) => `${ROUTINE_KEY_PREFIX}${id}`;
export const isRoutineMetaKey = (key: unknown): key is string =>
  typeof key === 'string' && key.startsWith(ROUTINE_KEY_PREFIX);

export function effectiveMonthDay(year: number, monthIndex0: number, monthDay: number): number {
  const daysInMonth = new Date(year, monthIndex0 + 1, 0).getDate();
  return Math.min(Math.max(1, Math.floor(monthDay || 1)), daysInMonth);
}

/** Mon..Sun ISO dates for the week containing `iso`. */
export function weekIsoDates(iso: string): string[] {
  const d = fromISODate(iso);
  if (!isValid(d)) return [iso];
  const mon = startOfWeek(d, { weekStartsOn: 1 });
  return Array.from({ length: 7 }, (_, i) => toISODate(addDays(mon, i)));
}

/** True when `iso` falls on one of the routine's scheduled calendar days. */
export function isRoutineScheduledOnDate(r: Pick<RoutineRec, 'cadence' | 'weekdays' | 'monthDay'>, iso: string): boolean {
  const d = fromISODate(iso);
  if (!isValid(d)) return false;
  const dow = d.getDay();
  switch (r.cadence) {
    case 'daily':
      return true;
    case 'weekdays':
      return dow >= 1 && dow <= 5;
    case 'weekends':
      return dow === 0 || dow === 6;
    case 'weekly': {
      const days = r.weekdays?.length ? r.weekdays : [1];
      return days.includes(dow);
    }
    case 'monthly':
      return d.getDate() === effectiveMonthDay(d.getFullYear(), d.getMonth(), r.monthDay ?? 1);
  }
}

/** Longest lead time: shorter than the shortest gap between two monthly dates, so the reminders of two months never overlap. */
export const MAX_ROUTINE_LEAD_DAYS = 27;

/** How many days early a routine shows up (0 = only on its day). Only monthly routines have a lead time. */
export function routineLeadDays(r: Pick<RoutineRec, 'cadence' | 'remindDaysBefore'>): number {
  if (r.cadence !== 'monthly') return 0;
  const days = Math.floor(Number(r.remindDaysBefore) || 0);
  return Math.min(Math.max(days, 0), MAX_ROUTINE_LEAD_DAYS);
}

/** Tidy a routine after an edit: drop fields its cadence does not use and clamp the rest. Returns a new record. */
export function normalizeRoutine(r: RoutineRec): RoutineRec {
  const next: RoutineRec = { ...r };
  if (next.cadence !== 'weekly') delete next.weekdays;
  else next.weekdays = [...new Set(next.weekdays?.length ? next.weekdays : [1])].sort((a, b) => a - b);
  if (next.cadence !== 'monthly') delete next.monthDay;
  else next.monthDay = Math.min(31, Math.max(1, Math.floor(next.monthDay ?? 1)));
  if (routineLeadDays(next)) next.remindDaysBefore = routineLeadDays(next);
  else delete next.remindDaysBefore;
  if (!next.notice) delete next.notice;
  if (!next.note?.trim()) delete next.note;
  else next.note = next.note.trim();
  if (!next.icon) delete next.icon;
  if (next.space !== 'ai') delete next.space;
  if (next.private !== true) delete next.private;
  return next;
}

/** The date of a monthly routine's day in the month `offset` months after the one containing `d`. */
function monthlyTarget(d: Date, offset: number, monthDay: number | undefined): Date {
  const first = new Date(d.getFullYear(), d.getMonth() + offset, 1);
  return new Date(first.getFullYear(), first.getMonth(), effectiveMonthDay(first.getFullYear(), first.getMonth(), monthDay ?? 1));
}

/**
 * The coming day of a monthly routine when `iso` falls in its reminder window (1..lead days before it), else null.
 * While this month's day has passed without a check-off, the routine stays on this month instead.
 */
export function upcomingRoutineDate(
  r: Pick<RoutineRec, 'cadence' | 'monthDay' | 'remindDaysBefore' | 'notice' | 'completions'> & { createdAt?: number },
  iso: string,
): string | null {
  const lead = routineLeadDays(r);
  const d = fromISODate(iso);
  if (!lead || !isValid(d)) return null;
  const thisMonth = monthlyTarget(d, 0, r.monthDay);
  const createdIso = r.createdAt ? toISODate(logicalDay(new Date(r.createdAt))) : '';
  // A heads-up is never overdue: it is gone once its day has passed.
  const overdue = !r.notice && thisMonth <= d && toISODate(thisMonth) >= createdIso && !isRoutineDoneForDate(r, iso);
  if (overdue) return null;
  for (const offset of [0, 1]) {
    const target = monthlyTarget(d, offset, r.monthDay);
    const left = differenceInCalendarDays(target, d);
    if (left > 0 && left <= lead) return toISODate(target);
  }
  return null;
}

/** The day a check-off made on `iso` counts for: the coming day while in the reminder window, else `iso` itself. */
export function routineDateFor(
  r: Pick<RoutineRec, 'cadence' | 'monthDay' | 'remindDaysBefore' | 'notice' | 'completions'> & { createdAt?: number },
  iso: string,
): string {
  return upcomingRoutineDate(r, iso) ?? iso;
}

/** True when the routine counts as completed for the period containing `iso`. */
export function isRoutineDoneForDate(r: Pick<RoutineRec, 'cadence' | 'completions'>, iso: string): boolean {
  const map = r.completions ?? {};
  if (r.cadence === 'weekends') {
    return weekIsoDates(iso).some((d) => Boolean(map[d]));
  }
  if (r.cadence === 'monthly') {
    const ym = iso.slice(0, 7);
    return Object.keys(map).some((k) => k.startsWith(ym));
  }
  return Boolean(map[iso]);
}

/**
 * True when a routine should appear on `iso`'s due list.
 * Monthly routines stay due for the rest of the month once their target day arrives until checked off.
 */
export function isRoutineDueOnDate(
  r: Pick<RoutineRec, 'cadence' | 'weekdays' | 'monthDay' | 'remindDaysBefore' | 'notice' | 'completions'> & { createdAt?: number },
  iso: string,
  refTodayIso = todayISO(),
): boolean {
  if (isRoutineScheduledOnDate(r, iso)) return true;
  if (r.cadence === 'monthly' && iso === refTodayIso) {
    // In the reminder window: due until checked off, and still listed on the day it was checked.
    const upcoming = upcomingRoutineDate(r, iso);
    if (upcoming) {
      const checkedAt = r.completions?.[upcoming];
      return !isRoutineDoneForDate(r, upcoming) || (checkedAt !== undefined && toISODate(logicalDay(new Date(checkedAt))) === iso);
    }
    if (r.notice) return false;
    const d = fromISODate(iso);
    if (!isValid(d)) return false;
    const target = effectiveMonthDay(d.getFullYear(), d.getMonth(), r.monthDay ?? 1);
    const scheduledIso = toISODate(new Date(d.getFullYear(), d.getMonth(), target));
    const createdIso = r.createdAt ? toISODate(logicalDay(new Date(r.createdAt))) : '';
    if (createdIso && scheduledIso < createdIso) return false;
    if (d.getDate() >= target && (!isRoutineDoneForDate(r, iso) || Boolean(r.completions?.[iso]))) return true;
  }
  return false;
}

/** Return a copy of `r` with its completion state for `iso` toggled. */
export function toggleRoutineForDate(r: RoutineRec, iso: string, now = Date.now()): RoutineRec {
  const next = { ...(r.completions ?? {}) };
  const wasDone = isRoutineDoneForDate(r, iso);
  if (wasDone) {
    if (r.cadence === 'weekends') {
      for (const d of weekIsoDates(iso)) delete next[d];
    } else if (r.cadence === 'monthly') {
      const ym = iso.slice(0, 7);
      for (const k of Object.keys(next)) {
        if (k.startsWith(ym)) delete next[k];
      }
    } else {
      delete next[iso];
    }
  } else {
    next[iso] = now;
    const keys = Object.keys(next);
    if (keys.length > 400) {
      const ref = fromISODate(iso);
      const cutoff = isValid(ref) ? toISODate(addDays(ref, -400)) : '';
      if (cutoff) {
        for (const k of keys) {
          if (k < cutoff) delete next[k];
        }
      }
    }
  }
  return { ...r, completions: next, updatedAt: now };
}

/** Consecutive scheduled periods completed up to `refIso`. */
export function routineStreak(
  r: Pick<RoutineRec, 'cadence' | 'weekdays' | 'monthDay' | 'completions'>,
  refIso = todayISO(),
): number {
  const ref = fromISODate(refIso);
  if (!isValid(ref)) return 0;

  if (r.cadence === 'weekends') {
    let streak = 0;
    for (let w = 0; w < 104; w++) {
      const probe = toISODate(addDays(ref, -7 * w));
      if (isRoutineDoneForDate(r, probe)) streak++;
      else if (w === 0) continue;
      else break;
    }
    return streak;
  }

  if (r.cadence === 'monthly') {
    let streak = 0;
    for (let m = 0; m < 60; m++) {
      const probe = toISODate(subMonths(ref, m));
      if (isRoutineDoneForDate(r, probe)) streak++;
      else if (m === 0) continue;
      else break;
    }
    return streak;
  }

  let streak = 0;
  for (let d = 0; d < 366; d++) {
    const iso = toISODate(addDays(ref, -d));
    if (!isRoutineScheduledOnDate(r, iso)) continue;
    if (isRoutineDoneForDate(r, iso)) streak++;
    else if (d === 0) continue;
    else break;
  }
  return streak;
}

export type RoutineDotState = 'done' | 'missed' | 'today-open' | 'off';

export function last7DaysStatus(
  r: Pick<RoutineRec, 'cadence' | 'weekdays' | 'monthDay' | 'completions'> & { createdAt?: number },
  refIso = todayISO(),
): { iso: string; state: RoutineDotState }[] {
  const ref = fromISODate(refIso);
  if (!isValid(ref)) return [];
  // Days before the routine existed weren't missed; show them as neutral.
  const createdIso = r.createdAt ? toISODate(logicalDay(new Date(r.createdAt))) : '';
  const out: { iso: string; state: RoutineDotState }[] = [];
  for (let offset = -6; offset <= 0; offset++) {
    const iso = toISODate(addDays(ref, offset));
    if (createdIso && iso < createdIso && !r.completions?.[iso]) {
      out.push({ iso, state: 'off' });
      continue;
    }
    const scheduled = isRoutineScheduledOnDate(r, iso);
    const doneExplicit = Boolean(r.completions?.[iso]);
    const donePeriod = isRoutineDoneForDate(r, iso);
    let state: RoutineDotState = 'off';
    if (doneExplicit || (scheduled && donePeriod)) state = 'done';
    else if (scheduled) state = iso === refIso ? 'today-open' : 'missed';
    out.push({ iso, state });
  }
  return out;
}

export const TIME_SLOT_ORDER: Record<RoutineTimeSlot, number> = {
  morning: 0,
  afternoon: 1,
  evening: 2,
  anytime: 3,
};

export function sortRoutines(list: RoutineRec[]): RoutineRec[] {
  return [...list].sort(
    (a, b) =>
      a.order - b.order ||
      TIME_SLOT_ORDER[a.timeSlot ?? 'anytime'] - TIME_SLOT_ORDER[b.timeSlot ?? 'anytime'] ||
      a.createdAt - b.createdAt,
  );
}

/** The weekdays (0 = Sun) a cadence repeats on, for the day picker. Monthly routines have none. */
export function routineDays(cadence: RoutineCadence, weekdays?: number[]): number[] {
  switch (cadence) {
    case 'daily':
      return [0, 1, 2, 3, 4, 5, 6];
    case 'weekdays':
      return [1, 2, 3, 4, 5];
    case 'weekends':
      return [0, 6];
    case 'weekly':
      return weekdays?.length ? [...weekdays].sort((a, b) => a - b) : [1];
    case 'monthly':
      return [];
  }
}

/**
 * Tapping a day in the picker: switch that day on or off and pick the cadence that means exactly those days.
 * At least one day stays on. "Weekends" (done once per weekend) is never chosen this way: picking Sat and Sun means both days.
 */
export function pickRoutineDay(cadence: RoutineCadence, weekdays: number[] | undefined, day: number): { cadence: RoutineCadence; weekdays: number[] } {
  const current = cadence === 'monthly' ? [] : routineDays(cadence, weekdays);
  const next = current.includes(day) ? current.filter((d) => d !== day) : [...current, day].sort((a, b) => a - b);
  if (!next.length) return { cadence, weekdays: current };
  if (next.length === 7) return { cadence: 'daily', weekdays: next };
  if (next.join() === '1,2,3,4,5') return { cadence: 'weekdays', weekdays: next };
  return { cadence: 'weekly', weekdays: next };
}
