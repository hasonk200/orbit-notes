import { createTask } from '../db/indexers';
import type { Space, TaskPriority } from '../db/schema';
import { dateLabel, fromISODate, shortDate, todayISO } from '../lib/dates';
import type { Translate } from '../lib/i18n';
import { parseQuickTaskInput } from '../lib/tasks';
import { showToast } from './Toast';

/**
 * Add a to-do typed in a quick-add box ("Pay rent @tomorrow !p1") to today's note,
 * then say where it went ("Added to the Dec 10 diary · Due Tomorrow") with a button to open that note.
 * Returns the to-do's due date, or undefined when nothing was added.
 */
export async function addQuickTodo(
  raw: string,
  opts: {
    tr: Translate;
    space: Space;
    open: (path: string) => void;
    /** Used when the text has no @date. */
    defaultDue?: string | null;
    /** Used when the text has no !priority. */
    priority?: TaskPriority | null;
  },
): Promise<{ due: string | null } | undefined> {
  const parsed = parseQuickTaskInput(raw);
  if (!parsed.text) return undefined;
  const due = parsed.due ?? opts.defaultDue ?? null;
  const day = todayISO();
  const id = await createTask({
    text: parsed.text,
    targetObjectId: '__today',
    kind: 'todo',
    status: 'open',
    due,
    priority: parsed.priority ?? opts.priority ?? null,
  });
  if (!id) return undefined;

  const { tr } = opts;
  const date = dateLabel(fromISODate(day), tr, 'MMM d', 'M月d日');
  const where = tr(opts.space === 'ai' ? 'Added to the {date} AI log' : 'Added to the {date} diary', { date });
  showToast({
    message: due ? `${where} · ${tr('Due {date}', { date: shortDate(due, tr) })}` : where,
    action: { label: tr('Open'), run: () => opts.open(`/calendar?mode=day&date=${day}`) },
  });
  return { due };
}
