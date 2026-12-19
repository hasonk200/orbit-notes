import { addDays, format, formatDistanceToNow, isValid, parseISO } from 'date-fns';
import { zhCN } from 'date-fns/locale/zh-CN';
import { zhTW } from 'date-fns/locale/zh-TW';
import { translators, type Language, type Translate } from './i18n';

const dateLocale = (language: Language) => (language === 'zh-Hans' ? zhCN : language === 'zh-Hant' ? zhTW : undefined);

export const toISODate = (d: Date) => format(d, 'yyyy-MM-dd');
/** "Day starts at": hours after midnight that still count as the previous day (night shifts). Kept on this device. */
export const MAX_DAY_START_HOUR = 6;
const DAY_START_KEY = 'orbit-day-start';
const validHour = (v: unknown) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= MAX_DAY_START_HOUR ? n : 0;
};
let dayStartHour = (() => {
  try {
    return typeof localStorage === 'undefined' ? 0 : validHour(localStorage.getItem(DAY_START_KEY));
  } catch {
    return 0;
  }
})();
export const getDayStartHour = () => dayStartHour;
export function setDayStartHour(hour: number) {
  dayStartHour = validHour(hour);
  try {
    if (dayStartHour) localStorage.setItem(DAY_START_KEY, String(dayStartHour));
    else localStorage.removeItem(DAY_START_KEY);
  } catch {
    /* ignore */
  }
}

/** The date `now` belongs to (local midnight): before `startHour` it is still the previous day. */
export function logicalDay(now = new Date(), startHour = dayStartHour) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getHours() < startHour ? 1 : 0));
}
/** Today under the "Day starts at" setting. Use this (not `new Date()`) for anything that decides "today". */
export const todayDate = () => logicalDay();
export const todayISO = () => toISODate(todayDate());

/** Which "done" group a completion time falls in, by the same day boundary as today. */
export function dayBucket(ts: number): 'Today' | 'Yesterday' | 'Earlier' {
  const iso = toISODate(logicalDay(new Date(ts)));
  if (iso === todayISO()) return 'Today';
  if (iso === toISODate(addDays(todayDate(), -1))) return 'Yesterday';
  return 'Earlier';
}
export const fromISODate = (s: string) => parseISO(s);

export function dateLabel(date: Date, t: Translate, enPattern: string, zhPattern = enPattern) {
  const locale = dateLocale(t.language);
  return locale ? format(date, zhPattern, { locale }) : format(date, enPattern);
}

export function relativeTime(time: number, t: Translate) {
  return formatDistanceToNow(time, { addSuffix: true, locale: dateLocale(t.language) });
}

export function dailyTitle(iso: string, t = translators.en) {
  const d = parseISO(iso);
  return isValid(d) ? dateLabel(d, t, 'EEEE, MMMM d, yyyy', 'yyyy年M月d日 EEEE') : iso;
}

export function shortDate(iso?: string | null, t = translators.en) {
  if (!iso) return '';
  const d = parseISO(iso);
  if (!isValid(d)) return iso;
  const today = todayISO();
  if (iso === today) return t('Today');
  if (iso === toISODate(addDays(todayDate(), 1))) return t('Tomorrow');
  if (iso === toISODate(addDays(todayDate(), -1))) return t('Yesterday');
  return d.getFullYear() === todayDate().getFullYear() ? dateLabel(d, t, 'MMM d', 'M月d日') : dateLabel(d, t, 'MMM d, yyyy', 'yyyy年M月d日');
}

/** Accept relative date shortcuts in English and Chinese, as well as calendar dates. */
export function parseQuickDate(q: string, now = todayDate()): string | null {
  const s = q.normalize('NFKC').trim().toLowerCase();
  if (!s) return null;
  if (['today', 'tod', '今天', '今日'].includes(s)) return toISODate(now);
  if (['tomorrow', 'tom', 'tmr', '明天', '聽日'].includes(s)) return toISODate(addDays(now, 1));
  if (['yesterday', '昨天', '琴日'].includes(s)) return toISODate(addDays(now, -1));
  if (['next week', 'nextweek', '下週', '下周', '下星期'].includes(s)) return toISODate(addDays(now, 7));
  const plus = s.match(/^\+(\d+)d?$/);
  if (plus) {
    const date = addDays(now, Number(plus[1]));
    return isValid(date) && date.getFullYear() <= 9999 ? toISODate(date) : null;
  }
  const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const zhWeekday = s.match(/^(?:週|周|星期)([日天一二三四五六])$/)?.[1];
  const di = zhWeekday ? '日一二三四五六'.indexOf(zhWeekday === '天' ? '日' : zhWeekday) : days.findIndex((d) => s.length >= 3 && d.startsWith(s));
  if (di >= 0) {
    let diff = (di - now.getDay() + 7) % 7;
    if (diff === 0) diff = 7;
    return toISODate(addDays(now, diff));
  }
  const date = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/) ?? s.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日$/);
  if (date) {
    const [y, m, d] = date.slice(1).map(Number);
    const dt = new Date(y, m - 1, d);
    return isValid(dt) && dt.getFullYear() === y && dt.getMonth() === m - 1 ? toISODate(dt) : null;
  }
  return null;
}
