import { typeLabel } from '../lib/typeLabels';
import { useMemo, useRef } from 'react';
import { CircleCheck, Compass, Hash, Moon, Network, PanelLeft, Plus, Repeat, Search, Settings, SquareCheckBig, Sun, Monitor, Trash } from 'lucide-react';
import { displayTitle, useData, useObjMap, useSpaceRoutines, useSpaceTasks, useSpaceTypes } from '../store/dataStore';
import { useT, useUI } from '../store/uiStore';
import { objPath, useOpen, usePane } from '../store/pane';
import { prepareDiaryNavigation, reorderTypes } from '../db/indexers';
import { useTypeReorder } from './useTypeReorder';
import { showToast } from './Toast';
import { todayDate, todayISO } from '../lib/dates';
import { spaceOf } from '../lib/spaces';
import { classifyTaskKind } from '../lib/tasks';
import { isRoutineDoneForDate, isRoutineDueOnDate, routineDateFor } from '../lib/routines';
import { NewMenu } from './NewMenu';
import { SyncIndicator } from './CloudSync';
import { SpaceSwitcher } from './SpaceSwitcher';
import { dragRegion } from './WindowControls';

function NavItem({ icon, label, path, active, badge, badgeTone, onClick }: { icon: React.ReactNode; label: string; path?: string; active?: boolean; badge?: React.ReactNode; badgeTone?: 'due' | 'late'; onClick?: (e: React.MouseEvent) => void }) {
  const open = useOpen();
  return (
    <button type="button" className={`nav-item${active ? ' active' : ''}`} onClick={(e) => (onClick ? onClick(e) : path && open(path, e))}>
      <span className="nav-icon">{icon}</span>
      <span className="nav-label">{label}</span>
      {badge != null && <span className={`nav-badge${badgeTone ? ` is-${badgeTone}` : ''}`}>{badge}</span>}
    </button>
  );
}

export function Sidebar() {
  const tr = useT();
  const { path } = usePane();
  const objects = useData((s) => s.objects);
  const types = useData((s) => s.types);
  const spaceTypes = useSpaceTypes();
  const collections = useData((s) => s.collections);
  const tasks = useSpaceTasks();
  const routines = useSpaceRoutines();
  const pinned = useData((s) => s.pinned);
  const space = useUI((s) => s.space);
  // Re-draw today's date and counts when the "Day starts at" setting changes.
  useUI((s) => s.dayStartHour);
  const today = todayISO();
  const objMap = useObjMap();
  const { toggleSidebar, setPalette, theme, setTheme, setTypeEditor, newMenuOpen, setNewMenu } = useUI();
  const open = useOpen();
  const newBtn = useRef<HTMLButtonElement>(null);
  const visibleById = useMemo(() => new Map(spaceTypes.map((t) => [t.id, t])), [spaceTypes]);
  const allIds = useMemo(() => types.map((t) => t.id), [types]);
  const visibleIds = useMemo(() => spaceTypes.map((t) => t.id), [spaceTypes]);
  const sorter = useTypeReorder(visibleIds, allIds, reorderTypes, () => {
    showToast({ message: tr('Couldn’t save your edits. Try again before leaving.') });
  });

  const counts = useMemo(() => {
    const c = new Map<string, number>();
    const col = new Map<string, number>();
    let trash = 0;
    for (const o of objects) {
      if (o.deletedAt) trash++;
      else if (spaceOf(o) === space) {
        c.set(o.typeId, (c.get(o.typeId) ?? 0) + 1);
        for (const cid of o.collectionIds ?? []) col.set(cid, (col.get(cid) ?? 0) + 1);
      }
    }
    return { c, col, trash };
  }, [objects, space]);

  const { openTodos, openTasks, openRoutines, lateTodos, lateTasks } = useMemo(() => {
    let todosC = 0;
    let tasksC = 0;
    let lateTodos = false;
    let lateTasks = false;
    for (const t of tasks) {
      if (t.done || !t.text.trim()) continue;
      const src = objMap.get(t.objectId);
      if (!src || src.deletedAt) continue;
      const k =
        t.kind ??
        classifyTaskKind({
          explicitKind: t.explicitKind,
          status: t.status,
          contextId: t.contextId,
          sourceTypeId: src.typeId,
        });
      if (k === 'todo') {
        if (t.due && t.due <= today) todosC++;
        if (t.due && t.due < today) lateTodos = true;
      } else {
        if ((t.due && t.due <= today) || t.status === 'in_progress') tasksC++;
        if (t.due && t.due < today) lateTasks = true;
      }
    }
    const routinesC = routines.filter((r) => isRoutineDueOnDate(r, today, today) && !isRoutineDoneForDate(r, routineDateFor(r, today))).length;
    return { openTodos: todosC, openTasks: tasksC, openRoutines: routinesC, lateTodos, lateTasks };
  }, [tasks, objMap, routines, today]);

  const parsedUrl = new URL(path, 'http://orbit.local');
  const p = parsedUrl.pathname;
  const activeColId = parsedUrl.searchParams.get('collection');
  const isCal = p === '/' || p.startsWith('/calendar') || p.startsWith('/daily');
  const themeLabel = { light: tr('Light'), dark: tr('Dark'), system: tr('System') };
  const nextTheme = theme === 'light' ? 'dark' : theme === 'dark' ? 'system' : 'light';

  return (
    <aside className="sidebar">
      <div className="sb-head" {...dragRegion}>
        <SpaceSwitcher />
        <button type="button" className="icon-btn" onClick={toggleSidebar} title={tr('Hide sidebar (Ctrl+\\)')}>
          <PanelLeft size={16} />
        </button>
      </div>

      <div className="sb-actions">
        <button type="button" ref={newBtn} className="sb-new" onClick={() => setNewMenu(!newMenuOpen)}>
          <Plus size={16} /> {tr('New')}
        </button>
        <button type="button" className="sb-search" onClick={() => setPalette(true)} title={tr('Search (Ctrl+K)')}>
          <Search size={16} />
        </button>
        {newMenuOpen && <NewMenu anchor={newBtn.current} onClose={() => setNewMenu(false)} />}
      </div>

      <nav className="sb-nav">
        {/* One entry for the diary: it opens today's page (the calendar's other views are one tap away there). */}
        <NavItem
          icon={<span className="nav-today">{todayDate().getDate()}</span>}
          label={tr('Diary')}
          active={isCal}
          onClick={async (e) => {
            const altKey = e.altKey;
            await prepareDiaryNavigation(todayISO());
            open(`/calendar?mode=day&date=${todayISO()}`, { altKey });
          }}
        />
        <NavItem icon={<CircleCheck size={16} />} label={tr('To-do')} path="/todos" active={p === '/todos'} badge={openTodos || null} badgeTone={lateTodos ? 'late' : 'due'} />
        <NavItem icon={<Repeat size={16} />} label={tr('Routines')} path="/routines" active={p === '/routines'} badge={openRoutines || null} badgeTone="due" />
        <NavItem icon={<SquareCheckBig size={16} />} label={tr('Tasks')} path="/tasks" active={p === '/tasks'} badge={openTasks || null} badgeTone={lateTasks ? 'late' : 'due'} />
        <NavItem icon={<Compass size={16} />} label={tr(space === 'ai' ? 'AI workspace home' : 'Explore')} path="/home" active={p === '/home'} />
        <NavItem icon={<Network size={16} />} label={tr('Graph')} path="/graph" active={p === '/graph'} />
        <NavItem icon={<Hash size={16} />} label={tr('Tags')} path="/tags" active={p.startsWith('/tags')} />
      </nav>

      <div className="sb-scroll">
        <div className="sb-section">{tr('Pinned')}</div>
        {pinned.filter((id) => objMap.get(id) && !objMap.get(id)!.deletedAt && spaceOf(objMap.get(id)) === space).length === 0 && <div className="sb-empty">{tr('No pinned objects')}</div>}
        {pinned.map((id) => {
          const o = objMap.get(id);
          if (!o || o.deletedAt || spaceOf(o) !== space) return null;
          const t = types.find((x) => x.id === o.typeId);
          return (
            <NavItem
              key={id}
              icon={<span className="nav-emoji">{o.icon || t?.icon}</span>}
              label={displayTitle(o, tr)}
              path={objPath(id)}
              active={p === `/o/${id}`}
            />
          );
        })}

        <div className="sb-section">
          {tr('Object Types')}
          <button type="button" className="icon-btn tiny" title={tr('New object type')} onClick={() => setTypeEditor('new')}>
            <Plus size={14} />
          </button>
        </div>
        <div ref={sorter.listRef} className="sb-type-list" onClickCapture={sorter.onClickCapture}>
        {sorter.order.map((id) => {
          const t = visibleById.get(id)!;
          const cols = space === 'me' ? collections.filter((c) => c.typeId === id) : [];
          return (
            <div
              key={t.id}
              data-type-id={t.id}
              className="sb-type-group"
              title={tr('Drag to reorder')}
              onPointerDown={(e) => sorter.onPointerDown(e, t.id)}
            >
              <NavItem
                icon={
                  <span className="nav-type-icon" style={{ ['--type-color' as any]: t.color }}>
                    {t.icon}
                  </span>
                }
                label={typeLabel(t, tr)}
                path={`/type/${t.id}`}
                active={p === `/type/${t.id}` && !activeColId}
                badge={counts.c.get(t.id) ?? 0}
              />
              {cols.map((col) => (
                <div key={col.id} className="sb-col-item">
                  <NavItem
                    icon={<span className="nav-emoji">{col.icon || '📁'}</span>}
                    label={col.name}
                    path={`/type/${t.id}?collection=${col.id}`}
                    active={p === `/type/${t.id}` && activeColId === col.id}
                    badge={counts.col.get(col.id) ?? 0}
                  />
                </div>
              ))}
            </div>
          );
        })}
          <div ref={sorter.shadowRef} className="sb-type-shadow" aria-hidden="true" />
        </div>
      </div>

      <div className="sb-foot">
        <SyncIndicator />
        <NavItem icon={<Trash size={16} />} label={tr('Trash')} path="/trash" active={p === '/trash'} badge={counts.trash || null} />
        <div className="sb-foot-row">
          <NavItem icon={<Settings size={16} />} label={tr('Settings')} path="/settings" active={p === '/settings'} />
          <button type="button" className="icon-btn" title={tr('Theme: {current} (click for {next})', { current: themeLabel[theme], next: themeLabel[nextTheme] })} onClick={() => setTheme(nextTheme)}>
            {theme === 'light' ? <Sun size={16} /> : theme === 'dark' ? <Moon size={16} /> : <Monitor size={16} />}
          </button>
        </div>
        <div className="sb-version" title={`${tr('Built')} ${__APP_BUILT__}${__APP_COMMIT__ ? ` · ${__APP_COMMIT__}` : ''}`}>
          Orbit v{__APP_VERSION__}{__APP_COMMIT__ && ` · ${__APP_COMMIT__}`}
        </div>
      </div>
    </aside>
  );
}
