import { BellRing } from 'lucide-react';
import { shortDate } from '../lib/dates';
import { isRoutineDoneForDate, routineReminder, type RoutineRec } from '../lib/routines';
import { useT } from '../store/uiStore';

/** "Due tomorrow" / "Due Dec 28 · in 3 days" while a monthly routine is in its reminder window and not yet checked off. */
export function RoutineReminderChip({ routine, iso }: { routine: RoutineRec; iso: string }) {
  const tr = useT();
  const reminder = routineReminder(routine, iso);
  if (!reminder || isRoutineDoneForDate(routine, reminder.date)) return null;
  return (
    <span className="chip routine-soon-chip">
      <BellRing size={12} aria-hidden="true" />
      {reminder.daysLeft === 1
        ? tr('Due tomorrow')
        : tr('Due {date} · in {count} days', { date: shortDate(reminder.date, tr), count: reminder.daysLeft })}
    </span>
  );
}
