import { useT, useUI } from '../store/uiStore';
import { askConfirm } from '../components/ConfirmDialog';
import { useMemo, useState, type ReactNode } from 'react';
import { calendarContextMatches, calendarProjectOptions, calendarProjectScope, type CalendarProjectScope } from '../lib/calendarBlock';
import { MenuSelect } from '../components/MenuSelect';
import { BellRing, CalendarCheck, CalendarDays, CalendarRange, ChevronDown, ChevronLeft, ChevronRight, Check, Circle, CircleCheck, CirclePlus, Clock, Link2, Pin, PinOff, Plus, Trash } from 'lucide-react';
import { addDays, addMonths, endOfMonth, endOfWeek, getWeek, isSameMonth, isValid, startOfMonth, startOfWeek } from 'date-fns';
import type { Obj, ObjType, TaskRec } from '../db/schema';
import { getOrCreateDayNote, softDelete } from '../db/indexers';
import { displayTitle, togglePinned, useData, useObjMap, useSpaceObjects, useSpaceRoutines, useSpaceTasks, useTypeMap } from '../store/dataStore';
import { AI_LOG_TYPE, spaceOf } from '../lib/spaces';
import { exactObjectPath, objPath, useOpen, usePane } from '../store/pane';
import { dailyTitle, dateLabel, fromISODate, logicalDay, toISODate, todayISO } from '../lib/dates';
import { formatRoutineCadence, isRoutineDoneForDate, isRoutineDueOnDate, isRoutineScheduledOnDate, routineDateFor, toggleRoutine } from '../lib/routines';
import { RoutineReminderChip } from '../components/RoutineReminderChip';
import { propertyLabel } from '../lib/typeLabels';
import { Backlinks } from '../components/Backlinks';
import { AiNotesPanel } from '../components/AiNotesPanel';
import { ObjectEditor } from '../editor/Editor';
import { MiniCalendar } from '../components/MiniCalendar';
import { UpcomingTasks } from '../components/CalendarAside';
import { TaskRow } from '../components/TaskRow';
import { ObjectRow } from '../components/ObjectCard';
import { useIsMobile } from '../mobile/useIsMobile';
import { UndoRedoButtons } from '../components/UndoRedoButtons';
import { MobileHeader, MobileSegmented } from '../mobile/MobileHeader';
import { WeekStrip } from '../mobile/WeekStrip';
import type { MenuAction } from '../mobile/BottomSheet';
import { copyObjectLink } from '../mobile/copyLink';
import { isChinese } from '../lib/i18n';

export type CalMode = 'day' | 'three' | 'week' | 'month';
const MODES: [CalMode, string][] = [
  ['month', 'Month'],
  ['week', 'Week'],
  ['three', 'Three days'],
  ['day', 'Day'],
];

interface CalIndex {
  scope: CalendarProjectScope;
  daily: Map<string, Obj>;
  created: Map<string, Obj[]>;
  dated: Map<string, { obj: Obj; prop: string; fieldId: string }[]>;
  due: Map<string, TaskRec[]>;
}

function useCalIndex(scope: CalendarProjectScope): CalIndex {
  const tr = useT();
  const objects = useData((s) => s.objects);
  const tasks = useSpaceTasks();
  const space = useUI((s) => s.space);
  const dayStartHour = useUI((s) => s.dayStartHour);
  const typeMap = useTypeMap();
  const objMap = useObjMap();
  // Each space has its own day note: the daily note in my space, the AI log in the AI workspace.
  const dayType = space === 'ai' ? AI_LOG_TYPE : 'daily';
  return useMemo(() => {
    const daily = new Map<string, Obj>();
    const created = new Map<string, Obj[]>();
    const dated = new Map<string, { obj: Obj; prop: string; fieldId: string }[]>();
    const due = new Map<string, TaskRec[]>();
    const push = <T,>(m: Map<string, T[]>, k: string, v: T) => {
      const a = m.get(k);
      if (a) a.push(v);
      else m.set(k, [v]);
    };
    for (const o of objects) {
      if (o.deletedAt || spaceOf(o) !== space || (scope && !scope.noteIds.has(o.id))) continue;
      if (o.typeId === dayType && o.dailyDate) {
        daily.set(o.dailyDate, o);
        continue;
      }
      push(created, toISODate(logicalDay(new Date(o.createdAt))), o);
      const type = typeMap.get(o.typeId);
      for (const def of type?.properties ?? []) {
        if (def.kind === 'date' && o.props?.[def.key]) push(dated, o.props[def.key], { obj: o, prop: propertyLabel(type, def, tr), fieldId: def.key });
      }
    }
    for (const t of tasks) {
      if (!t.due || !calendarContextMatches(scope, t.contextId || t.objectId)) continue;
      const src = objMap.get(t.objectId);
      if (!src || src.deletedAt) continue;
      push(due, t.due, t);
    }
    return { daily, created, dated, due, scope };
  }, [objects, tasks, typeMap, objMap, tr, space, dayType, dayStartHour, scope]);
}

const weekdayColor = (d: Date) => `var(--wd-${d.getDay()})`;

function DayHeader({ iso, size = 'lg' }: { iso: string; size?: 'lg' | 'md' }) {
  const tr = useT();
  const d = fromISODate(iso);
  const isToday = iso === todayISO();
  return (
    <div className={`day-head day-head-${size}`}>
      <div className="day-weekday">
        <span style={{ color: weekdayColor(d) }}>{dateLabel(d, tr, 'EEEE')}</span>
        {isToday && <span className="today-badge">{tr('Today')}</span>}
      </div>
      <div className="day-date">
        <span>{dateLabel(d, tr, 'MMMM d, yyyy', 'yyyy年M月d日')}</span>
        <span className="day-week">{tr('Week {number}', { number: getWeek(d) })}</span>
      </div>
    </div>
  );
}

function AddDailyButton({ iso }: { iso: string }) {
  const tr = useT();
  const space = useUI((s) => s.space);
  return (
    <button type="button" className="btn add-daily" onClick={() => getOrCreateDayNote(iso, space)}>
      <Plus size={16} /> {tr(space === 'ai' ? 'AI log' : 'Daily Note')}
    </button>
  );
}

// In a project view, link to the exact diary instead of exposing an editable mixed-project page.
function ScopedDayNote({ note }: { note: Obj }) {
  const tr = useT(), open = useOpen();
  return <button className="chip" type="button" onClick={(e) => open(exactObjectPath(note.id), e)}>📅 {displayTitle(note, tr)}</button>;
}

function DayExtras({ iso, idx, typeMap }: { iso: string; idx: CalIndex; typeMap: Map<string, ObjType> }) {
  const tr = useT();
  const open = useOpen();
  const dated = idx.dated.get(iso) ?? [];
  const due = idx.due.get(iso) ?? [];
  const created = idx.created.get(iso) ?? [];
  if (!dated.length && !due.length && !created.length) return null;
  return (
    <div className="day-extras">
      {dated.map(({ obj, prop, fieldId }) => (
        <button key={obj.id + fieldId} type="button" className="chip" onClick={(e) => open(objPath(obj.id), e)} style={{ ['--type-color' as any]: typeMap.get(obj.typeId)?.color }}>
          {obj.icon || typeMap.get(obj.typeId)?.icon} {displayTitle(obj, tr)} <span className="muted">· {prop}</span>
        </button>
      ))}
      {idx.scope && due.map((task) => <button type="button" className="chip" key={task.id}
        onClick={(e) => open(exactObjectPath(task.objectId), e)}>{task.done ? '☑' : '☐'} {task.text}</button>)}
      {idx.scope && created.filter((o) => !dated.some(({ obj }) => obj.id === o.id)).map((o) =>
        <button type="button" className="chip" key={o.id} onClick={(e) => open(exactObjectPath(o.id), e)}>
          {o.icon || typeMap.get(o.typeId)?.icon} {displayTitle(o, tr)}
        </button>)}
      {!idx.scope && due.length > 0 && (
        <span className="chip plain">
          ✓ {tr('{done}/{total} due tasks completed', { done: due.filter((t) => t.done).length, total: due.length })}
        </span>
      )}
      {!idx.scope && created.length > 0 && <span className="chip plain">✦ {tr('{count} created', { count: created.length })}</span>}
    </div>
  );
}

type DayTab = 'all' | 'note' | 'created' | 'tasks';

function DayDetail({ iso, idx, tab: shownTab, onTab, hideTabs }: { iso: string; idx: CalIndex; tab?: DayTab; onTab?: (t: DayTab) => void; hideTabs?: boolean }) {
  const tr = useT();
  const open = useOpen();
  const typeMap = useTypeMap();
  const routines = useSpaceRoutines();
  const isAi = useUI((s) => s.space) === 'ai';
  const [ownTab, setOwnTab] = useState<DayTab>('all');
  // The phone layout drives the tab from its top bar; the desktop keeps its own.
  const tab = shownTab ?? ownTab;
  const setTab = onTab ?? setOwnTab;
  const note = idx.daily.get(iso);
  const created = idx.created.get(iso) ?? [];
  const dated = idx.dated.get(iso) ?? [];
  const due = [...(idx.due.get(iso) ?? [])].sort((a, b) => Number(a.done) - Number(b.done));
  const today = todayISO();
  const dayRoutines = useMemo(() => {
    const list =
      iso === today
        ? routines.filter((r) => isRoutineDueOnDate(r, iso, today))
        : routines.filter((r) => isRoutineScheduledOnDate(r, iso) || Boolean(r.completions?.[iso]));
    return list.filter((r) => calendarContextMatches(idx.scope, r.contextId)).sort((a, b) => Number(isRoutineDoneForDate(a, routineDateFor(a, iso))) - Number(isRoutineDoneForDate(b, routineDateFor(b, iso))));
  }, [routines, iso, today, idx.scope]);
  const tabs: [DayTab, string, number | null][] = [
    ['all', tr('All'), null],
    ['note', tr(isAi ? 'AI log' : 'Daily note'), null],
    ['created', tr('Created'), created.length],
    ['tasks', tr('Due'), due.length],
  ];
  const showNote = tab === 'all' || tab === 'note';
  return (
    <div className="day-detail">
      <DayHeader iso={iso} />
      {!hideTabs && (
      <div className="day-tabs">
        {tabs.map(([k, label, n]) => (
          <button key={k} type="button" className={`tab${tab === k ? ' active' : ''}`} onClick={() => setTab(k)}>
            {label}
            {n ? <span className="tab-count">{n}</span> : null}
          </button>
        ))}
        {note && showNote && !idx.scope && (
          <>
            <div className="spacer" />
            <UndoRedoButtons objectId={note.id} />
          </>
        )}
      </div>
      )}
      {idx.scope && !note && !created.length && !dated.length && !due.length && !dayRoutines.length &&
        <p className="muted small">{tr('No items for this project on this day.')}</p>}
      {showNote && (idx.scope ? (note ? <ScopedDayNote note={note} /> : null) : note ? (
        <div className="day-note">
          <ObjectEditor key={note.id} obj={note} placeholder={tr(isAi ? 'AI apps record each piece of work here. You can write here too.' : 'What’s on your mind today? Type / for commands, [[ to link, @ for dates')} />
          <AiNotesPanel obj={note} />
          <Backlinks objectId={note.id} />
        </div>
      ) : <AddDailyButton iso={iso} />)}
      {tab === 'all' && dated.length > 0 && (
        <section className="day-section">
          <h4>{tr('Scheduled')}</h4>
          {dated.map(({ obj, prop, fieldId }) => (
            <ObjectRow key={obj.id + fieldId} obj={obj} type={typeMap.get(obj.typeId)} right={<span className="muted small">{prop}</span>} />
          ))}
        </section>
      )}
      {(tab === 'all' || tab === 'tasks') && dayRoutines.length > 0 && (
        <section className="day-section">
          <div className="day-section-head">
            <h4>{tr('Routines')}</h4>
            <button type="button" className="btn-ghost small" onClick={(e) => open('/routines', e)}>
              {tr('Manage')}
            </button>
          </div>
          {dayRoutines.map((r) => {
            const countsFor = routineDateFor(r, iso);
            const done = isRoutineDoneForDate(r, countsFor);
            return (
              <div key={r.id} className={`task-row routine-day-row${r.notice ? ` is-notice${done ? ' seen' : ''}` : done ? ' done' : ''}`}>
                {r.notice ? (
                  <span className="routine-notice-icon" aria-hidden="true"><BellRing size={16} /></span>
                ) : (
                  <label className="task-check">
                    <input type="checkbox" checked={done} onChange={() => void toggleRoutine(r.id, countsFor)} />
                    <span className="task-box round" />
                  </label>
                )}
                <div className="task-row-main">
                  <div className="task-row-text">
                    {r.icon && <span className="routine-emoji">{r.icon}</span>}
                    <span>{r.title}</span>
                  </div>
                </div>
                <RoutineReminderChip routine={r} iso={iso} />
                {r.notice && (
                  <button type="button" className={done ? 'btn-ghost small routine-seen-btn' : 'btn small routine-seen-btn'} onClick={() => void toggleRoutine(r.id, countsFor)}>
                    {done ? tr('Mark as not seen') : <><Check size={14} /> {tr('Got it')}</>}
                  </button>
                )}
                <span className="chip plain routine-cadence-chip">{formatRoutineCadence(r, tr)}</span>
              </div>
            );
          })}
        </section>
      )}
      {(tab === 'all' || tab === 'tasks') && (due.length > 0 || tab === 'tasks') && (
        <section className="day-section">
          <h4>{tr('Due this day')}</h4>
          {due.length === 0 && <p className="muted small">{tr('No tasks due. Add “@” inside a task to set a date.')}</p>}
          {due.map((t) => (
            <TaskRow key={t.id} task={t} showKindBadge />
          ))}
        </section>
      )}
      {(tab === 'all' || tab === 'created') && (created.length > 0 || tab === 'created') && (
        <section className="day-section">
          <h4>{tr('Created this day')}</h4>
          {created.length === 0 && (
            <div className="empty-inline">
              <strong>{tr('There’s nothing here (yet).')}</strong>
              <span>{tr('Objects you create on this day show up here.')}</span>
            </div>
          )}
          {created.map((o) => (
            <ObjectRow key={o.id} obj={o} type={typeMap.get(o.typeId)} />
          ))}
        </section>
      )}
    </div>
  );
}

function MonthView({ month, idx, onPickDay, onPickMonth }: { month: Date; idx: CalIndex; onPickDay: (iso: string) => void; onPickMonth: (m: Date) => void }) {
  const tr = useT();
  const open = useOpen();
  const typeMap = useTypeMap();
  const objMap = useObjMap();
  const days = useMemo(() => {
    const out: Date[] = [];
    for (let d = startOfWeek(startOfMonth(month)); d <= endOfWeek(endOfMonth(month)); d = addDays(d, 1)) out.push(d);
    return out;
  }, [month]);
  const today = todayISO();
  const isAi = useUI((s) => s.space) === 'ai';
  const monthHasItems = days.some((d) => {
    const iso = toISODate(d);
    return isSameMonth(d, month) && (idx.daily.has(iso) || (idx.scope && (idx.created.has(iso) || idx.dated.has(iso) || idx.due.has(iso))));
  });
  return (
    <div className="month-view">
      <div className="month-strip">
        {Array.from({ length: 12 }, (_, i) => (
          <button key={i} type="button" className={`month-chip${i === month.getMonth() ? ' active' : ''}`} onClick={() => onPickMonth(new Date(month.getFullYear(), i, 1))}>
            {dateLabel(new Date(2000, i, 1), tr, 'MMM', 'M月')}
          </button>
        ))}
      </div>
      <div className="month-grid">
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => (
          <div key={d} className="month-dow" style={{ color: `var(--wd-${i})` }}>
            {isChinese(tr.language) ? dateLabel(new Date(2024, 0, 7 + i), tr, 'EEEEEE') : d}
          </div>
        ))}
        {days.map((d) => {
          const iso = toISODate(d);
          const note = idx.daily.get(iso);
          const dated = idx.dated.get(iso) ?? [];
          const due = idx.due.get(iso) ?? [];
          const created = idx.scope ? (idx.created.get(iso) ?? []).filter((o) => !dated.some(({ obj }) => obj.id === o.id)) : [];
          const items = [
            ...dated.map(({ obj, fieldId }) => ({ key: 'o' + obj.id + fieldId, label: displayTitle(obj, tr), icon: obj.icon || typeMap.get(obj.typeId)?.icon, color: typeMap.get(obj.typeId)?.color, id: obj.id, done: false })),
            ...created.map((obj) => ({ key: 'c' + obj.id, label: displayTitle(obj, tr), icon: obj.icon || typeMap.get(obj.typeId)?.icon, color: typeMap.get(obj.typeId)?.color, id: obj.id, done: false })),
            ...due.map((t) => ({ key: 't' + t.id, label: t.text || tr('Task'), icon: t.done ? <CircleCheck size={14} /> : <Circle size={14} />, color: undefined, id: objMap.get(t.objectId)?.id ?? '', done: t.done })),
          ];
          return (
            <div key={iso} className={`month-cell${isSameMonth(d, month) ? '' : ' other'}${iso === today ? ' today' : ''}`} onClick={() => onPickDay(iso)}>
              <button type="button" className="month-cell-head" aria-label={dailyTitle(iso, tr)}>
                <span className="month-num">{d.getDate()}</span>
                {note && <span className="month-note" title={tr(isAi ? 'AI log' : 'Daily note')} />}
              </button>
              {items.slice(0, 3).map((it) => (
                <button
                  key={it.key}
                  type="button"
                  className={`month-item${it.done ? ' done' : ''}`}
                  style={{ ['--type-color' as any]: it.color }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (it.id) open(idx.scope ? exactObjectPath(it.id) : objPath(it.id), e);
                  }}
                >
                  {typeof it.icon === 'object' ? it.icon : <span>{it.icon}</span>}
                  <span className="month-item-label">{it.label}</span>
                </button>
              ))}
              {items.length > 3 && <div className="month-more">{tr('+{count} more', { count: items.length - 3 })}</div>}
            </div>
          );
        })}
      </div>
      {!monthHasItems && (
        <div className="empty-inline center">
          <strong>{tr(idx.scope ? 'No items for this project this month.' : isAi ? 'No AI logs for this month yet.' : 'No daily notes for this month yet.')}</strong>
          {!idx.scope && <span>{tr(isAi ? 'AI apps start the day’s log when they record their work.' : 'Click any day to open it and add a daily note.')}</span>}
        </div>
      )}
    </div>
  );
}

/** The phone calendar: a week strip, then the chosen day; the switch and "⋯" live in the floating bar. */
function MobileDay({ date, idx, set, picker }: { date: string; idx: CalIndex; picker: ReactNode; set: (m: CalMode, iso: string) => void }) {
  const tr = useT();
  const pinned = useData((s) => s.pinned);
  const [tab, setTab] = useState<DayTab>('all');
  const [monthOpen, setMonthOpen] = useState(false);
  const isAi = useUI((s) => s.space) === 'ai';
  const marks = useMemo(() => new Set(idx.daily.keys()), [idx]);
  const note = idx.daily.get(date);
  const created = idx.created.get(date) ?? [];
  const due = (idx.due.get(date) ?? []).filter((t) => !t.done);
  const today = todayISO();
  const isPinned = !!note && pinned.includes(note.id);

  const actions: MenuAction[] = [
    ...(date !== today ? [{ key: 'today', icon: <CalendarDays size={20} />, label: tr('Go to today'), onClick: () => set('day', today) }] : []),
    { key: 'month', icon: <CalendarRange size={20} />, label: tr('Month view'), onClick: () => set('month', date) },
    ...(note
      ? [
          { key: 'pin', group: 1, icon: isPinned ? <PinOff size={20} /> : <Pin size={20} />, label: tr(isPinned ? 'Unpin from Home' : 'Pin to Home'), onClick: () => void togglePinned(note.id) },
          { key: 'link', group: 1, icon: <Link2 size={20} />, label: tr('Copy link'), onClick: () => void copyObjectLink(note.id) },
          {
            key: 'trash',
            group: 2,
            danger: true,
            icon: <Trash size={20} />,
            label: tr('Move to Trash'),
            onClick: async () => {
              if (await askConfirm({ title: tr(isAi ? 'Move this AI log to Trash? You can restore it from Trash.' : 'Move this daily note to Trash? You can restore it from Trash.'), confirmLabel: tr('Move to Trash'), danger: true })) void softDelete(note.id);
            },
          },
        ]
      : []),
  ];

  return (
    <div className="m-day">
      <MobileHeader
        center={
          <MobileSegmented<DayTab>
            label={tr('Show')}
            value={tab === 'note' ? 'all' : tab}
            onChange={setTab}
            options={[
              { value: 'all', icon: <CalendarCheck size={16} />, label: tr(isAi ? 'AI log' : 'Daily note') },
              { value: 'created', icon: <CirclePlus size={16} />, label: tr('Created'), count: created.length },
              { value: 'tasks', icon: <Clock size={16} />, label: tr('Due'), count: due.length },
            ]}
          />
        }
        actions={actions}
        menuLabel={tr('Day actions')}
      />
      <WeekStrip selected={date} onSelect={(iso) => set('day', iso)} marks={marks} />
      <button type="button" className={`m-week-expand${monthOpen ? ' is-open' : ''}`} aria-expanded={monthOpen} aria-label={tr(monthOpen ? 'Hide month' : 'Show month')} onClick={() => setMonthOpen((v) => !v)}>
        <ChevronDown size={20} />
      </button>
      {monthOpen && (
        <div className="m-month">
          <MiniCalendar
            selected={date}
            marks={marks}
            onSelect={(iso) => {
              set('day', iso);
              setMonthOpen(false);
            }}
          />
        </div>
      )}
      <div className="m-day-body">
        {picker}
        <DayDetail key={date} iso={date} idx={idx} tab={tab} onTab={setTab} hideTabs />
        {tab === 'all' && <UpcomingTasks scope={idx.scope} />}
      </div>
    </div>
  );
}

export function CalendarView({ mode, date: requestedDate }: { mode: CalMode; date: string }) {
  const tr = useT();
  useUI((s) => s.dayStartHour);
  const { replace } = usePane();
  const space = useUI((s) => s.space);
  const projectId = useUI((s) => s.calendarProjects[space]);
  const setProject = useUI((s) => s.setCalendarProject);
  const objects = useSpaceObjects(), links = useData((s) => s.links);
  const scope = useMemo(() => calendarProjectScope(projectId, objects, links), [projectId, objects, links]);
  const options = useMemo(() => calendarProjectOptions(objects, projectId, (o) => displayTitle(o, tr),
    tr('All projects'), tr('Unavailable project')), [projectId, objects, tr]);
  const picker = <MenuSelect className="diary-project" label={tr('Project')} value={projectId}
    options={options} onChange={(id) => setProject(space, id)} />;
  const idx = useCalIndex(scope);
  const typeMap = useTypeMap();
  const safeMode: CalMode = MODES.some(([m]) => m === mode) ? mode : 'day';
  const parsedDate = fromISODate(requestedDate);
  const d = isValid(parsedDate) ? parsedDate : fromISODate(todayISO());
  const date = toISODate(d);
  const set = (m: CalMode, iso: string) => replace(`/calendar?mode=${m}&date=${iso}`);
  const step = (dir: number) => {
    const next =
      safeMode === 'month' ? addMonths(d, dir) : safeMode === 'week' ? addDays(d, 7 * dir) : safeMode === 'three' ? addDays(d, 3 * dir) : addDays(d, dir);
    set(safeMode, toISODate(next));
  };
  const marks = useMemo(() => new Set(idx.daily.keys()), [idx]);
  const mobile = useIsMobile();

  // Phones show one day at a time (with a week strip); the month grid stays available from the ⋯ menu.
  if (mobile && safeMode !== 'month') return <MobileDay date={date} idx={idx} set={set} picker={picker} />;

  let range: string[] = [];
  if (safeMode === 'three') range = [-1, 0, 1].map((i) => toISODate(addDays(d, i)));
  if (safeMode === 'week') {
    const s = startOfWeek(d);
    range = Array.from({ length: 7 }, (_, i) => toISODate(addDays(s, i)));
  }

  return (
    <div className="cal">
      <div className="cal-bar">
        <div className="cal-heading"><div className="cal-label">{dateLabel(d, tr, 'MMM yyyy', 'yyyy年M月')}</div>{picker}</div>
        <div className="segmented">
          {MODES.map(([m, label]) => (
            <button key={m} type="button" className={m === safeMode ? 'active' : ''} onClick={() => set(m, date)}>
              {tr(label)}
            </button>
          ))}
        </div>
        <div className="cal-nav">
          <button type="button" className="icon-btn" onClick={() => step(-1)} title={tr('Previous')} aria-label={tr('Previous')}>
            <ChevronLeft size={16} />
          </button>
          <button type="button" className="cal-today" onClick={() => set(safeMode, todayISO())}>
            {tr('Today')}
          </button>
          <button type="button" className="icon-btn" onClick={() => step(1)} title={tr('Next')} aria-label={tr('Next')}>
            <ChevronRight size={16} />
          </button>
        </div>
      </div>

      {safeMode === 'day' && (
        <div className="cal-day-layout">
          <div className="cal-day-main">
            <DayDetail key={date} iso={date} idx={idx} />
          </div>
          <aside className="cal-day-aside">
            <MiniCalendar selected={date} onSelect={(iso) => set('day', iso)} marks={marks} />
            <UpcomingTasks scope={idx.scope} />
          </aside>
        </div>
      )}

      {(safeMode === 'three' || safeMode === 'week') && (
        <div className="cal-days">
          {range.map((iso) => {
            const note = idx.daily.get(iso);
            return (
              <div key={iso} className="cal-day-block">
                <button type="button" className="day-head-btn" onClick={() => set('day', iso)}>
                  <DayHeader iso={iso} size="md" />
                </button>
                {idx.scope ? (
                  note ? <ScopedDayNote note={note} /> : !idx.created.has(iso) && !idx.dated.has(iso) && !idx.due.has(iso)
                    ? <p className="muted small">{tr('No items for this project on this day.')}</p> : null
                ) : note ? (
                  <div className="day-note compact">
                    <ObjectEditor key={note.id} obj={note} placeholder={tr('Write…')} />
                  </div>
                ) : (
                  <AddDailyButton iso={iso} />
                )}
                <DayExtras iso={iso} idx={idx} typeMap={typeMap} />
              </div>
            );
          })}
        </div>
      )}

      {safeMode === 'month' && (
        <MonthView month={startOfMonth(d)} idx={idx} onPickDay={(iso) => set('day', iso)} onPickMonth={(m) => set('month', toISODate(m))} />
      )}
    </div>
  );
}
