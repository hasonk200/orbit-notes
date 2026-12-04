import { db, uid, type Space } from '../db/schema';
import { todayISO } from './dates';
import { isChinese, type Translate } from './i18n';
import { spaceMark } from './spaces';
import { useUI } from '../store/uiStore';
import { ROUTINE_KEY_PREFIX, routineMetaKey, toggleRoutineForDate, type RoutineCadence, type RoutineRec, type RoutineTimeSlot } from './routineRules';

export * from './routineRules';

export const ROUTINE_EMOJI_CHOICES = ['💊', '📊', '💰', '🏃', '💧', '📖', '🧹', '🧘', '🛏️', '✉️'];

const SHORT_WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SHORT_WEEKDAYS_ZH = ['日', '一', '二', '三', '四', '五', '六'];

export function weekdayShortLabel(dow: number, tr: Translate): string {
  const idx = ((dow % 7) + 7) % 7;
  return isChinese(tr.language) ? SHORT_WEEKDAYS_ZH[idx] : SHORT_WEEKDAYS_EN[idx];
}

export function formatRoutineCadence(r: Pick<RoutineRec, 'cadence' | 'weekdays' | 'monthDay'>, tr: Translate): string {
  switch (r.cadence) {
    case 'daily':
      return tr('Every day');
    case 'weekdays':
      return tr('Weekdays');
    case 'weekends':
      return tr('Every weekend');
    case 'weekly': {
      const days = [...new Set(r.weekdays?.length ? r.weekdays : [1])].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
      const joined = days.map((d) => weekdayShortLabel(d, tr)).join(isChinese(tr.language) ? '、' : ', ');
      return tr('Every {days}', { days: joined });
    }
    case 'monthly':
      return tr('Monthly on day {day}', { day: r.monthDay ?? 1 });
  }
}

export async function createRoutine(input: {
  title: string;
  note?: string;
  icon?: string | null;
  cadence: RoutineCadence;
  weekdays?: number[];
  monthDay?: number;
  timeSlot?: RoutineTimeSlot;
  contextId?: string | null;
  space?: Space;
}): Promise<RoutineRec | null> {
  const title = input.title.trim();
  if (!title) return null;
  const existing = await db.meta.where('key').startsWith(ROUTINE_KEY_PREFIX).toArray();
  const now = Date.now();
  const space = input.space ?? useUI.getState().space;
  const rec: RoutineRec = {
    id: uid(),
    title,
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    ...(input.icon ? { icon: input.icon } : {}),
    cadence: input.cadence,
    ...(input.cadence === 'weekly'
      ? { weekdays: [...new Set(input.weekdays?.length ? input.weekdays : [1])].sort((a, b) => a - b) }
      : {}),
    ...(input.cadence === 'monthly'
      ? { monthDay: Math.min(31, Math.max(1, Math.floor(input.monthDay ?? 1))) }
      : {}),
    timeSlot: input.timeSlot ?? 'anytime',
    contextId: input.contextId || null,
    ...spaceMark(space),
    completions: {},
    order: existing.length,
    createdAt: now,
    updatedAt: now,
  };
  if (rec.space !== 'ai') delete rec.space;
  await db.meta.put({ key: routineMetaKey(rec.id), value: rec });
  return rec;
}

export async function updateRoutine(
  id: string,
  patch: Partial<Omit<RoutineRec, 'id' | 'createdAt'>>,
): Promise<RoutineRec | null> {
  const key = routineMetaKey(id);
  const row = await db.meta.get(key);
  const cur = row?.value as RoutineRec | undefined;
  if (!cur) return null;
  const next: RoutineRec = {
    ...cur,
    ...patch,
    id: cur.id,
    createdAt: cur.createdAt,
    updatedAt: Math.max(Date.now(), cur.updatedAt + 1),
  };
  if (next.cadence !== 'weekly') delete next.weekdays;
  else next.weekdays = [...new Set(next.weekdays?.length ? next.weekdays : [1])].sort((a, b) => a - b);
  if (next.cadence !== 'monthly') delete next.monthDay;
  else next.monthDay = Math.min(31, Math.max(1, Math.floor(next.monthDay ?? 1)));
  if (!next.note?.trim()) delete next.note;
  else next.note = next.note.trim();
  if (!next.icon) delete next.icon;
  if (next.space !== 'ai') delete next.space;
  await db.meta.put({ key, value: next });
  return next;
}

export async function toggleRoutine(id: string, iso = todayISO()): Promise<RoutineRec | null> {
  const key = routineMetaKey(id);
  const row = await db.meta.get(key);
  const cur = row?.value as RoutineRec | undefined;
  if (!cur) return null;
  const now = Math.max(Date.now(), cur.updatedAt + 1);
  const next = toggleRoutineForDate(cur, iso, now);
  await db.meta.put({ key, value: next });
  return next;
}

export async function deleteRoutine(id: string) {
  await db.meta.delete(routineMetaKey(id));
}

