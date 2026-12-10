import { useMemo, useState } from 'react';
import { CalendarDays, ChevronRight, CircleCheck, ImagePlus, Link2, Plus, Quote, Repeat, X } from 'lucide-react';
import type { Obj } from '../db/schema';
import { createTask, getOrCreateDaily, saveObject } from '../db/indexers';
import { dateLabel, fromISODate, todayISO } from '../lib/dates';
import { isRoutineDoneForDate, isRoutineDueOnDate, routineDateFor } from '../lib/routines';
import { classifyTaskKind, parseQuickTaskInput } from '../lib/tasks';
import { cleanQuote, MAX_WORKSTATION_QUOTE, workstationNotes, workstationTasks } from '../lib/workstation';
import { useData, useObjMap, useSpaceRoutines, useTypeMap } from '../store/dataStore';
import { useOpen } from '../store/pane';
import { useT } from '../store/uiStore';
import { WeekStrip } from '../mobile/WeekStrip';
import { ObjectCard } from './ObjectCard';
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
    if (next !== quote) void saveObject(obj.id, { workstation: { ...obj.workstation, quote: next } });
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

/** The dashboard part of a workstation: this week, today's counts, the note's to-dos and the notes it links to. */
export function WorkstationBoard({ obj }: { obj: Obj }) {
  const tr = useT();
  const open = useOpen();
  const tasks = useData((s) => s.tasks);
  const links = useData((s) => s.links);
  const objects = useData((s) => s.objects);
  const routines = useSpaceRoutines();
  const objMap = useObjMap();
  const typeMap = useTypeMap();
  const today = todayISO();
  const [week, setWeek] = useState(today);
  const [draft, setDraft] = useState('');

  const { open: openTasks, done } = useMemo(() => workstationTasks(obj.id, tasks, objMap), [obj.id, tasks, objMap]);
  const notes = useMemo(() => workstationNotes(obj.id, links, objMap), [obj.id, links, objMap]);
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

  const openDay = async (iso: string) => {
    await getOrCreateDaily(iso);
    open(`/calendar?mode=day&date=${iso}`);
  };

  const add = async () => {
    const parsed = parseQuickTaskInput(draft);
    if (!parsed.text) return;
    await createTask({ text: parsed.text, targetObjectId: obj.id, kind: 'todo', status: 'open', due: parsed.due, priority: parsed.priority });
    setDraft('');
  };

  const now = new Date();
  const sameWeek = (a: string, b: string) => {
    const start = (iso: string) => {
      const d = fromISODate(iso);
      d.setDate(d.getDate() - d.getDay());
      return d.toDateString();
    };
    return start(a) === start(b);
  };

  return (
    <div className="wst-board">
      <aside className="wst-side">
        <section className="wst-card">
          <header className="wst-card-head">
            <CalendarDays size={16} />
            <h4>{dateLabel(now, tr, 'EEEE, MMMM d', 'M月d日 EEEE')}</h4>
          </header>
          <WeekStrip
            selected={week}
            marks={dailyDays}
            onSelect={(iso) => {
              // A tap inside the week opens that day; a swipe moves to another week.
              if (sameWeek(iso, week)) void openDay(iso);
              else setWeek(iso);
            }}
          />
        </section>
        <section className="wst-card wst-links">
          <button type="button" className="wst-link" onClick={() => void openDay(today)}>
            <CalendarDays size={16} />
            <span>{tr('Today’s note')}</span>
            <ChevronRight size={16} className="wst-link-chev" />
          </button>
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
        </section>
      </aside>

      <div className="wst-main">
        <section className="wst-card">
          <header className="wst-card-head">
            <CircleCheck size={16} />
            <h4>{tr('To-dos here')}</h4>
            <span className="wst-count">{openTasks.length}</span>
          </header>
          <form
            className="wst-add"
            onSubmit={(e) => {
              e.preventDefault();
              void add();
            }}
          >
            <Plus size={16} className="muted" />
            <input
              value={draft}
              placeholder={tr('Add a to-do… (@tomorrow, !p1)')}
              aria-label={tr('Add a to-do to this note')}
              onChange={(e) => setDraft(e.target.value)}
            />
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
        </section>

        <section className="wst-notes">
          <header className="wst-section-head">
            <Link2 size={16} />
            <h4>{tr('Linked notes')}</h4>
            <span className="wst-count">{notes.length}</span>
          </header>
          {notes.length === 0 ? (
            <p className="empty-inline">
              <strong>{tr('No linked notes yet.')}</strong>
              <span>{tr('Type [[ in the note below to link a project or page; it shows up here as a card.')}</span>
            </p>
          ) : (
            <div className="card-grid">
              {notes.map((n) => (
                <ObjectCard key={n.id} obj={n} type={typeMap.get(n.typeId)} />
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
