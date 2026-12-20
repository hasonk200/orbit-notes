import { useMemo, useState } from 'react';
import { agendaGroups } from '../lib/agenda';
import type { CalendarProjectScope } from '../lib/calendarBlock';
import type { TaskRec } from '../db/schema';
import { useT, useUI } from '../store/uiStore';
import { useData, useObjMap, useSpaceTasks } from '../store/dataStore';
import { AI_LOG_TYPE, spaceOf } from '../lib/spaces';
import { todayISO } from '../lib/dates';
import { useOpen } from '../store/pane';
import { useIsMobile } from '../mobile/useIsMobile';
import { MiniCalendar } from './MiniCalendar';
import { TaskRow } from './TaskRow';

/** The next week's open tasks and to-dos, as shown beside the diary and the task pages. */
export function UpcomingTasks({ scope = null }: { scope?: CalendarProjectScope } = {}) {
  const tr = useT();
  useUI((s) => s.dayStartHour);
  const tasks = useSpaceTasks();
  const objMap = useObjMap();
  const today = todayISO();
  const { next, overdue } = useMemo(() => agendaGroups(tasks, objMap, today, scope), [tasks, objMap, today, scope]);
  const [more, setMore] = useState(false);
  const [past, setPast] = useState(false);
  const row = (t: TaskRec) => <TaskRow key={t.id} task={t} showKindBadge showStatus={false} />;
  return (
    <div className="upcoming">
      <h4>{tr('Next 7 days')}</h4>
      {next.length === 0 && <p className="muted small">{tr('Nothing due in the next 7 days.')}</p>}
      {(more ? next : next.slice(0, 8)).map(row)}
      {next.length > 8 && <button type="button" className="btn-ghost small" aria-expanded={more} onClick={() => setMore(!more)}>
        {more ? tr('Show fewer') : tr('Show all {count} tasks', { count: next.length })}
      </button>}
      {overdue.length > 0 && <details className="agenda-overdue" open={past} onToggle={(e) => setPast(e.currentTarget.open)}>
        <summary>{tr('Overdue ({count})', { count: overdue.length })}</summary>
        {past && overdue.map(row)}
      </details>}
    </div>
  );
}

/** Dates that have a day note in the current space (daily notes, or AI logs in the AI workspace). */
export function useDayNoteDates() {
  const objects = useData((s) => s.objects);
  const space = useUI((s) => s.space);
  return useMemo(() => {
    const dayType = space === 'ai' ? AI_LOG_TYPE : 'daily';
    const out = new Set<string>();
    for (const o of objects) {
      if (!o.deletedAt && o.typeId === dayType && o.dailyDate && spaceOf(o) === space) out.add(o.dailyDate);
    }
    return out;
  }, [objects, space]);
}

/** The diary's right column (month + next 7 days), reused beside To-do, Routines and Tasks. Picking a day opens it in the diary. */
export function CalendarAside() {
  const open = useOpen();
  const marks = useDayNoteDates();
  return (
    <div className="side-cal-inner">
      <MiniCalendar selected={todayISO()} marks={marks} onSelect={(iso) => open(`/calendar?mode=day&date=${iso}`)} />
      <UpcomingTasks />
    </div>
  );
}

/** Puts the diary's month and upcoming list on the right of a desktop page; hidden on phones and narrow panes. */
export function WithCalendarAside({ children }: { children: React.ReactNode }) {
  if (useIsMobile()) return <>{children}</>;
  return (
    <div className="side-cal">
      <div className="side-cal-grid">
        <div className="side-cal-main">{children}</div>
        <aside className="side-cal-aside">
          <CalendarAside />
        </aside>
      </div>
    </div>
  );
}
