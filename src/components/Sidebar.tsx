import { typeLabel } from '../lib/typeLabels';
import { useMemo, useRef, useState } from 'react';
import { CircleCheck, Compass, Hash, Moon, Network, PanelLeft, Plus, Repeat, Search, Settings, SquareCheckBig, Sun, Monitor, Trash } from 'lucide-react';
import { displayTitle, useData, useObjMap, useSpaceRoutines, useSpaceTasks, useSpaceTypes } from '../store/dataStore';
import { useT, useUI } from '../store/uiStore';
import { objPath, useOpen, usePane } from '../store/pane';
import { getOrCreateDayNote, reorderTypes } from '../db/indexers';
import { reorderVisible } from '../lib/reorder';
import { todayDate, todayISO } from '../lib/dates';
import { spaceOf } from '../lib/spaces';
import { classifyTaskKind } from '../lib/tasks';
import { isRoutineDoneForDate, isRoutineDueOnDate, routineDateFor } from '../lib/routines';
import { NewMenu } from './NewMenu';
import { SyncIndicator } from './CloudSync';
import { SpaceSwitcher } from './SpaceSwitcher';
import { dragRegion } from './WindowControls';

function NavItem({ icon, label, path, active, badge, onClick }: { icon: React.ReactNode; label: string; path?: string; active?: boolean; badge?: React.ReactNode; onClick?: (e: React.MouseEvent) => void }) {
  const open = useOpen();
  return (
    <button type="button" className={`nav-item${active ? ' active' : ''}`} onClick={(e) => (onClick ? onClick(e) : path && open(path, e))}>
      <span className="nav-icon">{icon}</span>
      <span className="nav-label">{label}</span>
      {badge != null && <span className="nav-badge">{badge}</span>}
    </button>
  );
}

/**
 * Drag object types up and down to change their order. Pointer events rather than HTML drag and
 * drop, so it also works in the desktop app's webview. A press that does not move stays a click.
 */
function useTypeReorder(visibleIds: string[], allIds: string[]) {
  const listRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: string; to: number } | null>(null);
  const suppressClick = useRef(false);

  const targetIndex = (y: number) => {
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>(':scope > .sb-type-group') ?? [])];
    let to = rows.length;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i].getBoundingClientRect();
      if (y < r.top + Math.min(r.height, 34) / 2) {
        to = i;
        break;
      }
    }
    return to;
  };

  const onPointerDown = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0 || e.pointerType === 'touch') return;
    const startY = e.clientY;
    const target = e.currentTarget as HTMLElement;
    let active = false;
    let to = -1;
    const move = (ev: PointerEvent) => {
      if (!active) {
        if (Math.abs(ev.clientY - startY) < 6) return;
        active = true;
        target.setPointerCapture(ev.pointerId);
        document.body.classList.add('is-sorting');
      }
      to = targetIndex(ev.clientY);
      setDrag({ id, to });
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      document.body.classList.remove('is-sorting');
      setDrag(null);
      if (!active) return;
      suppressClick.current = true;
      window.setTimeout(() => (suppressClick.current = false), 0);
      const next = reorderVisible(allIds, visibleIds, id, to);
      if (next.some((x, i) => x !== allIds[i])) void reorderTypes(next);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  const onClickCapture = (e: React.MouseEvent) => {
    if (!suppressClick.current) return;
    e.preventDefault();
    e.stopPropagation();
  };

  return { listRef, drag, onPointerDown, onClickCapture };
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
  const objMap = useObjMap();
  const { toggleSidebar, setPalette, theme, setTheme, setTypeEditor, newMenuOpen, setNewMenu } = useUI();
  const open = useOpen();
  const newBtn = useRef<HTMLButtonElement>(null);
  const sorter = useTypeReorder(
    useMemo(() => spaceTypes.map((t) => t.id), [spaceTypes]),
    useMemo(() => types.map((t) => t.id), [types]),
  );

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

  const { openTodos, openTasks, openRoutines } = useMemo(() => {
    const today = todayISO();
    let todosC = 0;
    let tasksC = 0;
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
      } else {
        if ((t.due && t.due <= today) || t.status === 'in_progress') tasksC++;
      }
    }
    const routinesC = routines.filter((r) => isRoutineDueOnDate(r, today, today) && !isRoutineDoneForDate(r, routineDateFor(r, today))).length;
    return { openTodos: todosC, openTasks: tasksC, openRoutines: routinesC };
  }, [tasks, objMap, routines]);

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
          <PanelLeft size={17} />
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
            await getOrCreateDayNote(todayISO());
            open(`/calendar?mode=day&date=${todayISO()}`, { altKey });
          }}
        />
        <NavItem icon={<CircleCheck size={16} />} label={tr('To-do')} path="/todos" active={p === '/todos'} badge={openTodos || null} />
        <NavItem icon={<Repeat size={16} />} label={tr('Routines')} path="/routines" active={p === '/routines'} badge={openRoutines || null} />
        <NavItem icon={<SquareCheckBig size={16} />} label={tr('Tasks')} path="/tasks" active={p === '/tasks'} badge={openTasks || null} />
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
        <div ref={sorter.listRef} className={`sb-type-list${sorter.drag ? ' is-dragging' : ''}`} onClickCapture={sorter.onClickCapture}>
        {spaceTypes.map((t, i) => {
          const cols = space === 'me' ? collections.filter((c) => c.typeId === t.id) : [];
          const dropClass = sorter.drag && sorter.drag.to === i ? ' drop-before' : sorter.drag && i === spaceTypes.length - 1 && sorter.drag.to === spaceTypes.length ? ' drop-after' : '';
          return (
            <div
              key={t.id}
              className={`sb-type-group${sorter.drag?.id === t.id ? ' is-dragged' : ''}${dropClass}`}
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
                badge={<span className="muted">{counts.c.get(t.id) ?? 0}</span>}
              />
              {cols.map((col) => (
                <div key={col.id} className="sb-col-item">
                  <NavItem
                    icon={<span className="nav-emoji">{col.icon || '📁'}</span>}
                    label={col.name}
                    path={`/type/${t.id}?collection=${col.id}`}
                    active={p === `/type/${t.id}` && activeColId === col.id}
                    badge={<span className="muted">{counts.col.get(col.id) ?? 0}</span>}
                  />
                </div>
              ))}
            </div>
          );
        })}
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
