import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  appType: 'custom',
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
after(() => vite.close());

const {
  effectiveMonthDay,
  formatRoutineCadence,
  isRoutineDoneForDate,
  isRoutineDueOnDate,
  isRoutineScheduledOnDate,
  last7DaysStatus,
  pickRoutineDay,
  routineDateFor,
  routineDays,
  routineLeadDays,
  routineReminder,
  routineStreak,
  toggleRoutineForDate,
  upcomingRoutineDate,
} = await vite.ssrLoadModule('/src/lib/routines.ts');
const { translators } = await vite.ssrLoadModule('/src/lib/i18n.ts');

const makeRoutine = (overrides = {}) => ({
  id: 'r1',
  title: 'Take medicine',
  cadence: 'daily',
  completions: {},
  order: 0,
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

test('daily and weekday cadences schedule and track completions per day', () => {
  let daily = makeRoutine({ cadence: 'daily' });
  assert.equal(isRoutineScheduledOnDate(daily, '2026-11-26'), true); // Thu
  assert.equal(isRoutineScheduledOnDate(daily, '2026-11-28'), true); // Sat
  assert.equal(isRoutineDoneForDate(daily, '2026-11-26'), false);

  daily = toggleRoutineForDate(daily, '2026-11-26', 100);
  assert.equal(isRoutineDoneForDate(daily, '2026-11-26'), true);
  assert.equal(isRoutineDoneForDate(daily, '2026-11-27'), false);

  const weekdays = makeRoutine({ cadence: 'weekdays' });
  assert.equal(isRoutineScheduledOnDate(weekdays, '2026-11-27'), true); // Fri
  assert.equal(isRoutineScheduledOnDate(weekdays, '2026-11-28'), false); // Sat
  assert.equal(isRoutineScheduledOnDate(weekdays, '2026-11-29'), false); // Sun
});

test('weekend cadence shares completion across Saturday and Sunday of the same weekend, resetting next week', () => {
  let wknd = makeRoutine({ title: 'Upload income & expense to AI', cadence: 'weekends' });
  // 2026-11-28 is Saturday, 2026-11-29 is Sunday, 2026-12-05 is next Saturday
  assert.equal(isRoutineScheduledOnDate(wknd, '2026-11-27'), false);
  assert.equal(isRoutineScheduledOnDate(wknd, '2026-11-28'), true);
  assert.equal(isRoutineScheduledOnDate(wknd, '2026-11-29'), true);

  wknd = toggleRoutineForDate(wknd, '2026-11-28', 100);
  assert.equal(isRoutineDoneForDate(wknd, '2026-11-28'), true);
  assert.equal(isRoutineDoneForDate(wknd, '2026-11-29'), true);
  assert.equal(isRoutineDoneForDate(wknd, '2026-12-05'), false);

  // Untoggling on Sunday clears the weekend completion
  wknd = toggleRoutineForDate(wknd, '2026-11-29', 200);
  assert.equal(isRoutineDoneForDate(wknd, '2026-11-28'), false);
  assert.equal(isRoutineDoneForDate(wknd, '2026-11-29'), false);
});

test('weekly custom days and monthly clamping + carry-over due behavior', () => {
  const customWeekly = makeRoutine({ cadence: 'weekly', weekdays: [1, 3, 5] }); // Mon, Wed, Fri
  assert.equal(isRoutineScheduledOnDate(customWeekly, '2026-11-25'), true); // Wed
  assert.equal(isRoutineScheduledOnDate(customWeekly, '2026-11-26'), false); // Thu
  assert.equal(formatRoutineCadence(customWeekly, translators['zh-Hant']), '每週一、三、五');

  assert.equal(effectiveMonthDay(2026, 1, 31), 28); // Feb 2026 -> 28
  assert.equal(effectiveMonthDay(2024, 1, 31), 29); // Feb 2024 leap year -> 29

  let monthly = makeRoutine({ cadence: 'monthly', monthDay: 15 });
  assert.equal(isRoutineDueOnDate(monthly, '2026-11-10', '2026-11-10'), false);
  assert.equal(isRoutineDueOnDate(monthly, '2026-11-15', '2026-11-15'), true);
  // Still due later in November until completed
  assert.equal(isRoutineDueOnDate(monthly, '2026-11-26', '2026-11-26'), true);

  monthly = toggleRoutineForDate(monthly, '2026-11-26', 300);
  assert.equal(isRoutineDoneForDate(monthly, '2026-11-26'), true);
  // Stays in "Completed today" on the day it was checked off, then clears the next day
  assert.equal(isRoutineDueOnDate(monthly, '2026-11-26', '2026-11-26'), true);
  assert.equal(isRoutineDueOnDate(monthly, '2026-11-27', '2026-11-27'), false);
  // On Dec 15 it becomes due again
  assert.equal(isRoutineDueOnDate(monthly, '2026-12-15', '2026-12-15'), true);

  // Monthly routine created AFTER this month's target day waits until next month
  const futureMonthly = makeRoutine({
    cadence: 'monthly',
    monthDay: 1,
    createdAt: new Date(2026, 10, 26, 12, 0, 0).getTime(),
  });
  assert.equal(isRoutineDueOnDate(futureMonthly, '2026-11-26', '2026-11-26'), false);
  assert.equal(isRoutineDueOnDate(futureMonthly, '2026-12-01', '2026-12-01'), true);
});

test('routineStreak and last7DaysStatus compute streaks accurately without breaking mid-day', () => {
  const r = makeRoutine({
    cadence: 'daily',
    completions: {
      '2026-11-23': 1,
      '2026-11-24': 1,
      '2026-11-25': 1,
    },
  });
  // Before checking off on 2026-11-26, streak from past 3 days is preserved at 3
  assert.equal(routineStreak(r, '2026-11-26'), 3);
  const doneToday = toggleRoutineForDate(r, '2026-11-26', 2);
  assert.equal(routineStreak(doneToday, '2026-11-26'), 4);

  const dots = last7DaysStatus(r, '2026-11-26');
  assert.equal(dots.length, 7);
  assert.deepEqual(
    dots.map((d) => d.state),
    ['missed', 'missed', 'missed', 'done', 'done', 'done', 'today-open'],
  );
});

test('the day picker turns taps into the matching cadence', () => {
  assert.deepEqual(routineDays('weekends'), [0, 6]);
  assert.deepEqual(routineDays('monthly', [3]), []);
  // Daily minus Sunday: Mon–Sat, per day.
  assert.deepEqual(pickRoutineDay('daily', undefined, 0), { cadence: 'weekly', weekdays: [1, 2, 3, 4, 5, 6] });
  // Adding Friday to Mon–Thu gives the weekday preset.
  assert.deepEqual(pickRoutineDay('weekly', [1, 2, 3, 4], 5), { cadence: 'weekdays', weekdays: [1, 2, 3, 4, 5] });
  // Adding Sunday to Mon–Sat gives every day.
  assert.deepEqual(pickRoutineDay('weekly', [1, 2, 3, 4, 5, 6], 0), { cadence: 'daily', weekdays: [0, 1, 2, 3, 4, 5, 6] });
  // "Once per weekend" becomes Saturday only, not a silent change of meaning.
  assert.deepEqual(pickRoutineDay('weekends', undefined, 0), { cadence: 'weekly', weekdays: [6] });
  // The last day can't be switched off.
  assert.deepEqual(pickRoutineDay('weekly', [3], 3), { cadence: 'weekly', weekdays: [3] });
  // From monthly, a tap starts a weekly routine on that day.
  assert.deepEqual(pickRoutineDay('monthly', undefined, 2), { cadence: 'weekly', weekdays: [2] });
});

test('days before a routine was created are not shown as missed', () => {
  const r = makeRoutine({ cadence: 'daily', createdAt: new Date(2026, 10, 25, 9).getTime(), completions: {} });
  const states = last7DaysStatus(r, '2026-11-26').map((d) => d.state);
  assert.deepEqual(states, ['off', 'off', 'off', 'off', 'off', 'missed', 'today-open']);
});

test('monthly reminders: due a few days early, and a check-off then counts for the coming day', () => {
  const at = (y, m, d) => new Date(y, m - 1, d, 12).getTime();
  // Statement on the 28th, reminder 3 days before.
  let card = makeRoutine({ cadence: 'monthly', monthDay: 28, remindDaysBefore: 3, createdAt: at(2026, 11, 1) });
  assert.equal(upcomingRoutineDate(card, '2026-12-24'), null);
  assert.equal(upcomingRoutineDate(card, '2026-12-25'), '2026-12-28');
  assert.equal(upcomingRoutineDate(card, '2026-12-27'), '2026-12-28');
  assert.equal(upcomingRoutineDate(card, '2026-12-28'), null);
  assert.deepEqual(routineReminder(card, '2026-12-25'), { date: '2026-12-28', daysLeft: 3 });
  assert.equal(isRoutineDueOnDate(card, '2026-12-24', '2026-12-24'), false);
  assert.equal(isRoutineDueOnDate(card, '2026-12-25', '2026-12-25'), true);

  // Checked off on the 25th: recorded for the 28th, still listed that day, gone after.
  card = toggleRoutineForDate(card, routineDateFor(card, '2026-12-25'), at(2026, 12, 25));
  assert.deepEqual(Object.keys(card.completions), ['2026-12-28']);
  assert.equal(isRoutineDoneForDate(card, routineDateFor(card, '2026-12-25')), true);
  assert.equal(isRoutineDueOnDate(card, '2026-12-25', '2026-12-25'), true);
  assert.equal(isRoutineDueOnDate(card, '2026-12-26', '2026-12-26'), false);
  assert.equal(isRoutineDoneForDate(card, '2026-12-28'), true);
  assert.equal(isRoutineDueOnDate(card, '2026-12-29', '2026-12-29'), false);
  // Unchecking during the window clears that month again.
  card = toggleRoutineForDate(card, routineDateFor(card, '2026-12-26'), at(2026, 12, 26));
  assert.deepEqual(card.completions, {});

  // The window can reach back into the previous month.
  let due = makeRoutine({ cadence: 'monthly', monthDay: 2, remindDaysBefore: 5, createdAt: at(2026, 10, 1), completions: { '2026-11-02': at(2026, 11, 2) } });
  assert.equal(upcomingRoutineDate(due, '2026-11-26'), null);
  assert.equal(upcomingRoutineDate(due, '2026-11-27'), '2026-12-02');
  due = toggleRoutineForDate(due, routineDateFor(due, '2026-11-28'), at(2026, 11, 28));
  assert.equal(isRoutineDoneForDate(due, '2026-12-02'), true);
  assert.equal(isRoutineDoneForDate(due, '2026-11-28'), true); // November was already done
  // A month whose day passed unchecked stays on that month first...
  const overdue = makeRoutine({ cadence: 'monthly', monthDay: 2, remindDaysBefore: 5, createdAt: at(2026, 10, 1) });
  assert.equal(upcomingRoutineDate(overdue, '2026-11-29'), null);
  assert.equal(routineDateFor(overdue, '2026-11-29'), '2026-11-29');
  assert.equal(isRoutineDueOnDate(overdue, '2026-11-29', '2026-11-29'), true);
  // ...unless the routine did not exist yet on that day.
  const fresh = { ...overdue, createdAt: at(2026, 11, 20) };
  assert.equal(upcomingRoutineDate(fresh, '2026-11-29'), '2026-12-02');

  // Day 31 in February falls on the 28th; lead times only apply to monthly routines and are capped.
  const endOfMonth = makeRoutine({ cadence: 'monthly', monthDay: 31, remindDaysBefore: 2, createdAt: at(2027, 1, 1) });
  assert.equal(upcomingRoutineDate(endOfMonth, '2027-02-26'), '2027-02-28');
  assert.equal(routineLeadDays({ cadence: 'weekly', remindDaysBefore: 3 }), 0);
  assert.equal(routineLeadDays({ cadence: 'monthly', remindDaysBefore: 40 }), 27);
  assert.equal(routineLeadDays({ cadence: 'monthly' }), 0);
});

test('heads-up routines: acknowledged on their day (or in the reminder window) and gone after it', () => {
  const at = (y, m, d) => new Date(y, m - 1, d, 12).getTime();
  const statement = makeRoutine({ cadence: 'monthly', monthDay: 5, remindDaysBefore: 1, notice: true, createdAt: at(2026, 11, 1) });
  assert.equal(isRoutineDueOnDate(statement, '2026-12-03', '2026-12-03'), false);
  assert.equal(isRoutineDueOnDate(statement, '2026-12-04', '2026-12-04'), true); // reminder window
  assert.equal(isRoutineDueOnDate(statement, '2026-12-05', '2026-12-05'), true); // its day
  // Never acknowledged: it does not linger for the rest of the month like a to-do would.
  assert.equal(isRoutineDueOnDate(statement, '2026-12-06', '2026-12-06'), false);
  assert.equal(isRoutineDueOnDate({ ...statement, notice: false }, '2026-12-06', '2026-12-06'), true);
  // An unacknowledged month is not "overdue", so next month's reminder still starts on time.
  assert.equal(upcomingRoutineDate({ ...statement, monthDay: 1 }, '2026-12-31'), '2027-01-01');
  assert.equal(upcomingRoutineDate({ ...statement, monthDay: 1, notice: false }, '2026-12-31'), null);
  // "Got it" uses the same record as a check-off.
  const seen = toggleRoutineForDate(statement, routineDateFor(statement, '2026-12-04'), at(2026, 12, 4));
  assert.equal(isRoutineDoneForDate(seen, '2026-12-05'), true);
  const weekly = makeRoutine({ cadence: 'weekly', weekdays: [1], notice: true });
  assert.equal(isRoutineDueOnDate(weekly, '2026-11-30', '2026-11-30'), true);
  assert.equal(isRoutineDueOnDate(weekly, '2026-12-01', '2026-12-01'), false);
});
