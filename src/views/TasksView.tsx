import { addDays } from 'date-fns';
import {
  CalendarCheck,
  CalendarClock,
  CheckCircle2,
  Circle,
  Columns3,
  Compass,
  Filter,
  Inbox,
  LayoutGrid,
  List,
  Plus,
  Search,
  Table,
  X,
} from 'lucide-react';
import { useMemo, useState, useEffect, useRef } from 'react';
import type { TaskPriority, TaskRec, TaskStatus } from '../db/schema';
import { createTask, rescheduleTasks, updateTask, updateTasksStatus } from '../db/indexers';
import { displayTitle, useData, useObjMap, useSpaceObjects, useSpaceTasks, useTypeMap } from '../store/dataStore';
import { objPath, useOpen } from '../store/pane';
import { useT, useUI } from '../store/uiStore';
import { dayBucket, relativeTime, shortDate, todayDate, todayISO, toISODate } from '../lib/dates';
import { includesText } from '../lib/search';
import { typeLabel } from '../lib/typeLabels';
import { classifyTaskKind, parseQuickTaskInput, PRIO_MAP, PRIO_RANK, priorityChoices, resolveTaskStatus, STATUS_MAP, STATUS_RANK, statusChoices, TASK_STATUSES } from '../lib/tasks';
import { collapseTaskGroups, countCollapsedEntries, type TaskListEntry } from '../lib/taskGroups';
import { TaskBundleCard } from '../components/TaskBundleCard';
import { TaskRow } from '../components/TaskRow';
import { TaskCard } from '../components/TaskCard';
import { Modal } from '../components/Popover';
import { MenuSelect } from '../components/MenuSelect';
import { TaskTabs } from '../mobile/TaskTabs';

type DashTab = 'inbox' | 'today' | 'scheduled' | 'status' | 'context' | 'open' | 'completed' | 'all';
type LayoutMode = 'board' | 'list' | 'table';

function readTab(): DashTab {
  try {
    const v = localStorage.getItem('orbit-tasks-tab') as DashTab | null;
    if (v && ['inbox', 'today', 'scheduled', 'status', 'context', 'open', 'completed', 'all'].includes(v)) return v;
  } catch {
    /* ignore */
  }
  return 'status';
}


export function TasksView() {
  const tr = useT();
  useUI((s) => s.dayStartHour);
  const tasks = useSpaceTasks();
  const types = useData((s) => s.types);
  const activeObjects = useSpaceObjects();
  const objMap = useObjMap();
  const typeMap = useTypeMap();
  const open = useOpen();

  const [tab, setTabState] = useState<DashTab>(readTab);
  // On a phone the eight tabs scroll sideways: keep the chosen one in view.
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = tabsRef.current;
    const active = row?.querySelector<HTMLElement>('.active');
    if (row && active && row.scrollWidth > row.clientWidth) row.scrollTo({ left: active.offsetLeft - (row.clientWidth - active.offsetWidth) / 2, behavior: 'smooth' });
  }, [tab]);
  const [allLayout, setAllLayout] = useState<LayoutMode>('list');
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filterPrio, setFilterPrio] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterType, setFilterType] = useState('');

  // Kanban drag-and-drop
  const [dragTaskId, setDragTaskId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<TaskStatus | null>(null);

  // Inline column quick-add (Status Kanban)
  const [addingInCol, setAddingInCol] = useState<TaskStatus | null>(null);
  const [colDraft, setColDraft] = useState('');
  const [colContext, setColContext] = useState('__today');

  // Inline context quick-add (Context tab)
  const [addingInCtx, setAddingInCtx] = useState<string | null>(null);
  const [ctxDraft, setCtxDraft] = useState('');

  // Full New Task Modal
  const [newModalOpen, setNewModalOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newStatus, setNewStatus] = useState<TaskStatus>('open');
  const [newDue, setNewDue] = useState('');
  const [newPrio, setNewPrio] = useState<TaskPriority | ''>('');
  const [newTarget, setNewTarget] = useState('__today');

  const setTab = (next: DashTab) => {
    setTabState(next);
    try {
      localStorage.setItem('orbit-tasks-tab', next);
    } catch {
      /* ignore */
    }
  };

  const targetChoices = useMemo(
    () =>
      activeObjects
        .filter((o) => o.typeId !== 'daily')
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 50),
    [activeObjects],
  );
  // Where a new task goes: today's daily note or one of the recently edited objects.
  const contextOptions = useMemo(
    () => [
      { value: '__today', label: `📅 ${tr('Today’s Daily Note')}` },
      ...targetChoices.map((o) => ({ value: o.id, label: `${o.icon || typeMap.get(o.typeId)?.icon || '📄'} ${displayTitle(o, tr)}` })),
    ],
    [targetChoices, typeMap, tr],
  );

  // All valid, non-empty, non-trashed project tasks (kind === 'task')
  const allTasks = useMemo(() => {
    return tasks
      .filter((t) => {
        const o = objMap.get(t.objectId);
        if (!o || o.deletedAt || t.text.trim() === '') return false;
        const effectiveKind =
          t.kind ??
          classifyTaskKind({
            explicitKind: t.explicitKind,
            status: t.status,
            contextId: t.contextId,
            sourceTypeId: o.typeId,
          });
        return effectiveKind === 'task';
      })
      .map((t) => ({
        ...t,
        kind: 'task' as const,
        status: resolveTaskStatus(t.done, t.status),
      }));
  }, [tasks, objMap]);

  // Apply search & filter bar (supports CJK + Latin via includesText)
  const filtered = useMemo(() => {
    const q = search.trim();
    return allTasks.filter((t) => {
      const ctxObj = objMap.get(t.contextId || t.objectId) ?? objMap.get(t.objectId);
      if (filterPrio && (t.priority ?? 'none') !== filterPrio) return false;
      if (filterStatus && t.status !== filterStatus) return false;
      if (filterType && ctxObj?.typeId !== filterType) return false;
      if (q && !includesText(t.text, q) && !(ctxObj && includesText(displayTitle(ctxObj, tr), q))) return false;
      return true;
    });
  }, [allTasks, objMap, search, filterPrio, filterStatus, filterType, tr]);

  const today = todayISO();
  const tomorrow = toISODate(addDays(todayDate(), 1));
  const nextWeekEnd = toISODate(addDays(todayDate(), 7));

  const byPrioThenDue = (a: TaskRec, b: TaskRec) =>
    (PRIO_RANK[a.priority ?? ''] ?? 3) - (PRIO_RANK[b.priority ?? ''] ?? 3) ||
    (STATUS_RANK[resolveTaskStatus(a.done, a.status)] ?? 3) - (STATUS_RANK[resolveTaskStatus(b.done, b.status)] ?? 3) ||
    (a.due ?? '9999').localeCompare(b.due ?? '9999') ||
    b.updatedAt - a.updatedAt;

  // Per-tab computed counts (grouped blocks count as 1 card)
  const counts = useMemo(() => {
    const inboxRaw: TaskRec[] = [];
    const todayRaw: TaskRec[] = [];
    const scheduledRaw: TaskRec[] = [];
    const openRaw: TaskRec[] = [];
    const completedRaw: TaskRec[] = [];
    for (const t of allTasks) {
      if (t.done) {
        completedRaw.push(t);
        continue;
      }
      openRaw.push(t);
      if (!t.due && t.status === 'open') inboxRaw.push(t);
      if (t.due) scheduledRaw.push(t);
      if ((t.due && t.due <= today) || t.status === 'in_progress') todayRaw.push(t);
    }
    return {
      inbox: countCollapsedEntries(inboxRaw),
      today: countCollapsedEntries(todayRaw),
      scheduled: countCollapsedEntries(scheduledRaw),
      open: countCollapsedEntries(openRaw),
      completed: countCollapsedEntries(completedRaw),
      all: countCollapsedEntries(allTasks),
    };
  }, [allTasks, today]);

  // Tab datasets
  const inboxGroups = useMemo(() => {
    const list = filtered.filter((t) => !t.done && !t.due && t.status === 'open').sort((a, b) => b.createdAt - a.createdAt);
    const map = new Map<string, TaskRec[]>();
    for (const t of list) {
      const k = dayBucket(t.createdAt);
      map.set(k, [...(map.get(k) ?? []), t]);
    }
    return (['Today', 'Yesterday', 'Earlier'] as const)
      .map((label) => ({ key: label, label: tr(label), items: collapseTaskGroups(map.get(label) ?? [], allTasks) }))
      .filter((g) => g.items.length > 0);
  }, [filtered, tr, allTasks]);

  const todayGroups = useMemo(() => {
    const list = filtered.filter((t) => !t.done && ((t.due && t.due <= today) || t.status === 'in_progress'));
    const overdue = list.filter((t) => t.due && t.due < today).sort(byPrioThenDue);
    const rest = list.filter((t) => !(t.due && t.due < today));
    const statusOrder: TaskStatus[] = ['in_progress', 'next_up', 'not_started', 'open'];
    const out: { key: string; label: string; tone?: string; items: TaskListEntry[] }[] = [];
    if (overdue.length) out.push({ key: 'overdue', label: tr('Overdue'), tone: 'rose', items: collapseTaskGroups(overdue, allTasks) });
    for (const st of statusOrder) {
      const items = rest.filter((t) => t.status === st).sort(byPrioThenDue);
      if (items.length) {
        const def = STATUS_MAP.get(st)!;
        out.push({ key: st, label: tr(def.label), tone: def.tone, items: collapseTaskGroups(items, allTasks) });
      }
    }
    return out;
  }, [filtered, today, tr, allTasks]);

  const scheduledRaw = useMemo(() => filtered.filter((t) => !t.done && !!t.due), [filtered]);
  const scheduledGroups = useMemo(() => {
    const byDue = (a: TaskRec, b: TaskRec) => (a.due ?? '').localeCompare(b.due ?? '') || byPrioThenDue(a, b);
    return [
      { key: 'overdue', label: tr('Overdue'), tone: 'rose', items: collapseTaskGroups(scheduledRaw.filter((t) => t.due! < today).sort(byDue), allTasks) },
      { key: 'today', label: tr('Today'), tone: 'amber', items: collapseTaskGroups(scheduledRaw.filter((t) => t.due === today).sort(byDue), allTasks) },
      { key: 'tomorrow', label: tr('Tomorrow'), tone: 'blue', items: collapseTaskGroups(scheduledRaw.filter((t) => t.due === tomorrow).sort(byDue), allTasks) },
      { key: 'week', label: tr('Next 7 days'), tone: 'neutral', items: collapseTaskGroups(scheduledRaw.filter((t) => t.due! > tomorrow && t.due! <= nextWeekEnd).sort(byDue), allTasks) },
      { key: 'later', label: tr('Later'), tone: 'neutral', items: collapseTaskGroups(scheduledRaw.filter((t) => t.due! > nextWeekEnd).sort(byDue), allTasks) },
    ].filter((g) => g.items.length > 0);
  }, [scheduledRaw, today, tomorrow, nextWeekEnd, tr, allTasks]);

  const statusColumns = useMemo(() => {
    return TASK_STATUSES.map((s) => ({
      ...s,
      items: collapseTaskGroups(
        filtered
          .filter((t) => t.status === s.id)
          .sort((a, b) =>
            s.id === 'done'
              ? (b.completedAt ?? b.updatedAt) - (a.completedAt ?? a.updatedAt)
              : byPrioThenDue(a, b),
          ),
        allTasks,
      ),
    }));
  }, [filtered, allTasks]);

  const contextGroups = useMemo(() => {
    const map = new Map<string, { open: TaskRec[]; doneCount: number; totalCount: number }>();
    for (const t of filtered) {
      const cid = t.contextId || t.objectId;
      const entry = map.get(cid) ?? { open: [], doneCount: 0, totalCount: 0 };
      entry.totalCount++;
      if (t.done) entry.doneCount++;
      else entry.open.push(t);
      map.set(cid, entry);
    }
    return [...map.entries()]
      .filter(([, entry]) => entry.open.length > 0 || entry.doneCount > 0)
      .map(([cid, entry]) => {
        const obj = objMap.get(cid);
        const tp = obj ? typeMap.get(obj.typeId) : undefined;
        const pct = entry.totalCount > 0 ? Math.round((entry.doneCount / entry.totalCount) * 100) : 0;
        return {
          id: cid,
          obj,
          type: tp,
          title: obj ? displayTitle(obj, tr) : tr('Unknown'),
          icon: obj?.icon || tp?.icon || '📄',
          color: tp?.color ?? '#8b8a86',
          items: collapseTaskGroups(entry.open.sort(byPrioThenDue), allTasks),
          doneCount: entry.doneCount,
          totalCount: entry.totalCount,
          pct,
        };
      })
      .sort((a, b) => b.items.length - a.items.length || b.totalCount - a.totalCount || a.title.localeCompare(b.title));
  }, [filtered, objMap, typeMap, tr, allTasks]);

  const openList = useMemo(() => collapseTaskGroups(filtered.filter((t) => !t.done).sort(byPrioThenDue), allTasks), [filtered, allTasks]);
  const allEntries = useMemo(() => collapseTaskGroups([...filtered].sort(byPrioThenDue), allTasks), [filtered, allTasks]);

  const completedGroups = useMemo(() => {
    const list = filtered
      .filter((t) => t.done)
      .sort((a, b) => (b.completedAt ?? b.updatedAt) - (a.completedAt ?? a.updatedAt));
    const map = new Map<string, TaskRec[]>();
    for (const t of list) {
      const k = dayBucket(t.completedAt ?? t.updatedAt);
      map.set(k, [...(map.get(k) ?? []), t]);
    }
    return (['Today', 'Yesterday', 'Earlier'] as const)
      .map((label) => ({ key: label, label: tr(label), items: collapseTaskGroups(map.get(label) ?? [], allTasks) }))
      .filter((g) => g.items.length > 0);
  }, [filtered, tr, allTasks]);

  const visibleCount = useMemo(() => {
    switch (tab) {
      case 'inbox':
        return inboxGroups.reduce((n, g) => n + g.items.length, 0);
      case 'today':
        return todayGroups.reduce((n, g) => n + g.items.length, 0);
      case 'scheduled':
        return scheduledGroups.reduce((n, g) => n + g.items.length, 0);
      case 'status':
        return statusColumns.reduce((n, c) => n + c.items.length, 0);
      case 'context':
        return contextGroups.reduce((n, g) => n + g.items.length, 0);
      case 'open':
        return openList.length;
      case 'completed':
        return completedGroups.reduce((n, g) => n + g.items.length, 0);
      case 'all':
        return allEntries.length;
    }
  }, [tab, inboxGroups, todayGroups, scheduledGroups, statusColumns, contextGroups, openList, completedGroups, allEntries]);

  const handleDropOnColumn = async (targetStatus: TaskStatus, e: React.DragEvent) => {
    e.preventDefault();
    const bundleRaw = e.dataTransfer.getData('text/orbit-task-bundle');
    setDragOverCol(null);
    setDragTaskId(null);
    if (bundleRaw) {
      try {
        const ids = JSON.parse(bundleRaw);
        if (Array.isArray(ids) && ids.length) await updateTasksStatus(ids, targetStatus);
      } catch {
        /* ignore */
      }
      return;
    }
    const id = e.dataTransfer.getData('text/orbit-task') || dragTaskId;
    if (!id) return;
    await updateTask(id, { status: targetStatus });
  };

  const submitColumnQuickAdd = async (status: TaskStatus) => {
    const parsed = parseQuickTaskInput(colDraft);
    if (!parsed.text) return;
    await createTask({
      text: parsed.text,
      targetObjectId: colContext,
      kind: 'task',
      status,
      due: parsed.due,
      priority: parsed.priority,
    });
    setColDraft('');
    setAddingInCol(null);
  };

  const submitContextQuickAdd = async (objectId: string) => {
    const parsed = parseQuickTaskInput(ctxDraft);
    if (!parsed.text) return;
    await createTask({
      text: parsed.text,
      targetObjectId: objectId,
      kind: 'task',
      status: 'open',
      due: parsed.due,
      priority: parsed.priority,
    });
    setCtxDraft('');
    setAddingInCtx(null);
  };

  const submitNewModal = async () => {
    const parsed = parseQuickTaskInput(newTitle);
    if (!parsed.text) return;
    await createTask({
      text: parsed.text,
      targetObjectId: newTarget,
      kind: 'task',
      status: newStatus,
      due: parsed.due ?? (newDue || null),
      priority: parsed.priority ?? (newPrio || null),
    });
    setNewTitle('');
    setNewDue('');
    setNewPrio('');
    setNewStatus('open');
    setNewModalOpen(false);
  };

  const rescheduleOverdueToToday = async () => {
    const overdue = scheduledRaw.filter((t) => t.due! < today);
    await rescheduleTasks(overdue.map((t) => t.id), today);
  };

  const renderTaskEntry = (entry: TaskListEntry, showSource = true) =>
    entry.kind === 'bundle' ? (
      <TaskBundleCard
        key={entry.key}
        bundle={entry}
        showSource={showSource}
        renderChild={(t) => <TaskRow key={t.id} task={t} showSource={false} />}
      />
    ) : (
      <TaskRow key={entry.task.id} task={entry.task} showSource={showSource} />
    );

  const openNewModalForTab = () => {
    setNewStatus(tab === 'today' ? 'in_progress' : 'open');
    setNewDue(tab === 'today' || tab === 'scheduled' ? today : '');
    setNewModalOpen(true);
  };

  const hasActiveFilter = !!(filterPrio || filterStatus || filterType || search.trim());

  const TABS: { id: DashTab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'inbox', label: tr('Inbox'), icon: <Inbox size={14} />, badge: counts.inbox },
    { id: 'today', label: tr('Today'), icon: <CalendarCheck size={14} />, badge: counts.today },
    { id: 'scheduled', label: tr('Scheduled'), icon: <CalendarClock size={14} />, badge: counts.scheduled },
    { id: 'status', label: tr('Status'), icon: <Columns3 size={14} /> },
    { id: 'context', label: tr('Context'), icon: <Compass size={14} /> },
    { id: 'open', label: tr('Not done'), icon: <Circle size={14} />, badge: counts.open },
    { id: 'completed', label: tr('Completed'), icon: <CheckCircle2 size={14} />, badge: counts.completed },
    { id: 'all', label: tr('All'), icon: <List size={14} /> },
  ];

  const renderKanban = () => (
    <div className="kanban-board">
      {statusColumns.map((col) => {
        const isOver = dragOverCol === col.id;
        return (
          <div
            key={col.id}
            className={`kanban-col${isOver ? ' is-drop-target' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (dragOverCol !== col.id) setDragOverCol(col.id);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                if (dragOverCol === col.id) setDragOverCol(null);
              }
            }}
            onDrop={(e) => void handleDropOnColumn(col.id, e)}
          >
            <div className="kanban-col-head">
              <span className={`status-pill tone-${col.tone}`}>{tr(col.label)}</span>
              <span className="kanban-col-count">{col.items.length}</span>
            </div>

            <div className="kanban-cards">
              {col.items.map((entry) =>
                entry.kind === 'bundle' ? (
                  <TaskBundleCard
                    key={entry.key}
                    bundle={entry}
                    compact
                    showSource
                    draggable
                    onDragStart={() => setDragTaskId(null)}
                    onDragEnd={() => setDragOverCol(null)}
                    renderChild={(t) => <TaskRow key={t.id} task={t} showSource={false} showStatus={false} />}
                  />
                ) : (
                  <TaskCard
                    key={entry.task.id}
                    task={entry.task}
                    onDragStart={(id) => setDragTaskId(id)}
                    onDragEnd={() => {
                      setDragTaskId(null);
                      setDragOverCol(null);
                    }}
                  />
                ),
              )}
            </div>

            {addingInCol === col.id ? (
              <form
                className="kanban-composer"
                onSubmit={(e) => {
                  e.preventDefault();
                  void submitColumnQuickAdd(col.id);
                }}
              >
                <input
                  autoFocus
                  placeholder={tr('Task title… (@today, !p1)')}
                  value={colDraft}
                  onChange={(e) => setColDraft(e.target.value)}
                  onKeyDown={(e) => e.key === 'Escape' && setAddingInCol(null)}
                />
                <div className="kanban-composer-foot">
                  <MenuSelect look="field" className="kanban-composer-ctx" label={tr('Context')} value={colContext} onChange={setColContext} options={contextOptions} />
                  <button type="submit" className="btn small primary" disabled={!colDraft.trim()}>
                    {tr('Add')}
                  </button>
                  <button type="button" className="icon-btn tiny" onClick={() => setAddingInCol(null)} title={tr('Cancel')} aria-label={tr('Cancel')}>
                    <X size={14} />
                  </button>
                </div>
              </form>
            ) : (
              <button
                type="button"
                className="kanban-new-btn"
                onClick={() => {
                  setColDraft('');
                  setAddingInCol(col.id);
                }}
              >
                <Plus size={14} /> {tr('New')}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );

  const renderTable = (items: TaskRec[]) => (
    <div className="table-wrap">
      <table className="obj-table">
        <thead>
          <tr>
            <th style={{ width: 36 }} />
            <th>{tr('Task')}</th>
            <th>{tr('Status')}</th>
            <th>{tr('Priority')}</th>
            <th>{tr('Scheduled')}</th>
            <th>{tr('Context')}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((t) => {
            const st = STATUS_MAP.get(resolveTaskStatus(t.done, t.status))!;
            const pr = t.priority ? PRIO_MAP.get(t.priority) : null;
            const ctxObj = objMap.get(t.contextId || t.objectId);
            const ctxType = ctxObj ? typeMap.get(ctxObj.typeId) : undefined;
            return (
              <tr key={t.id}>
                <td>
                  <label className="task-check">
                    <input
                      type="checkbox"
                      checked={t.done}
                      onChange={(e) => void updateTask(t.id, { checked: e.target.checked })}
                    />
                    <span className="task-box round" />
                  </label>
                </td>
                <td className={`t-title${t.done ? ' task-done-txt' : ''}`}>{t.text}</td>
                <td>
                  <span className={`status-pill tone-${st.tone} compact`}>{tr(st.label)}</span>
                </td>
                <td>{pr ? <span className={`prio-chip prio-${pr.id}`}>{pr.bang} {tr(pr.label)}</span> : <span className="muted">—</span>}</td>
                <td className="nowrap">{t.due ? shortDate(t.due, tr) : <span className="muted">—</span>}</td>
                <td>
                  {ctxObj && (
                    <button
                      type="button"
                      className="tcard-ctx"
                      style={{ ['--type-color' as any]: ctxType?.color ?? '#8b8a86' }}
                      onClick={(e) => open(objPath(ctxObj.id), e)}
                    >
                      <span>{ctxObj.icon || ctxType?.icon}</span> {displayTitle(ctxObj, tr)}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className={`page${tab === 'status' || (tab === 'all' && allLayout === 'board') ? ' tasks-full' : ' wide'}`}>
      <TaskTabs current="tasks" />
      <header className="tasks-head">
        <div className="tasks-head-left">
          <span className="tasks-brand-icon">
            <CheckCircle2 size={20} />
          </span>
          <h1>{tr('Tasks')}</h1>
        </div>
        <div className="tasks-head-right">
          {searchOpen ? (
            <label className="control tasks-search-box">
              <Search size={14} />
              <input
                autoFocus
                placeholder={tr('Filter tasks…')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setSearch('');
                    setSearchOpen(false);
                  }
                }}
              />
              <button
                type="button"
                className="icon-btn tiny"
                title={tr('Close')}
                aria-label={tr('Close')}
                onClick={() => {
                  setSearch('');
                  setSearchOpen(false);
                }}
              >
                <X size={14} />
              </button>
            </label>
          ) : (
            <button type="button" className="icon-btn" title={tr('Search tasks')} onClick={() => setSearchOpen(true)}>
              <Search size={16} />
            </button>
          )}
          <button
            type="button"
            className={`icon-btn${filtersOpen || hasActiveFilter ? ' is-accent' : ''}`}
            title={tr('Filter tasks')}
            onClick={() => setFiltersOpen((v) => !v)}
          >
            <Filter size={16} />
          </button>
          <button type="button" className="btn primary tasks-new-cta" onClick={openNewModalForTab}>
            <Plus size={16} /> {tr('New')}
          </button>
        </div>
      </header>

      <div className="tasks-tabs-bar">
        <div className="tasks-tabs" role="tablist" ref={tabsRef}>
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`tasks-tab${tab === t.id ? ' active' : ''}`}
              onClick={() => setTab(t.id)}
            >
              {t.icon}
              <span>{t.label}</span>
              {t.badge != null && t.badge > 0 && <span className="tasks-tab-badge">{t.badge}</span>}
            </button>
          ))}
        </div>
        <div className="tasks-tabs-meta">
          <span className="muted small nowrap"># {visibleCount}</span>
          {tab === 'all' && (
            <div className="segmented small">
              <button type="button" className={allLayout === 'list' ? 'active' : ''} onClick={() => setAllLayout('list')} title={tr('List')}>
                <List size={14} />
              </button>
              <button type="button" className={allLayout === 'board' ? 'active' : ''} onClick={() => setAllLayout('board')} title={tr('Board')}>
                <LayoutGrid size={14} />
              </button>
              <button type="button" className={allLayout === 'table' ? 'active' : ''} onClick={() => setAllLayout('table')} title={tr('Table')}>
                <Table size={14} />
              </button>
            </div>
          )}
        </div>
      </div>

      {filtersOpen && (
        <div className="tasks-filter-bar">
          <MenuSelect
            look="field"
            className="control-select"
            label={tr('Status')}
            value={filterStatus}
            onChange={setFilterStatus}
            options={[{ value: '', label: tr('All statuses') }, ...statusChoices(tr)]}
          />
          <MenuSelect
            look="field"
            className="control-select"
            label={tr('Priority')}
            value={filterPrio}
            onChange={setFilterPrio}
            options={[{ value: '', label: tr('All priorities') }, ...priorityChoices(tr), { value: 'none', label: tr('No priority') }]}
          />
          <MenuSelect
            look="field"
            className="control-select"
            label={tr('Type')}
            value={filterType}
            onChange={setFilterType}
            options={[{ value: '', label: tr('All types') }, ...types.map((t) => ({ value: t.id, label: `${t.icon} ${typeLabel(t, tr)}` }))]}
          />
          {hasActiveFilter && (
            <button
              type="button"
              className="btn small"
              onClick={() => {
                setFilterPrio('');
                setFilterStatus('');
                setFilterType('');
                setSearch('');
              }}
            >
              {tr('Clear filters')}
            </button>
          )}
        </div>
      )}

      {/* ---------- TAB: STATUS (KANBAN BOARD) ---------- */}
      {tab === 'status' && renderKanban()}

      {/* ---------- TAB: INBOX ---------- */}
      {tab === 'inbox' && (
        <div className="tasks-section-wrap">
          <p className="muted small tasks-tab-hint">
            {tr('Undated tasks without a status yet. Assign a date or move them to a status to process your inbox.')}
          </p>
          {inboxGroups.length === 0 ? (
            <div className="empty-inline center">
              <strong>{tr('Inbox zero!')}</strong>
              <span>{tr('Every task has been scheduled or assigned a status.')}</span>
            </div>
          ) : (
            inboxGroups.map((g) => (
              <section key={g.key} className="task-group">
                <h3>
                  {g.label} <span className="count">{g.items.length}</span>
                </h3>
                {g.items.map((entry) => renderTaskEntry(entry))}
              </section>
            ))
          )}
        </div>
      )}

      {/* ---------- TAB: TODAY ---------- */}
      {tab === 'today' && (
        <div className="tasks-section-wrap">
          <p className="muted small tasks-tab-hint">
            {tr('Tasks due today, overdue tasks, and anything currently In Progress — grouped by status and ordered by priority.')}
          </p>
          {todayGroups.length === 0 ? (
            <div className="empty-inline center">
              <strong>{tr('All clear for today.')}</strong>
              <span>{tr('Schedule a task for today or drag one into “In Progress” on the Status board.')}</span>
            </div>
          ) : (
            todayGroups.map((g) => (
              <section key={g.key} className="task-group">
                <h3>
                  <span className={`status-pill tone-${g.tone ?? 'neutral'}`}>{g.label}</span>
                  <span className="count">{g.items.length}</span>
                </h3>
                {g.items.map((entry) => renderTaskEntry(entry))}
              </section>
            ))
          )}
        </div>
      )}

      {/* ---------- TAB: SCHEDULED ---------- */}
      {tab === 'scheduled' && (
        <div className="tasks-section-wrap">
          {scheduledGroups.length === 0 ? (
            <div className="empty-inline center">
              <strong>{tr('No scheduled tasks yet.')}</strong>
              <span>{tr('Add a date to any task (or type @tomorrow inside a note) to see it here.')}</span>
            </div>
          ) : (
            scheduledGroups.map((g) => (
              <section key={g.key} className={`task-group task-group-${g.key}`}>
                <div className="task-group-head">
                  <h3>
                    <span className={`status-pill tone-${g.tone}`}>{g.label}</span>
                    <span className="count">{g.items.length}</span>
                  </h3>
                  {g.key === 'overdue' && (
                    <button type="button" className="btn small" onClick={() => void rescheduleOverdueToToday()}>
                      {tr('Reschedule all to Today')}
                    </button>
                  )}
                </div>
                {g.items.map((entry) => renderTaskEntry(entry))}
              </section>
            ))
          )}
        </div>
      )}

      {/* ---------- TAB: CONTEXT ---------- */}
      {tab === 'context' && (
        <div className="tasks-section-wrap">
          <p className="muted small tasks-tab-hint">
            {tr('Open tasks grouped by the Project, Book, Person, Meeting, or Note they belong to.')}
          </p>
          {contextGroups.length === 0 ? (
            <div className="empty-inline center">
              <strong>{tr('No open tasks in any context yet.')}</strong>
              <span>{tr('Create tasks inside your notes or link a task’s context object.')}</span>
            </div>
          ) : (
            <div className="context-groups">
              {contextGroups.map((g) => (
                <section key={g.id} className="context-group" style={{ ['--type-color' as any]: g.color }}>
                  <div className="context-group-head">
                    <button
                      type="button"
                      className="context-group-title"
                      onClick={(e) => g.obj && open(objPath(g.obj.id), e)}
                    >
                      <span className="context-group-icon">{g.icon}</span>
                      <span>{g.title}</span>
                      {g.type && <span className="context-group-type">{typeLabel(g.type, tr)}</span>}
                    </button>
                    <div className="proj-progress" title={`${g.doneCount}/${g.totalCount} (${g.pct}%)`}>
                      <div className="proj-progress-bar">
                        <div className="proj-progress-fill" style={{ width: `${g.pct}%` }} />
                      </div>
                      <span className="proj-progress-label">
                        {g.doneCount}/{g.totalCount} · {g.pct}%
                      </span>
                    </div>
                    <div className="spacer" />
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => {
                        setCtxDraft('');
                        setAddingInCtx(addingInCtx === g.id ? null : g.id);
                      }}
                    >
                      <Plus size={14} /> {tr('Add task')}
                    </button>
                  </div>
                  {addingInCtx === g.id && (
                    <form
                      className="context-quick-add"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void submitContextQuickAdd(g.id);
                      }}
                    >
                      <input
                        autoFocus
                        placeholder={tr('Task title… (@today, !p1)')}
                        value={ctxDraft}
                        onChange={(e) => setCtxDraft(e.target.value)}
                        onKeyDown={(e) => e.key === 'Escape' && setAddingInCtx(null)}
                      />
                      <button type="submit" className="btn small primary" disabled={!ctxDraft.trim()}>
                        {tr('Add')}
                      </button>
                    </form>
                  )}
                  <div className="context-group-items">
                    {g.items.length === 0 ? (
                      <p className="muted small">{tr('All tasks completed.')}</p>
                    ) : (
                      g.items.map((entry) => renderTaskEntry(entry, false))
                    )}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ---------- TAB: OPEN ---------- */}
      {tab === 'open' && (
        <div className="tasks-section-wrap">
          {openList.length === 0 ? (
            <div className="empty-inline center">
              <strong>{tr('No open tasks.')}</strong>
              <span>{tr('Click “New” above to capture a task.')}</span>
            </div>
          ) : (
            <div className="task-group">
              {openList.map((entry) => renderTaskEntry(entry))}
            </div>
          )}
        </div>
      )}

      {/* ---------- TAB: COMPLETED ---------- */}
      {tab === 'completed' && (
        <div className="tasks-section-wrap">
          {completedGroups.length === 0 ? (
            <div className="empty-inline center">
              <strong>{tr('No completed tasks yet.')}</strong>
              <span>{tr('Check off a task or drag it into Done on the Status board.')}</span>
            </div>
          ) : (
            completedGroups.map((g) => (
              <section key={g.key} className="task-group">
                <h3>
                  {g.label} <span className="count">{g.items.length}</span>
                </h3>
                {g.items.map((entry) =>
                  entry.kind === 'bundle' ? (
                    <TaskBundleCard
                      key={entry.key}
                      bundle={entry}
                      showSource
                      renderChild={(t) => <TaskRow key={t.id} task={t} showSource={false} />}
                    />
                  ) : (
                    <div key={entry.task.id} className="completed-row-wrap">
                      <TaskRow task={entry.task} />
                      {entry.task.completedAt && (
                        <span className="completed-time muted small">
                          {tr('Done')} {relativeTime(entry.task.completedAt, tr)}
                        </span>
                      )}
                    </div>
                  ),
                )}
              </section>
            ))
          )}
        </div>
      )}

      {/* ---------- TAB: ALL ---------- */}
      {tab === 'all' && (
        allLayout === 'board' ? (
          renderKanban()
        ) : allLayout === 'table' ? (
          renderTable([...filtered].sort(byPrioThenDue))
        ) : (
          <div className="tasks-section-wrap">
            {allEntries.length === 0 ? (
              <div className="empty-inline center">
                <strong>{tr('No matching open tasks.')}</strong>
                <span>{tr('Add one above or clear your filters.')}</span>
              </div>
            ) : (
              <div className="task-group">
                {allEntries.map((entry) => renderTaskEntry(entry))}
              </div>
            )}
          </div>
        )
      )}

      {/* ---------- NEW TASK MODAL ---------- */}
      {newModalOpen && (
        <Modal onClose={() => setNewModalOpen(false)} className="new-task-modal" label={tr('New Task')}>
          <div className="modal-head">
            <h2>{tr('New Task')}</h2>
            <button type="button" className="icon-btn" onClick={() => setNewModalOpen(false)} title={tr('Close')} aria-label={tr('Close')}>
              <X size={18} />
            </button>
          </div>
          <form
            className="modal-body new-task-form"
            onSubmit={(e) => {
              e.preventDefault();
              void submitNewModal();
            }}
          >
            <input
              className="ntm-title"
              autoFocus
              placeholder={tr('What needs to be done? (supports @tomorrow, !p1)')}
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
            />
            <div className="ntm-grid">
              <label>
                <span>{tr('Status')}</span>
                <MenuSelect look="field" label={tr('Status')} value={newStatus} onChange={setNewStatus} options={statusChoices(tr)} />
              </label>
              <label>
                <span>{tr('Priority')}</span>
                <MenuSelect<TaskPriority | ''> look="field" label={tr('Priority')} value={newPrio} onChange={setNewPrio} options={[{ value: '', label: tr('No priority') }, ...priorityChoices(tr)]} />
              </label>
              <label>
                <span>{tr('Due date')}</span>
                <input type="date" value={newDue} onChange={(e) => setNewDue(e.target.value)} />
              </label>
              <label>
                <span>{tr('Context')}</span>
                <MenuSelect look="field" label={tr('Context')} value={newTarget} onChange={setNewTarget} options={contextOptions} />
              </label>
            </div>
            <div className="modal-foot">
              <div className="spacer" />
              <button type="button" className="btn" onClick={() => setNewModalOpen(false)}>
                {tr('Cancel')}
              </button>
              <button type="submit" className="btn primary" disabled={!newTitle.trim()}>
                {tr('Create Task')}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
