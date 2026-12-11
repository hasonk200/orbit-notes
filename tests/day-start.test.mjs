// Every test here runs in Toronto time, so the daylight-saving dates below are real changes.
process.env.TZ = 'America/Toronto';

import assert from 'node:assert/strict';
import { after, afterEach, mock, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  appType: 'custom',
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
after(() => vite.close());

const { dayBucket, getDayStartHour, logicalDay, parseQuickDate, setDayStartHour, shortDate, toISODate, todayISO } =
  await vite.ssrLoadModule('/src/lib/dates.ts');
const { isRoutineDueOnDate, last7DaysStatus } = await vite.ssrLoadModule('/src/lib/routineRules.ts');
const { shiftDate } = await vite.ssrLoadModule('/src/lib/workstation.ts');

/** A local Toronto time. */
const at = (y, m, d, h, min = 0) => new Date(y, m - 1, d, h, min);
const day = (date, startHour) => toISODate(logicalDay(date, startHour));

afterEach(() => {
  mock.timers.reset();
  setDayStartHour(0);
});

test('Toronto time zone is in effect for these tests', () => {
  assert.equal(at(2026, 7, 1, 12).getTimezoneOffset(), 240); // EDT
  assert.equal(at(2026, 12, 10, 12).getTimezoneOffset(), 300); // EST
});

test('by default the day starts at midnight', () => {
  assert.equal(getDayStartHour(), 0);
  assert.equal(day(at(2026, 12, 10, 0, 0), 0), '2026-12-10');
  assert.equal(day(at(2026, 12, 10, 0, 30), 0), '2026-12-10');
  assert.equal(day(at(2026, 12, 9, 23, 59), 0), '2026-12-09');
});

test('with the day starting at 5:00, 00:30 and 04:59 still belong to the day before; 05:00 is the new day', () => {
  assert.equal(day(at(2026, 12, 10, 0, 30), 5), '2026-12-09');
  assert.equal(day(at(2026, 12, 10, 4, 59), 5), '2026-12-09');
  assert.equal(day(at(2026, 12, 10, 5, 0), 5), '2026-12-10');
  assert.equal(day(at(2026, 12, 10, 23, 59), 5), '2026-12-10');
  // Across a month and a year boundary.
  assert.equal(day(at(2027, 1, 1, 2, 0), 5), '2026-12-31');
  assert.equal(day(at(2026, 3, 1, 4, 59), 5), '2026-02-28');
});

test('spring forward (Toronto, 2026-03-08 02:00 → 03:00) keeps the boundary at 5:00', () => {
  assert.equal(day(at(2026, 3, 8, 0, 30), 5), '2026-03-07');
  assert.equal(day(at(2026, 3, 8, 1, 59), 5), '2026-03-07');
  assert.equal(day(at(2026, 3, 8, 3, 30), 5), '2026-03-07'); // 02:xx doesn't exist that night
  assert.equal(day(at(2026, 3, 8, 4, 59), 5), '2026-03-07');
  assert.equal(day(at(2026, 3, 8, 5, 0), 5), '2026-03-08');
  // The returned day is that date's local midnight.
  const d = logicalDay(at(2026, 3, 8, 4, 59), 5);
  assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()], [2026, 2, 7, 0]);
});

test('fall back (Toronto, 2026-11-01 02:00 → 01:00) keeps the boundary at 5:00', () => {
  const firstOneThirty = at(2026, 11, 1, 1, 30); // EDT
  const secondOneThirty = new Date(firstOneThirty.getTime() + 60 * 60 * 1000); // the repeated hour, EST
  assert.equal(secondOneThirty.getHours(), 1);
  assert.equal(day(firstOneThirty, 5), '2026-10-31');
  assert.equal(day(secondOneThirty, 5), '2026-10-31');
  assert.equal(day(at(2026, 11, 1, 4, 59), 5), '2026-10-31');
  assert.equal(day(at(2026, 11, 1, 5, 0), 5), '2026-11-01');
});

test('the setting only accepts whole hours from 0 to 6', () => {
  setDayStartHour(5);
  assert.equal(getDayStartHour(), 5);
  setDayStartHour(9);
  assert.equal(getDayStartHour(), 0);
  setDayStartHour(-1);
  assert.equal(getDayStartHour(), 0);
  setDayStartHour(2.5);
  assert.equal(getDayStartHour(), 0);
  setDayStartHour(6);
  assert.equal(getDayStartHour(), 6);
});

test('today, tomorrow, @dates and "done today" all follow the setting', () => {
  mock.timers.enable({ apis: ['Date'], now: at(2026, 12, 10, 1, 30) });
  assert.equal(todayISO(), '2026-12-10');
  setDayStartHour(5);
  assert.equal(todayISO(), '2026-12-09');
  assert.equal(parseQuickDate('明天'), '2026-12-10');
  assert.equal(parseQuickDate('today'), '2026-12-09');
  assert.equal(shortDate('2026-12-09'), 'Today');
  assert.equal(shortDate('2026-12-10'), 'Tomorrow');
  assert.equal(shortDate('2026-12-08'), 'Yesterday');
  // Checked off at 00:10 tonight: still "today" with the day starting at 5:00.
  assert.equal(dayBucket(at(2026, 12, 10, 0, 10).getTime()), 'Today');
  assert.equal(dayBucket(at(2026, 12, 9, 4, 0).getTime()), 'Yesterday');
  assert.equal(dayBucket(at(2026, 12, 7, 12, 0).getTime()), 'Earlier');
});

test('with the setting at 5, "today" matches the workstation shift date', () => {
  for (const t of [at(2026, 12, 10, 0, 30), at(2026, 12, 10, 4, 59), at(2026, 12, 10, 5, 0), at(2026, 3, 8, 3, 30), at(2026, 11, 1, 1, 30)]) {
    assert.equal(day(t, 5), shiftDate(t), t.toString());
  }
});

test('routines created or checked off after midnight respect the "Day starts at" boundary', () => {
  setDayStartHour(5);
  // Created at 01:30 on Dec 10 → logical creation date is Dec 9 (not Dec 10).
  const createdAt = at(2026, 12, 10, 1, 30).getTime();
  const daily = { cadence: 'daily', createdAt, completions: {} };
  const dots = last7DaysStatus(daily, '2026-12-09');
  assert.equal(dots.at(-1)?.iso, '2026-12-09');
  assert.equal(dots.at(-1)?.state, 'today-open');

  // Monthly reminder due on Dec 12, checked off at 01:30 on Dec 10 (logical Dec 9) stays listed on Dec 9.
  const monthly = {
    cadence: 'monthly',
    monthDay: 12,
    remindDaysBefore: 5,
    createdAt: at(2026, 12, 1, 12, 0).getTime(),
    completions: { '2026-12-12': createdAt },
  };
  assert.equal(isRoutineDueOnDate(monthly, '2026-12-09', '2026-12-09'), true);
});
