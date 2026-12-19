import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ButtonHTMLAttributes, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUp,
  CalendarDays,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleCheck,
  Eye,
  EyeOff,
  FilePlus2,
  GripVertical,
  ImagePlus,
  Link2,
  Plus,
  Quote,
  Repeat,
  RotateCcw,
  X,
  Zap,
} from 'lucide-react';
import { db, type Obj } from '../db/schema';
import { flushDrafts } from '../db/drafts';
import { createObject, createTask, getOrCreateDaily, saveObject } from '../db/indexers';
import { dateLabel, fromISODate, todayDate, todayISO } from '../lib/dates';
import { isRoutineDoneForDate, isRoutineDueOnDate, routineDateFor } from '../lib/routines';
import { classifyTaskKind, parseQuickTaskInput } from '../lib/tasks';
import {
  cleanQuote,
  columnOf,
  diaryTemplate,
  defaultLayout,
  isDefaultLayout,
  linkedNoteContent,
  MAX_WORKSTATION_QUOTE,
  moveBlock,
  normalizeLayout,
  sameLayout,
  stepBlock,
  toggleBlock,
  visibleBlocks,
  workstationDiaryDays,
  workstationNotes,
  workstationTasks,
  writeDiarySection,
  type DropTarget,
  type WorkstationBlock,
  type WorkstationColumn,
  type WorkstationLayout,
} from '../lib/workstation';
import { displayTitle, useData, useObjMap, useSpaceRoutines, useTypeMap } from '../store/dataStore';
import { objPath, useOpen } from '../store/pane';
import { useT, useUI } from '../store/uiStore';
import { WeekStrip } from '../mobile/WeekStrip';
import { ActionSheet, type MenuAction } from '../mobile/BottomSheet';
import { useIsMobile } from '../mobile/useIsMobile';
import { openWithCaretAtEnd } from '../editor/Editor';
import { ObjectCard } from './ObjectCard';
import { Popover } from './Popover';
import { TaskRow } from './TaskRow';

/** The workstation's banner: the note's cover with its quote on top, or a quiet tinted band before a cover is added. */
export function WorkstationBanner({ obj, cover, onAddCover }: { obj: Obj; cover: string | null; onAddCover: () => void }) {
  const tr = useT();
  const quote = obj.workstation?.quote ?? '';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(quote);

  const save = () => {
    setEditing(false);
    const next = cleanQuote(draft);
    // Read the stored view at save time, so a layout change made meanwhile is kept.
    if (next !== quote) void saveObject(obj.id, (cur) => (cur.workstation ? { workstation: { ...cur.workstation, quote: next } } : {}));
  };

  return (
    <div className={`wst-banner${cover ? ' has-cover' : ''}`}>
      {cover && <img src={cover} alt="" />}
      <div className="wst-quote-wrap">
        {editing ? (
          <input
            className="wst-quote-input"
            autoFocus
            maxLength={MAX_WORKSTATION_QUOTE}
            value={draft}
            aria-label={tr('Banner quote')}
            placeholder={tr('A line that keeps you going')}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) save();
              if (e.key === 'Escape') {
                setDraft(quote);
                setEditing(false);
              }
            }}
          />
        ) : (
          <button
            type="button"
            className={`wst-quote${quote ? '' : ' is-empty'}`}
            title={tr('Edit quote')}
            onClick={() => {
              setDraft(quote);
              setEditing(true);
            }}
          >
            {quote || (
              <>
                <Quote size={14} /> {tr('Add a line that keeps you going')}
              </>
            )}
          </button>
        )}
      </div>
      <div className="wst-banner-actions">
        <button type="button" className="btn small" onClick={onAddCover}>
          <ImagePlus size={14} /> {tr(cover ? 'Change cover' : 'Add cover image')}
        </button>
        {cover && (
          <button type="button" className="btn small" onClick={() => void saveObject(obj.id, { cover: null })}>
            <X size={14} /> {tr('Remove')}
          </button>
        )}
      </div>
    </div>
  );
}

// ---------- layout helpers ----------

/** The two columns fold into one at the same width as Orbit's other narrow layouts. */
const narrowQuery = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(max-width: 1100px)') : null;
const subscribeNarrow = (fn: () => void) => {
  narrowQuery?.addEventListener('change', fn);
  return () => narrowQuery?.removeEventListener('change', fn);
};
const useNarrowWindow = () => useSyncExternalStore(subscribeNarrow, () => !!narrowQuery?.matches, () => false);

const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** The motion tokens from motion.css, for animations started from code. */
function motion() {
  const css = getComputedStyle(document.documentElement);
  return { duration: parseFloat(css.getPropertyValue('--dur')) || 200, easing: css.getPropertyValue('--ease-out').trim() || 'ease-out' };
}

/** The element that scrolls the board: the pane on the computer, usually the page on phones. */
function scrollParent(el: HTMLElement | null): HTMLElement {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && p.scrollHeight > p.clientHeight) return p;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

/** Space between blocks, as in the CSS (.wst-col gap): the drop line sits in the middle of it. */
const BLOCK_GAP = 16;

interface DragState {
  id: WorkstationBlock;
  pointerId: number;
  x0: number;
  y0: number;
  x: number;
  y: number;
  started: boolean;
  el: HTMLElement | null;
  /** A small copy of the block's header that follows the pointer, and its offset from it. */
  ghost: HTMLElement | null;
  gx: number;
  gy: number;
  scroller: HTMLElement;
  raf: number;
  target: DropTarget | null;
}

/** One block: a header with the drag handle and a title that folds the block, then its content. */
function BlockShell({
  id,
  label,
  title,
  icon,
  count,
  action,
  card = true,
  collapsed,
  dragging,
  menuOpen,
  grip,
  onToggle,
  children,
}: {
  id: WorkstationBlock;
  /** The block's name, for the handle and screen readers. */
  label: string;
  /** What the header shows; the name unless the block has something better (the week shows today's date). */
  title?: string;
  icon: ReactNode;
  count?: number;
  action?: ReactNode;
  card?: boolean;
  collapsed: boolean;
  dragging: boolean;
  menuOpen: boolean;
  grip: ButtonHTMLAttributes<HTMLButtonElement>;
  onToggle: () => void;
  children: ReactNode;
}) {
  const tr = useT();
  const bodyId = useId();
  return (
    <section
      data-wst-block={id}
      aria-label={label}
      className={`wst-block${card ? ' wst-card' : ' wst-plain'}${collapsed ? ' is-collapsed' : ''}${dragging ? ' is-dragging' : ''}`}
    >
      <header className="wst-card-head">
        <button
          type="button"
          className="wst-grip"
          title={tr('Drag to reorder · Click for block actions')}
          aria-label={`${label}: ${tr('Drag to reorder · Click for block actions')}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
          {...grip}
        >
          <GripVertical size={14} />
        </button>
        <h4 className="wst-head-title">
          <button type="button" className="wst-head-toggle" aria-expanded={!collapsed} aria-controls={bodyId} onClick={onToggle}>
            {icon}
            <span className="wst-head-label">{title ?? label}</span>
            {count != null && <span className="wst-count">{count}</span>}
            <ChevronRight size={16} className="wst-chevron" />
          </button>
        </h4>
        {action && <div className="wst-head-action">{action}</div>}
      </header>
      <div id={bodyId} className="wst-block-body" hidden={collapsed}>
        {children}
      </div>
    </section>
  );
}

/**
 * The dashboard part of a workstation: this week, quick links with today's counts, the note's
 * to-dos and the notes it links to. Each block can be dragged by its handle (mouse, finger or pen),
 * moved with the arrow keys or its menu, folded and hidden. The layout is saved on the note.
 */
export function WorkstationBoard({ obj }: { obj: Obj }) {
  const tr = useT();
  const open = useOpen();
  const mobile = useIsMobile();
  const narrow = useNarrowWindow() || mobile;
  const tasks = useData((s) => s.tasks);
  const links = useData((s) => s.links);
  const objects = useData((s) => s.objects);
  const routines = useSpaceRoutines();
  const objMap = useObjMap();
  const typeMap = useTypeMap();
  useUI((s) => s.dayStartHour);
  const today = todayISO();
  const [week, setWeek] = useState(today);
  const [draft, setDraft] = useState('');

  const { open: openTasks, done } = useMemo(() => workstationTasks(obj.id, tasks, objMap), [obj.id, tasks, objMap]);
  const notes = useMemo(() => workstationNotes(obj.id, links, objMap), [obj.id, links, objMap]);
  const projectDays = useMemo(() => workstationDiaryDays(obj.id, links, objMap), [obj.id, links, objMap]);
  const dailyDays = useMemo(() => new Set(objects.filter((o) => o.dailyDate && !o.deletedAt && o.typeId === 'daily').map((o) => o.dailyDate!)), [objects]);

  // Same counts as the phone home screen, so "today" means the same thing everywhere.
  const dueToday = useMemo(() => {
    let todos = 0;
    for (const t of tasks) {
      if (t.done || !t.text.trim() || !t.due || t.due > today) continue;
      const src = objMap.get(t.objectId);
      if (!src || src.deletedAt) continue;
      const kind = t.kind ?? classifyTaskKind({ explicitKind: t.explicitKind, status: t.status, contextId: t.contextId, sourceTypeId: src.typeId });
      if (kind === 'todo') todos++;
    }
    const dueRoutines = routines.filter((r) => isRoutineDueOnDate(r, today, today) && !isRoutineDoneForDate(r, routineDateFor(r, today))).length;
    return { todos, dueRoutines };
  }, [tasks, objMap, routines, today]);

  // ---------- layout ----------

  const stored = useMemo(() => normalizeLayout(obj.workstation?.layout), [obj.workstation?.layout]);
  const storedKey = JSON.stringify(stored);
  // A change shows at once; the saved copy replaces it as soon as the database has it.
  const [optimistic, setOptimistic] = useState<WorkstationLayout | null>(null);
  useEffect(() => setOptimistic(null), [storedKey]);
  const layout = optimistic ?? stored;
  const layoutKey = JSON.stringify(layout);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const boardRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  const flip = useRef<Map<string, DOMRect> | null>(null);
  const refocus = useRef<WorkstationBlock | null>(null);
  const [menu, setMenu] = useState<{ id: WorkstationBlock; anchor: HTMLElement } | null>(null);

  const blockEls = () => [...(boardRef.current?.querySelectorAll<HTMLElement>('[data-wst-block]') ?? [])];

  /** Remember where every block is, so they can glide to their new places after a change. */
  const captureFlip = () => {
    if (reducedMotion()) return;
    flip.current = new Map(blockEls().map((el) => [el.dataset.wstBlock!, el.getBoundingClientRect()]));
  };

  useLayoutEffect(() => {
    const before = flip.current;
    flip.current = null;
    if (before) {
      const { duration, easing } = motion();
      for (const el of blockEls()) {
        const from = before.get(el.dataset.wstBlock!);
        if (!from) continue;
        const to = el.getBoundingClientRect();
        const dx = from.left - to.left;
        const dy = from.top - to.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
        el.animate?.([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration, easing });
      }
    }
    if (refocus.current) {
      const grip = boardRef.current?.querySelector<HTMLElement>(`[data-wst-block="${refocus.current}"] .wst-grip`);
      refocus.current = null;
      grip?.focus({ preventScroll: !narrow });
    }
  }, [layoutKey, narrow]);

  /** Apply a layout change now and save it on the note. Returns false when nothing changed. */
  const commit = (change: (l: WorkstationLayout) => WorkstationLayout) => {
    const current = layoutRef.current;
    const next = change(current);
    if (sameLayout(next, current)) return false;
    captureFlip();
    setOptimistic(next);
    saveObject(obj.id, (cur) => (cur.workstation ? { workstation: { ...cur.workstation, layout: change(normalizeLayout(cur.workstation.layout)) } } : {})).catch(
      () => setOptimistic(null),
    );
    return true;
  };

  // ---------- dragging ----------

  const drag = useRef<DragState | null>(null);
  const [dragId, setDragId] = useState<WorkstationBlock | null>(null);
  const swallowClick = useRef(false);

  /** The column and place under the pointer, and the drop line that shows it. */
  const findTarget = (d: DragState): DropTarget | null => {
    const board = boardRef.current;
    const line = lineRef.current;
    if (!board || !line) return null;
    const cols = [...board.querySelectorAll<HTMLElement>('[data-wst-col]')];
    let col: HTMLElement | null = null;
    let best = Infinity;
    for (const c of cols) {
      const r = c.getBoundingClientRect();
      const dist = d.x < r.left ? r.left - d.x : d.x > r.right ? d.x - r.right : 0;
      if (dist < best) {
        best = dist;
        col = c;
      }
    }
    if (!col) return null;
    const name = col.dataset.wstCol;
    const column: WorkstationColumn | null = name === 'side' || name === 'main' ? name : null;
    const others = [...col.querySelectorAll<HTMLElement>(':scope > [data-wst-block]')].filter((el) => el.dataset.wstBlock !== d.id);
    let before: WorkstationBlock | null = null;
    let y = 0;
    for (const el of others) {
      const r = el.getBoundingClientRect();
      if (d.y < r.top + r.height / 2) {
        before = el.dataset.wstBlock as WorkstationBlock;
        y = r.top - BLOCK_GAP / 2;
        break;
      }
    }
    const colRect = col.getBoundingClientRect();
    if (!before) y = others.length ? others[others.length - 1].getBoundingClientRect().bottom + BLOCK_GAP / 2 : colRect.top + 4;
    const target = { column, before };
    // No line where the block already is: dropping there changes nothing.
    const current = layoutRef.current;
    const same = sameLayout(moveBlock(current, d.id, target), current);
    const b = board.getBoundingClientRect();
    line.hidden = same;
    line.style.top = `${y - b.top - 1}px`;
    line.style.left = `${colRect.left - b.left}px`;
    line.style.width = `${colRect.width}px`;
    return target;
  };

  /**
   * The block itself waits, faded, in its place; what travels with the pointer is a small copy of
   * its header. A whole card under the pointer would cover the drop line and the blocks it passes.
   */
  const makeGhost = (d: DragState) => {
    const head = d.el?.querySelector<HTMLElement>('.wst-card-head');
    if (!head) return null;
    const ghost = document.createElement('div');
    ghost.className = 'wst-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    ghost.setAttribute('inert', '');
    for (const child of head.children) ghost.append(child.cloneNode(true));
    for (const el of ghost.querySelectorAll('[id], [aria-controls]')) {
      el.removeAttribute('id');
      el.removeAttribute('aria-controls');
    }
    document.body.append(ghost);
    // Start exactly over the header (the ghost's 6px padding lines the handles up), then follow.
    const r = head.getBoundingClientRect();
    d.gx = r.left - 6 - d.x0;
    d.gy = r.top - 6 - d.y0;
    ghost.style.transform = `translate(${r.left - 6}px, ${r.top - 6}px)`;
    return ghost;
  };

  /** Let go of the ghost: it fades where the block landed, or slides back when nothing moved. */
  const dropGhost = (d: DragState, moved: boolean) => {
    const ghost = d.ghost;
    d.ghost = null;
    if (!ghost) return;
    const anim = reducedMotion()
      ? null
      : ghost.animate?.(
          moved
            ? [{ opacity: 1 }, { opacity: 0 }]
            : [{ transform: ghost.style.transform, opacity: 1 }, { transform: `translate(${d.x0 + d.gx}px, ${d.y0 + d.gy}px)`, opacity: 0 }],
          motion(),
        );
    if (!anim) return ghost.remove();
    anim.onfinish = anim.oncancel = () => ghost.remove();
  };

  /** Keep the ghost under the pointer and update the drop line (also while the page scrolls). */
  const follow = (d: DragState) => {
    // One column: the ghost only travels up and down, like the blocks can.
    const x = narrow ? d.x0 : d.x;
    if (d.ghost) d.ghost.style.transform = `translate(${x + d.gx}px, ${d.y + d.gy}px)`;
    d.target = findTarget(d);
  };

  const begin = (d: DragState) => {
    d.started = true;
    d.el = boardRef.current?.querySelector<HTMLElement>(`[data-wst-block="${d.id}"]`) ?? null;
    d.ghost = makeGhost(d);
    setMenu(null);
    setDragId(d.id);
    document.documentElement.classList.add('wst-is-dragging');
    // Near the top or bottom edge, scroll so a block can travel past what fits on screen.
    const edge = mobile ? 120 : 64;
    const tick = () => {
      if (drag.current !== d) return;
      const s = d.scroller;
      const isPage = s === document.scrollingElement || s === document.documentElement || s === document.body;
      const r = isPage ? { top: 0, bottom: window.innerHeight } : s.getBoundingClientRect();
      const top = Math.max(r.top, 0);
      const bottom = Math.min(r.bottom, window.innerHeight);
      let v = 0;
      if (d.y < top + edge) v = -(top + edge - d.y) / 4;
      else if (d.y > bottom - edge) v = (d.y - (bottom - edge)) / 4;
      if (v) {
        const was = s.scrollTop;
        s.scrollTop = was + Math.max(-18, Math.min(18, v));
        if (s.scrollTop !== was) follow(d);
      }
      d.raf = requestAnimationFrame(tick);
    };
    d.raf = requestAnimationFrame(tick);
  };

  const finish = (drop: boolean) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    cancelAnimationFrame(d.raf);
    if (lineRef.current) lineRef.current.hidden = true;
    if (!d.started) return;
    swallowClick.current = true;
    document.documentElement.classList.remove('wst-is-dragging');
    // commit() notes where every block is first, the dropped one included, so it glides into place.
    const target = d.target;
    const moved = drop && target ? commit((l) => moveBlock(l, d.id, target)) : false;
    dropGhost(d, moved);
    setDragId(null);
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;

  useEffect(() => {
    if (!dragId) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      finishRef.current(false);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [dragId]);

  useEffect(
    () => () => {
      if (drag.current) {
        cancelAnimationFrame(drag.current.raf);
        drag.current.ghost?.remove();
      }
      drag.current = null;
      document.documentElement.classList.remove('wst-is-dragging');
    },
    [],
  );

  const gripFor = (id: WorkstationBlock): ButtonHTMLAttributes<HTMLButtonElement> => ({
    onPointerDown: (e) => {
      if (e.button !== 0 || drag.current || !boardRef.current) return;
      swallowClick.current = false;
      const scroller = scrollParent(boardRef.current);
      drag.current = { id, pointerId: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, started: false, el: null, ghost: null, gx: 0, gy: 0, scroller, raf: 0, target: null };
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e) => {
      const d = drag.current;
      if (!d || e.pointerId !== d.pointerId) return;
      d.x = e.clientX;
      d.y = e.clientY;
      if (!d.started) {
        if (Math.hypot(d.x - d.x0, d.y - d.y0) < 6) return;
        begin(d);
      }
      follow(d);
    },
    onPointerUp: (e) => {
      if (drag.current?.pointerId === e.pointerId) finish(true);
    },
    onPointerCancel: (e) => {
      if (drag.current?.pointerId === e.pointerId) finish(false);
    },
    onLostPointerCapture: (e) => {
      if (drag.current?.pointerId === e.pointerId) finish(false);
    },
    onClick: (e) => {
      // The click that ends a drag is not a click on the handle.
      if (swallowClick.current) {
        swallowClick.current = false;
        return;
      }
      const anchor = e.currentTarget;
      setMenu((m) => (m?.id === id ? null : { id, anchor }));
    },
    onKeyDown: (e) => {
      const side = columnOf(layoutRef.current, id) === 'side';
      let change: ((l: WorkstationLayout) => WorkstationLayout) | null = null;
      if (e.key === 'ArrowUp') change = (l) => stepBlock(l, id, -1, narrow);
      else if (e.key === 'ArrowDown') change = (l) => stepBlock(l, id, 1, narrow);
      else if (!narrow && e.key === 'ArrowLeft' && !side) change = (l) => moveBlock(l, id, { column: 'side', before: null });
      else if (!narrow && e.key === 'ArrowRight' && side) change = (l) => moveBlock(l, id, { column: 'main', before: null });
      if (!change) return;
      e.preventDefault();
      setMenu(null);
      refocus.current = id;
      commit(change);
    },
  });

  // ---------- block menu ----------

  const labels: Record<WorkstationBlock, string> = {
    week: tr('This week'),
    links: tr('Quick links'),
    todos: tr('To-dos here'),
    notes: tr('Linked notes'),
  };

  const actionsFor = (id: WorkstationBlock): MenuAction[] => {
    const size = mobile ? 20 : 14;
    const run = (change: (l: WorkstationLayout) => WorkstationLayout) => () => {
      refocus.current = id;
      commit(change);
    };
    const acts: MenuAction[] = [];
    if (!sameLayout(stepBlock(layout, id, -1, narrow), layout)) acts.push({ key: 'up', icon: <ArrowUp size={size} />, label: tr('Move up'), onClick: run((l) => stepBlock(l, id, -1, narrow)) });
    if (!sameLayout(stepBlock(layout, id, 1, narrow), layout)) acts.push({ key: 'down', icon: <ArrowDown size={size} />, label: tr('Move down'), onClick: run((l) => stepBlock(l, id, 1, narrow)) });
    if (!narrow) {
      const side = columnOf(layout, id) === 'side';
      acts.push({
        key: 'column',
        icon: side ? <ArrowRightToLine size={size} /> : <ArrowLeftToLine size={size} />,
        label: tr(side ? 'Move to the right column' : 'Move to the left column'),
        onClick: run((l) => moveBlock(l, id, { column: side ? 'main' : 'side', before: null })),
      });
    }
    const folded = layout.collapsed.includes(id);
    acts.push({
      key: 'fold',
      group: 1,
      icon: folded ? <ChevronsUpDown size={size} /> : <ChevronsDownUp size={size} />,
      label: tr(folded ? 'Expand' : 'Collapse'),
      onClick: run((l) => toggleBlock(l, 'collapsed', id)),
    });
    acts.push({ key: 'hide', group: 1, icon: <EyeOff size={size} />, label: tr('Hide'), onClick: run((l) => toggleBlock(l, 'hidden', id)) });
    if (!isDefaultLayout(layout)) acts.push({ key: 'reset', group: 2, icon: <RotateCcw size={size} />, label: tr('Reset layout'), onClick: run(() => defaultLayout()) });
    return acts;
  };

  // ---------- blocks ----------

  const openDay = async (iso: string) => {
    await getOrCreateDaily(iso);
    open(`/calendar?mode=day&date=${iso}`);
  };

  // Every workstation's diary shortcut opens the day's note at a collapsible [[project]] section.
  const openDiary = async (iso = today) => {
    await flushDrafts(obj.id);
    const currentObj = (await db.objects.get(obj.id)) ?? obj;
    const currentTemplate = diaryTemplate(currentObj.content) ?? [];
    const now = new Date();
    const day = await getOrCreateDaily(iso);
    await flushDrafts(day.id);
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    let atEnd = false;
    await saveObject(day.id, (cur) => {
      const r = writeDiarySection(cur.content, currentObj, currentTemplate, hhmm);
      atEnd = r.atEnd;
      return r.doc === cur.content ? {} : { content: r.doc };
    });
    if (atEnd) openWithCaretAtEnd(day.id);
    open(`/calendar?mode=day&date=${day.dailyDate}`);
  };

  const createLinkedNote = async () => {
    const created = await createObject('page', { content: linkedNoteContent(obj.id) });
    open(objPath(created.id) + '?new=1');
  };

  const add = async () => {
    const parsed = parseQuickTaskInput(draft);
    if (!parsed.text) return;
    await createTask({ text: parsed.text, targetObjectId: obj.id, kind: 'todo', status: 'open', due: parsed.due, priority: parsed.priority });
    setDraft('');
  };

  const now = todayDate();
  const projectLabel = displayTitle(obj, tr);
  const sameWeek = (a: string, b: string) => {
    const start = (iso: string) => {
      const d = fromISODate(iso);
      d.setDate(d.getDate() - d.getDay());
      return d.toDateString();
    };
    return start(a) === start(b);
  };

  const renderBlock = (id: WorkstationBlock) => {
    const shell = {
      id,
      label: labels[id],
      collapsed: layout.collapsed.includes(id),
      dragging: dragId === id,
      menuOpen: menu?.id === id,
      grip: gripFor(id),
      onToggle: () => void commit((l) => toggleBlock(l, 'collapsed', id)),
    };
    switch (id) {
      case 'week':
        return (
          <BlockShell key={id} {...shell} icon={<CalendarDays size={16} />} title={dateLabel(now, tr, 'EEEE, MMMM d', 'M月d日 EEEE')}>
            <WeekStrip
              selected={week}
              marks={projectDays}
              onSelect={(iso) => {
                // Today or an unwritten day opens with this project's [[link]] section; existing past days open as-is.
                if (!sameWeek(iso, week)) setWeek(iso);
                else if (iso === today || (!projectDays.has(iso) && !dailyDays.has(iso))) void openDiary(iso);
                else void openDay(iso);
              }}
            />
          </BlockShell>
        );
      case 'links':
        return (
          <BlockShell key={id} {...shell} icon={<Zap size={16} />}>
            <div className="wst-links">
              <button type="button" className="wst-link" onClick={() => void openDiary(today)}>
                <CalendarDays size={16} />
                <span>{`${tr('Today’s note')} · ${projectLabel}`}</span>
                <ChevronRight size={16} className="wst-link-chev" />
              </button>
              <button type="button" className="wst-link" onClick={() => void createLinkedNote()}>
                <FilePlus2 size={16} />
                <span>{tr('New linked note')}</span>
                <ChevronRight size={16} className="wst-link-chev" />
              </button>
              <div className="wst-links-sep" role="separator" />
              <button type="button" className="wst-link" onClick={(e) => open('/todos', e)}>
                <CircleCheck size={16} />
                <span>{tr('To-do')}</span>
                {dueToday.todos > 0 && <span className="wst-badge">{dueToday.todos}</span>}
                <ChevronRight size={16} className="wst-link-chev" />
              </button>
              <button type="button" className="wst-link" onClick={(e) => open('/routines', e)}>
                <Repeat size={16} />
                <span>{tr('Routines')}</span>
                {dueToday.dueRoutines > 0 && <span className="wst-badge">{dueToday.dueRoutines}</span>}
                <ChevronRight size={16} className="wst-link-chev" />
              </button>
            </div>
          </BlockShell>
        );
      case 'todos':
        return (
          <BlockShell key={id} {...shell} icon={<CircleCheck size={16} />} count={openTasks.length}>
            <form
              className="wst-add"
              onSubmit={(e) => {
                e.preventDefault();
                void add();
              }}
            >
              <Plus size={16} className="muted" />
              <input value={draft} placeholder={tr('Add a to-do… (@tomorrow, !p1)')} aria-label={tr('Add a to-do to this note')} onChange={(e) => setDraft(e.target.value)} />
              <button type="submit" className="btn small primary" disabled={!draft.trim()}>
                {tr('Add')}
              </button>
            </form>
            {openTasks.length === 0 ? (
              <p className="empty-inline">
                <strong>{tr('Nothing to do here.')}</strong>
                <span>{tr('Add a to-do above, or write a checklist in the note below.')}</span>
              </p>
            ) : (
              <div className="wst-tasks">
                {openTasks.map((t) => (
                  <TaskRow key={t.id} task={t} showSource={t.objectId !== obj.id} showStatus={false} hideEmptyMeta />
                ))}
              </div>
            )}
            {done > 0 && <p className="muted small wst-done">{tr('{count} done', { count: done })}</p>}
          </BlockShell>
        );
      case 'notes':
        return (
          <BlockShell
            key={id}
            {...shell}
            card={false}
            icon={<Link2 size={16} />}
            count={notes.length}
            action={
              <button type="button" className="btn-ghost small" onClick={() => void createLinkedNote()}>
                <Plus size={14} /> {tr('New')}
              </button>
            }
          >
            {notes.length === 0 ? (
              <div className="empty-inline">
                <strong>{tr('No linked notes yet.')}</strong>
                <span>{tr('Create a linked note above, or type [[ in any note to connect it here.')}</span>
              </div>
            ) : (
              <div className="card-grid">
                {notes.map((n) => (
                  <ObjectCard key={n.id} obj={n} type={typeMap.get(n.typeId)} />
                ))}
              </div>
            )}
          </BlockShell>
        );
    }
  };

  const shown = visibleBlocks(layout);
  const column = (name: WorkstationColumn) => {
    const ids = visibleBlocks(layout, name);
    return (
      <div className={`wst-col wst-col-${name}`} data-wst-col={name}>
        {ids.length ? ids.map(renderBlock) : <p className="wst-col-empty">{tr('Drag a block here')}</p>}
      </div>
    );
  };

  const menuActions = menu ? actionsFor(menu.id) : [];
  const menuGroups = [...new Set(menuActions.map((a) => a.group ?? 0))].sort((a, b) => a - b);

  return (
    <>
      {layout.hidden.length > 0 && (
        <div className="wst-hidden">
          <span className="wst-hidden-label">{tr('Hidden blocks')}</span>
          {layout.hidden.map((id) => (
            <button key={id} type="button" className="chip plain wst-hidden-chip" title={tr('Show again')} onClick={() => void commit((l) => toggleBlock(l, 'hidden', id))}>
              <Eye size={14} /> {labels[id]}
            </button>
          ))}
          <button type="button" className="btn-ghost small" onClick={() => void commit(() => defaultLayout())}>
            <RotateCcw size={14} /> {tr('Reset layout')}
          </button>
        </div>
      )}
      {shown.length > 0 && (
        <div ref={boardRef} className={`wst-board${narrow ? ' is-narrow' : ''}${dragId ? ' is-dragging' : ''}`}>
          {narrow ? (
            <div className="wst-col" data-wst-col="all">
              {shown.map(renderBlock)}
            </div>
          ) : (
            <>
              {column('side')}
              {column('main')}
            </>
          )}
          <div ref={lineRef} className="block-drop-line wst-drop-line" hidden aria-hidden="true" />
        </div>
      )}
      {menu &&
        (mobile ? (
          <ActionSheet actions={menuActions} label={labels[menu.id]} onClose={() => setMenu(null)} />
        ) : (
          <Popover anchor={menu.anchor} onClose={() => setMenu(null)} className="menu wst-menu">
            <div className="menu-label">{labels[menu.id]}</div>
            {menuGroups.map((g, i) => (
              <div key={g}>
                {i > 0 && <div className="menu-sep" />}
                {menuActions
                  .filter((a) => (a.group ?? 0) === g)
                  .map((a) => (
                    <button
                      key={a.key}
                      type="button"
                      className="menu-item"
                      onClick={() => {
                        setMenu(null);
                        a.onClick();
                      }}
                    >
                      {a.icon} {a.label}
                    </button>
                  ))}
              </div>
            ))}
          </Popover>
        ))}
    </>
  );
}
