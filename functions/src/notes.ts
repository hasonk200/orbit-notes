import { createHash, randomUUID } from 'node:crypto';
import { FieldPath, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';
import type { AiNote, JSONContent, Obj, ObjType } from '../../src/db/schema';
import { assignTaskIds, docText, emptyDoc, extractTags, extractTasks, patchTaskInDoc, walk } from '../../src/lib/content';
import { dailyTitle } from '../../src/lib/dates';
import { markdownToBlocks } from '../../src/lib/markdown';
import { InsertError, insertMarkdown } from '../../src/lib/insertMarkdown';
import { appendAiNote, HANDBOOK_ID, handbookTemplate, handbookTitle, MAX_AI_NOTE_LENGTH } from '../../src/lib/aiNotes';
import { appendTask } from '../../src/lib/taskInput';
import { AI_DOC_TYPE, AI_LOG_TYPE, AI_TYPES, aiDocTitle, aiLogId, aiLogTitle, appendAiWork, spaceOf } from '../../src/lib/spaces';
import { classifyTaskKind } from '../../src/lib/tasks';
import {
  isRoutineDoneForDate, isRoutineDueOnDate, isRoutineMetaKey, last7DaysStatus, routineDateFor, routineLeadDays, routineMetaKey,
  routineStreak, sortRoutines, toggleRoutineForDate, upcomingRoutineDate, type RoutineRec,
} from '../../src/lib/routineRules';
import { objectFingerprint } from '../../src/sync/objectVersions';

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export const READ = 'orbit:read';
export const WRITE = 'orbit:write';
export type Actor = { uid: string; grantId: string; name: string; scopes: string[] };
export const account = (db: Firestore, uid: string) => db.collection('orbitAiAccounts').doc(uid);

const id = z.string().regex(/^[^/\x00-\x1f\x7f]+$/u).max(400).refine((value) => value !== '.' && value !== '..' && !/^__.*__$/.test(value));
const date = z.iso.date();
const page = z.number().int().min(1).max(50).default(20);
const text = z.string().trim().min(1).max(20000);
const markdown = z.string().trim().min(1).max(100000).describe('Markdown: # headings, - bullets, 1. numbered, - [ ] / - [x] to-dos, > quotes, ``` code, | tables |, **bold**, *italic*, `code`, [text](url). Plain lines become paragraphs.');
const title = z.string().trim().min(1).max(500);
const request = { request_id: z.uuid().describe('Unique request UUID. Reuse the same ID when retrying this exact write.') };
const target = { note_id: id };
const existing = { ...target, version: z.string().max(100).describe('Version from get_note or search results.') };
const taskKind = z.enum(['todo', 'task']);
const space = z.enum(['me', 'ai']);
const aiTodoKind = z.enum(['confirm', 'next']);
const items = z.array(z.string().trim().min(1).max(500)).max(10);
const taskFields = {
  due: date.nullable().optional(),
  priority: z.enum(['high', 'medium', 'low']).nullable().optional(),
  kind: taskKind.nullable().optional().describe('Explicitly mark as a one-off "todo" or a project "task". Omit to auto-classify.'),
};
const docStatus: Record<string, string> = { draft: 'Draft', review: 'To review' };

export const operations = {
  get_ai_context: { description: 'Start here. Reads the AI handbook (the user’s standing instructions for AI apps, and notes earlier AI sessions left for everyone) and the AI workspace: what earlier sessions left for you to do next and how many items wait for the user. Call it once at the start of a session, before reading or changing notes.', input: z.object({}), write: false },
  search_notes: { description: 'Search synced notes in your Orbit account. Use the next cursor to continue across pages.', input: z.object({
    query: z.string().max(300).default(''), type_id: id.optional(), from_date: date.optional(), to_date: date.optional(),
    space: space.optional().describe('Only notes in the user’s own space ("me") or the AI workspace ("ai"). Omit to search both.'),
    in_trash: z.boolean().default(false), limit: page, cursor: z.string().max(1000).optional(),
  }), write: false },
  get_note: { description: 'Read a note, its version, and its tasks. Use next_offset to read more text.', input: z.object({
    ...target, offset: z.number().int().min(0).max(1000000).default(0),
  }), write: false },
  list_tasks: { description: 'List the items on Orbit’s To-do and Tasks pages: every to-do and project task in the user’s notes, with its source note. Filter by kind ("todo" or "task"), AI to-do kind ("confirm": waiting for the user, "next": left for the next AI session), completion, or due date. A page can hold fewer items than the limit while there are more: keep following next_cursor until it is null.', input: z.object({
    done: z.boolean().optional(), kind: taskKind.optional(), ai_todo: aiTodoKind.optional(), due_from: date.optional(), due_to: date.optional(), limit: page, cursor: z.string().max(1000).optional(),
  }), write: false },
  list_routines: { description: 'List the user’s routines: the recurring habits on Orbit’s Routines page (every day, weekdays, once a weekend, chosen weekdays, or a day each month). Routines are not tasks and are not in notes, so list_tasks and search_notes do not show them. For each routine you get its schedule, whether it is due and done on the given day, its streak and the last 7 days. A monthly routine can have a reminder lead time: in the days before its day it is already due, and reminder gives that coming day. kind "heads_up" marks a routine that is only a reminder to see (like "the card statement is out"): it is acknowledged rather than done, and drops off after its day.', input: z.object({
    date: date.describe('The day to report on: usually today in the user’s local calendar.'),
    due_only: z.boolean().default(false).describe('Only routines due on that day.'),
    space: space.optional().describe('Only routines in the user’s own space ("me") or the AI workspace ("ai"). Omit for both.'),
  }), write: false },
  list_changes: { description: 'List recent AI changes, including undo records.', input: z.object({
    limit: page, before: z.string().max(1000).optional(),
  }), write: false },
  get_change: { description: 'Read the saved note text before a particular AI change.', input: z.object({
    change_id: z.uuid(), offset: z.number().int().min(0).max(1000000).default(0),
  }), write: false },
  create_note: { description: 'Create a note. Notes you create go to the AI workspace unless you set space to "me" because the user asked for a note of their own. Defaults to a Page. For a report, draft or scan result, use type_id "ai-doc" (an AI document): give the topic as the title and Orbit adds the date, as in "Notion scan report (2026-11-25)". Use log_ai_work to record what you did, and append_daily_note for the user’s own journal.', input: z.object({
    ...request, title, text: markdown.optional(), type_id: id.optional(),
    space: space.optional().describe('"ai" (default) for the AI workspace, "me" for the user’s own space.'),
    date: date.optional().describe('AI documents: today’s date in the user’s local calendar.'),
    status: z.enum(['draft', 'review']).optional().describe('AI documents: "draft" (default) while you work, "review" when it is ready for the user to check.'),
    related_notes: z.array(id).max(20).optional().describe('AI documents: ids of the notes this document is about.'),
  }), write: true },
  log_ai_work: { description: 'Record one piece of work in today’s AI log in the AI workspace (one log per day; Orbit creates it and lays out the entry). Call it once when you finish a task: what you did, which notes you changed, what is left for next time and what the user should check. Each open item becomes an "AI next time" to-do and each confirm item a "Waiting for you" to-do.', input: z.object({
    ...request,
    date: date.describe('Today in the user’s local calendar.'),
    time: z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/).describe('The user’s local time now, HH:MM (24-hour).'),
    title: z.string().trim().min(1).max(120).describe('A few words naming the work, e.g. "Tidy up the finance notes".'),
    done: z.string().trim().min(1).max(2000).describe('What you did, in one or two sentences.'),
    notes: z.array(id).max(20).default([]).describe('Ids of the notes you created or changed.'),
    open: items.optional().describe('What is left unfinished, one item each, for the next AI session.'),
    confirm: items.optional().describe('What the user needs to check or decide, one item each.'),
  }), write: true },
  append_daily_note: { description: 'Append Markdown text to the daily note for the given local calendar date, creating it if needed.', input: z.object({
    ...request, date, text: markdown,
  }), write: true },
  append_to_note: { description: 'Append Markdown text to the end of a note, preserving existing content. To add lines elsewhere, use update_note with insert_text.', input: z.object({
    ...request, ...target, text: markdown,
  }), write: true },
  update_note: { description: 'Change a note without touching the rest of it. Use exactly one content change: insert_text adds Markdown right after (or before) the line that contains a unique fragment, which is how to add lines in the middle of a note; replace_text swaps one unique text fragment inside a single editor text node (keeps formatting and links); replace_body rewrites the whole body from Markdown and drops links to other notes, tags, dates, supertag fields and task details that the new Markdown does not repeat. title renames the note. Every change can be undone with undo_change.', input: z.object({
    ...request, ...existing, title: title.optional(), replace_text: z.object({ from: text, to: z.string().max(20000) }).optional(),
    insert_text: z.object({
      anchor: text.describe('A fragment that appears in exactly one line (paragraph, heading, list or to-do item) of the note.'),
      text: markdown,
      position: z.enum(['after', 'before']).default('after').describe('Put the new text after (default) or before that line. Next to a list item, new list items join that list.'),
    }).optional(),
    replace_body: markdown.optional(),
  }).refine((input) => input.title !== undefined || input.replace_text !== undefined || input.insert_text !== undefined || input.replace_body !== undefined, 'Supply a title, insert_text, replace_text or replace_body.')
    .refine((input) => [input.replace_text, input.insert_text, input.replace_body].filter((v) => v !== undefined).length <= 1, 'Use only one of insert_text, replace_text or replace_body per call.'), write: true },
  add_ai_note: { description: 'Leave a short note for future AI sessions. With note_id it is added to that note’s AI notes: what you changed and why, what is still open, what to watch out for. Without note_id it goes to the AI handbook, for things that apply everywhere (the user’s preferences, habits, rules). AI notes are kept apart from the note body and folded away for the user; get_note and get_ai_context return them as ai_notes. Do not repeat what the note itself already says.', input: z.object({
    ...request, note_id: id.optional().describe('The note this is about. Omit to write in the AI handbook.'), text: z.string().trim().min(1).max(MAX_AI_NOTE_LENGTH),
  }), write: true },
  add_task: { description: 'Add a linked to-do or project task inside a source note so it appears in Orbit. Set ai_todo to make it one of the AI workspace’s to-dos: "confirm" when the user needs to check something, "next" for work you leave for the next AI session.', input: z.object({
    ...request, ...target, text: z.string().trim().min(1).max(2000), ...taskFields,
    ai_todo: aiTodoKind.optional(), date: date.optional().describe('With ai_todo: today’s date in the user’s local calendar.'),
  }), write: true },
  update_task: { description: 'Complete, reopen, reschedule, reprioritize, or change kind ("todo" / "task") of a task in its source note. Read the note for the task ID and version.', input: z.object({
    ...request, ...existing, task_id: id, done: z.boolean().optional(), ...taskFields,
  }).refine((input) => input.done !== undefined || input.due !== undefined || input.priority !== undefined || input.kind !== undefined, 'Supply a task change.'), write: true },
  complete_routine: { description: 'Check off a routine for a day, or clear that check with done: false. Use the routine id from list_routines. A weekend routine counts once per weekend and a monthly one once per month; during a monthly routine’s reminder window the check counts for its coming day. For a heads-up routine this is the user’s “Got it”. Nothing changes if the routine is already in that state. Can be undone with undo_change.', input: z.object({
    ...request, routine_id: id, date: date.describe('The day in the user’s local calendar, usually today.'),
    done: z.boolean().default(true).describe('true (default) to check it off, false to clear the check.'),
  }), write: true },
  trash_note: { description: 'Move one note to Orbit’s recoverable Trash.', input: z.object({ ...request, ...existing }), write: true },
  restore_note: { description: 'Restore one note from Orbit’s Trash.', input: z.object({ ...request, ...existing }), write: true },
  undo_change: { description: 'Undo one AI change if the note still matches the version written by that change.', input: z.object({
    ...request, change_id: z.uuid(),
  }), write: true },
} as const;

type Operation = keyof typeof operations;
type Change = {
  id: string; note_id: string; title: string; action: Operation; actor: string; created_at: number;
  before_json: string | null; resulting_version: string; request_hash: string; undone_change_id?: string; task_id?: string;
  /** Set on routine changes: before_json then holds the routine, and note_id its meta key. */
  routine_id?: string;
};
type CloudObject = { json?: string; updatedAt: number; deleted?: boolean };

function decode(noteId: string, record?: CloudObject) {
  if (!record || record.deleted) return null;
  const note: Obj = JSON.parse(record.json ?? 'null');
  if (note?.id !== noteId || note.content?.type !== 'doc') throw new ApiError(409, 'This note has an unsupported saved format.');
  return note;
}

const link = (appUrl: URL, noteId: string) => noteId.startsWith('daily-')
  ? new URL('calendar?mode=day&date=' + encodeURIComponent(noteId.slice(6)), appUrl).href
  : new URL('o/' + encodeURIComponent(noteId), appUrl).href;
const version = async (note: Obj) => `${note.updatedAt}:${await objectFingerprint(note)}`;
const normalize = (value: string) => value.normalize('NFKC').toLowerCase();
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

async function summary(note: Obj, appUrl: URL) {
  return {
    id: note.id, title: note.title, type_id: note.typeId, space: spaceOf(note), daily_date: note.dailyDate ?? null, tags: note.tags,
    updated_at: note.updatedAt, trashed: !!note.deletedAt, version: await version(note), url: link(appUrl, note.id),
  };
}

/** AI notes as the API returns them: newest last, at most the latest 30. */
function publicAiNotes(note: Obj) {
  return (note.aiNotes ?? []).slice(-30).map((n: AiNote) => ({ at: new Date(n.at).toISOString(), by: n.by === 'me' ? 'user' : n.by, text: n.text }));
}

function textPage(value: string, offset: number) {
  const end = offset + 12000;
  return { text: value.slice(offset, end), next_offset: value.length > end ? end : null };
}

function cursorEncode(stamp: number, key: string, offset = 0) {
  return Buffer.from(JSON.stringify([stamp, key, offset])).toString('base64url');
}

function cursorDecode(cursor: string) {
  try {
    return z.tuple([z.number().int().nonnegative(), id, z.number().int().nonnegative()]).parse(JSON.parse(Buffer.from(cursor, 'base64url').toString()));
  } catch {
    throw new ApiError(400, 'Invalid cursor.');
  }
}

function publicChange(change: Change, appUrl: URL) {
  const { before_json, request_hash, ...details } = change;
  if (change.routine_id) {
    const { note_id, ...routine } = details;
    // The app's history previews note text; a routine has none, so only undo is offered there.
    return { ...routine, has_previous_version: false, url: routinesLink(appUrl) };
  }
  return { ...details, has_previous_version: before_json !== null, url: link(appUrl, change.note_id) };
}

const routinesLink = (appUrl: URL) => new URL('routines', appUrl).href;
const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function routineSchedule(r: RoutineRec) {
  switch (r.cadence) {
    case 'daily': return 'Every day';
    case 'weekdays': return 'Weekdays (Mon–Fri)';
    case 'weekends': return 'Once each weekend (Sat or Sun)';
    case 'weekly': {
      const days = [...new Set(r.weekdays?.length ? r.weekdays : [1])].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
      return 'Every ' + days.map((d) => WEEKDAY_NAMES[d]).join(', ');
    }
    case 'monthly': {
      const lead = routineLeadDays(r);
      return `Monthly on day ${r.monthDay ?? 1}` + (lead ? `, reminder ${lead} day${lead === 1 ? '' : 's'} before` : '');
    }
  }
}

function decodeRoutine(key: string, record?: CloudObject): RoutineRec | null {
  if (!record || record.deleted || !record.json) return null;
  const routine = JSON.parse(record.json) as RoutineRec;
  if (!routine?.id || routineMetaKey(routine.id) !== key || !routine.title) return null;
  return routine;
}

function publicRoutine(r: RoutineRec, day: string) {
  return {
    id: r.id, title: r.title, kind: r.notice ? 'heads_up' : 'to_do', note: r.note ?? null, icon: r.icon ?? null, schedule: routineSchedule(r), cadence: r.cadence,
    weekdays: r.cadence === 'weekly' ? r.weekdays ?? [1] : null, month_day: r.cadence === 'monthly' ? r.monthDay ?? 1 : null,
    time_of_day: r.timeSlot ?? 'anytime', space: r.space === 'ai' ? 'ai' : 'me',
    remind_days_before: routineLeadDays(r) || null, reminder: upcomingRoutineDate(r, day) ? { due_date: upcomingRoutineDate(r, day) } : null,
    due: isRoutineDueOnDate(r, day, day), done: isRoutineDoneForDate(r, routineDateFor(r, day)), streak: routineStreak(r, day),
    last_7_days: last7DaysStatus(r, day).map(({ iso, state }) => ({ date: iso, state })),
    version: String(r.updatedAt),
  };
}

function appendText(content: JSONContent, body: string): JSONContent {
  const added = markdownToBlocks(body);
  const blocks = content.content ?? [];
  const empty = blocks.length === 1 && blocks[0].type === 'paragraph' && !blocks[0].content?.length;
  return assignTaskIds({ ...content, content: [...(empty ? [] : blocks), ...added] });
}

function replaceBody(content: JSONContent, body: string): JSONContent {
  const blocks = markdownToBlocks(body);
  return assignTaskIds({ ...content, content: blocks.length ? blocks : [{ type: 'paragraph' }] });
}

function replaceText(content: JSONContent, from: string, to: string) {
  const next = structuredClone(content);
  const matches: { parent: JSONContent; node: JSONContent; index: number }[] = [];
  walk(next, (node, parent) => {
    if (node.type !== 'text' || !node.text || !parent) return;
    let offset = node.text.indexOf(from);
    while (offset !== -1) {
      matches.push({ parent, node, index: offset });
      offset = node.text.indexOf(from, offset + 1);
    }
  });
  if (matches.length !== 1) throw new ApiError(409, 'The text must occur exactly once inside one editor text node.');
  const { parent, node, index } = matches[0];
  const updated = node.text!.slice(0, index) + to + node.text!.slice(index + from.length);
  if (updated.includes('\n') || updated.includes('\r')) throw new ApiError(400, 'To add new lines, use update_note with insert_text (or append_to_note for the end of the note).');
  if (updated) node.text = updated;
  else parent.content = parent.content!.filter((child) => child !== node);
  return next;
}

function insertText(content: JSONContent, anchor: string, body: string, position: 'after' | 'before') {
  try {
    return assignTaskIds(insertMarkdown(content, anchor, body, position));
  } catch (error) {
    if (!(error instanceof InsertError)) throw error;
    if (error.reason === 'not-found') throw new ApiError(409, 'No line in the note contains the anchor text. Read the note again and copy a fragment from the line you mean.');
    if (error.reason === 'ambiguous') throw new ApiError(409, 'The anchor text appears in more than one line. Use a longer fragment that appears in only one line.');
    throw new ApiError(400, 'There is no text to insert.');
  }
}

function makeNote(noteId: string, typeId: string, noteTitle: string, now: number, dailyDate: string | null, template?: JSONContent | null, inAi = false): Obj {
  return {
    id: noteId, typeId, title: noteTitle, icon: null, cover: null, props: {},
    content: template ? assignTaskIds(template, true) : emptyDoc(), tags: [], createdAt: now, updatedAt: now,
    dailyDate, deletedAt: null, ...(inAi ? { space: 'ai' as const } : {}),
  };
}

const utcToday = () => new Date().toISOString().slice(0, 10);
const shiftDay = (iso: string, days: number) => new Date(Date.parse(iso + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
/** How far back get_ai_context looks through AI logs for open to-dos. */
const AI_CONTEXT_DAYS = 60;

export function createNotesService(db: Firestore, appUrl: URL) {
  async function invoke(name: string, raw: unknown, actor: Actor) {
    if (!Object.hasOwn(operations, name)) throw new ApiError(404, 'Unknown operation.');
    const operation = name as Operation;
    const definition = operations[operation];
    if (!actor.scopes.includes(definition.write ? WRITE : READ)) throw new ApiError(403, 'This connection does not have permission for this operation.');
    const validation = definition.input.safeParse(raw);
    if (!validation.success) throw new ApiError(400, validation.error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; '));
    const notes = db.collection('users').doc(actor.uid).collection('objects');
    const changes = account(db, actor.uid).collection('changes');

    async function resolveLinkedTypes(linkIds: string[], cache: Map<string, string | null>) {
      const missing = linkIds.filter((lid) => !cache.has(lid));
      if (missing.length) {
        const snaps = await db.getAll(...missing.map((lid) => notes.doc(lid)));
        for (const snap of snaps) {
          let decoded: Obj | null = null;
          try { decoded = decode(snap.id, snap.data() as CloudObject | undefined); } catch { decoded = null; }
          cache.set(snap.id, decoded?.typeId ?? null);
        }
      }
      return linkIds.map((lid) => cache.get(lid));
    }

    switch (operation) {
      case 'get_ai_context': {
        // Recent AI logs, newest first (one day past UTC today, so every time zone's "today" is covered).
        const end = shiftDay(utcToday(), 1);
        const logRefs = Array.from({ length: AI_CONTEXT_DAYS + 1 }, (_, i) => notes.doc(aiLogId(shiftDay(end, -i))));
        const [handbookSnap, ...logSnaps] = await db.getAll(notes.doc(HANDBOOK_ID), ...logRefs);
        const handbook = decode(HANDBOOK_ID, handbookSnap.data() as CloudObject | undefined);
        const nextTime = [];
        let waiting = 0;
        const recentLogs = [];
        for (const snap of logSnaps) {
          let log: Obj | null;
          try { log = decode(snap.id, snap.data() as CloudObject | undefined); } catch { continue; }
          if (!log || log.deletedAt) continue;
          if (recentLogs.length < 7) recentLogs.push({ id: log.id, date: log.dailyDate, url: link(appUrl, log.id) });
          for (const t of extractTasks(log.content, (key) => `[[${key}]]`)) {
            if (!t.aiTodo || t.done || !t.text) continue;
            if (t.aiTodo.kind === 'confirm') waiting++;
            else nextTime.push({ task_id: t.id, text: t.text, since: t.aiTodo.at, note_id: log.id, related_notes: t.aiTodo.notes ?? [] });
          }
        }
        const usage = [
          'Notes you create go to the AI workspace. Changes to the user’s own notes stay in their space.',
          'When you finish a piece of work, record it once with log_ai_work. Put reports, drafts and scan results in AI documents (create_note with type_id "ai-doc"); do not scatter other notes.',
          'Items in next_time were left for you by earlier sessions: pick them up, and complete them with update_task when done.',
          'Orbit’s To-do and Tasks pages come from to-dos inside notes: read them with list_tasks. The Routines page (recurring habits) is separate: read it with list_routines and check routines off with complete_routine.',
          'Use add_ai_note with a note_id after changing a note, to say what you did and why. Use it without note_id for things every AI app should know. The user can read and edit all of this in Orbit.',
        ].join(' ');
        const ai_workspace = { next_time: nextTime.slice(0, 30), waiting_for_user: waiting, recent_logs: recentLogs };
        if (!handbook || handbook.deletedAt) return { handbook: null, ai_workspace, usage: 'There is no AI handbook yet. ' + usage };
        return { handbook: { ...await summary(handbook, appUrl), ai_notes: publicAiNotes(handbook), ...textPage(docText(handbook.content, (key) => `[[${key}]]`), 0) }, ai_workspace, usage };
      }
      case 'get_note': {
        const input = operations.get_note.input.parse(validation.data);
        const note = decode(input.note_id, (await notes.doc(input.note_id).get()).data() as CloudObject | undefined);
        if (!note) throw new ApiError(404, 'Note not found.');
        const rawTasks = extractTasks(note.content, (key) => `[[${key}]]`).slice(0, 100);
        const typeCache = new Map<string, string | null>([[note.id, note.typeId]]);
        const allLinkIds = [...new Set(rawTasks.flatMap((t) => (t.explicitKind ? [] : t.linkIds)))];
        if (allLinkIds.length) await resolveLinkedTypes(allLinkIds, typeCache);
        const tasks = rawTasks.map((t) => ({
          ...t,
          kind: classifyTaskKind({
            explicitKind: t.explicitKind,
            status: t.status,
            contextId: t.contextId,
            sourceTypeId: note.typeId,
            linkedTypes: t.linkIds.map((lid) => typeCache.get(lid)),
          }),
        }));
        return { ...await summary(note, appUrl), ai_notes: publicAiNotes(note), ...textPage(docText(note.content, (key) => `[[${key}]]`), input.offset), tasks };
      }
      case 'search_notes': {
        const input = operations.search_notes.input.parse(validation.data);
        if (input.from_date && input.to_date && input.from_date > input.to_date) throw new ApiError(400, 'The start date must precede the end date.');
        let query = notes.orderBy('updatedAt', 'desc').orderBy(FieldPath.documentId(), 'desc');
        if (input.cursor) {
          const [stamp, key] = cursorDecode(input.cursor);
          query = query.startAfter(stamp, key);
        }
        const scanLimit = 40;
        const batch = await query.limit(scanLimit).get();
        const terms = normalize(input.query).trim().split(/\s+/u).filter(Boolean);
        const matches = [];
        let consumed = 0;
        for (const item of batch.docs) {
          consumed += 1;
          let note: Obj | null;
          try { note = decode(item.id, item.data() as CloudObject); } catch { continue; }
          if (!note || !!note.deletedAt !== input.in_trash || (input.type_id && input.type_id !== note.typeId)) continue;
          if (input.space && spaceOf(note) !== input.space) continue;
          const day = note.dailyDate ?? new Date(note.updatedAt).toISOString().slice(0, 10);
          if ((input.from_date && day < input.from_date) || (input.to_date && day > input.to_date)) continue;
          const body = docText(note.content);
          const haystack = normalize([note.title, body, ...note.tags].join('\n'));
          if (!terms.every((term) => haystack.includes(term))) continue;
          matches.push({ ...await summary(note, appUrl), preview: body.slice(0, 500) });
          if (matches.length === input.limit) break;
        }
        const last = batch.docs[consumed - 1];
        const more = consumed < batch.size || batch.size === scanLimit;
        return { notes: matches, next_cursor: more && last ? cursorEncode(last.get('updatedAt'), last.id) : null };
      }
      case 'list_tasks': {
        const input = operations.list_tasks.input.parse(validation.data);
        if (input.due_from && input.due_to && input.due_from > input.due_to) throw new ApiError(400, 'The start date must precede the end date.');
        // Where to resume: [updatedAt, note id, task index within that note (0 = start after the note)].
        let resume = input.cursor ? cursorDecode(input.cursor) : null;
        const typeCache = new Map<string, string | null>();
        const results = [];
        // Look through up to 200 notes per call, so a run of notes without tasks does not come back as an empty page.
        for (let round = 0; round < 5; round++) {
          let query = notes.orderBy('updatedAt', 'desc').orderBy(FieldPath.documentId(), 'desc');
          if (resume) query = resume[2] ? query.startAt(resume[0], resume[1]) : query.startAfter(resume[0], resume[1]);
          const batch = await query.limit(40).get();
          for (const [index, row] of batch.docs.entries()) {
            let note: Obj | null;
            try { note = decode(row.id, row.data() as CloudObject); } catch { continue; }
            if (!note || note.deletedAt || note.syncConflictOf) continue;
            typeCache.set(note.id, note.typeId);
            const tasks = extractTasks(note.content);
            const offset = resume && row.id === resume[1] && row.get('updatedAt') === resume[0] ? resume[2] : 0;
            const neededLinks = [...new Set(tasks.slice(offset).flatMap((t) => (t.explicitKind ? [] : t.linkIds)))];
            if (neededLinks.length) await resolveLinkedTypes(neededLinks, typeCache);
            let noteVersion: string | undefined;
            for (let i = offset; i < tasks.length; i++) {
              const item = tasks[i];
              if (!item.text || (input.done !== undefined && item.done !== input.done)) continue;
              if ((input.due_from && (!item.due || item.due < input.due_from)) ||
                  (input.due_to && (!item.due || item.due > input.due_to))) continue;
              const kind = classifyTaskKind({
                explicitKind: item.explicitKind,
                status: item.status,
                contextId: item.contextId,
                sourceTypeId: note.typeId,
                linkedTypes: item.linkIds.map((lid) => typeCache.get(lid)),
              });
              if (input.kind !== undefined && kind !== input.kind) continue;
              if (input.ai_todo !== undefined && item.aiTodo?.kind !== input.ai_todo) continue;
              noteVersion ??= await version(note);
              results.push({ ...item, kind, note_id: note.id, note_title: note.title, note_version: noteVersion, url: link(appUrl, note.id) });
              if (results.length === input.limit) {
                const withinNote = i + 1 < tasks.length;
                const more = withinNote || index + 1 < batch.size || batch.size === 40;
                return { tasks: results, next_cursor: more ? cursorEncode(row.get('updatedAt'), row.id, withinNote ? i + 1 : 0) : null };
              }
            }
          }
          const last = batch.docs.at(-1);
          if (batch.size < 40 || !last) return { tasks: results, next_cursor: null };
          resume = [last.get('updatedAt'), last.id, 0];
        }
        return { tasks: results, next_cursor: cursorEncode(resume![0], resume![1]) };
      }
      case 'list_routines': {
        const input = operations.list_routines.input.parse(validation.data);
        const rows = await db.collection('users').doc(actor.uid).collection('meta').get();
        const routines = sortRoutines(rows.docs.flatMap((row) => {
          if (!isRoutineMetaKey(row.id)) return [];
          try {
            const routine = decodeRoutine(row.id, row.data() as CloudObject);
            return routine ? [routine] : [];
          } catch { return []; }
        }));
        const listed = routines
          .filter((r) => !input.space || (r.space === 'ai' ? 'ai' : 'me') === input.space)
          .map((r) => publicRoutine(r, input.date))
          .filter((r) => !input.due_only || r.due);
        return { date: input.date, routines: listed, url: routinesLink(appUrl) };
      }
      case 'list_changes': {
        const input = operations.list_changes.input.parse(validation.data);
        let query = changes.orderBy('created_at', 'desc').orderBy(FieldPath.documentId(), 'desc');
        if (input.before) {
          const [stamp, key] = cursorDecode(input.before);
          query = query.startAfter(stamp, key);
        }
        const batch = await query.limit(input.limit + 1).get();
        const entries = batch.docs.slice(0, input.limit).map((entry) => entry.data() as Change);
        const last = entries.at(-1);
        return {
          changes: entries.map((entry) => publicChange(entry, appUrl)),
          next_cursor: batch.size > input.limit && last ? cursorEncode(last.created_at, last.id) : null,
        };
      }
      case 'get_change': {
        const input = operations.get_change.input.parse(validation.data);
        const change = (await changes.doc(input.change_id).get()).data() as Change | undefined;
        if (!change) throw new ApiError(404, 'Change not found.');
        if (change.routine_id) {
          const previous = change.before_json ? JSON.parse(change.before_json) as RoutineRec : null;
          return { ...publicChange(change, appUrl), before: previous ? {
            title: previous.title, done_dates: Object.keys(previous.completions ?? {}).sort().slice(-31),
          } : null };
        }
        const previous = change.before_json ? JSON.parse(change.before_json) as Obj : null;
        return { ...publicChange(change, appUrl), before: previous ? {
          title: previous.title, trashed: !!previous.deletedAt, ...textPage(docText(previous.content, (key) => `[[${key}]]`), input.offset),
        } : null };
      }
    }

    const input = validation.data as { request_id: string };
    const changeRef = changes.doc(input.request_id);
    const requestHash = hash(JSON.stringify([operation, validation.data, actor.grantId]));

    async function checkGrant(tx: Transaction) {
      if (actor.grantId === 'orbit-owner') return;
      const grantRef = account(db, actor.uid).collection('grants').doc(actor.grantId);
      const grant = (await tx.get(grantRef)).data();
      if (!grant || grant.revokedAt || grant.expiresAt <= Date.now()) throw new ApiError(401, 'This connection has expired or was revoked.');
    }

    // Routines live in the meta collection, not in notes, so they have their own write path.
    const undoTarget = operation === 'undo_change'
      ? (await changes.doc((validation.data as { change_id: string }).change_id).get()).data() as Change | undefined : undefined;
    if (operation === 'complete_routine' || undoTarget?.routine_id) {
      const metaCollection = db.collection('users').doc(actor.uid).collection('meta');
      const result = await db.runTransaction(async (tx) => {
        await checkGrant(tx);
        const existingChange = (await tx.get(changeRef)).data() as Change | undefined;
        let undone: Change | undefined;
        if (operation === 'undo_change') {
          undone = (await tx.get(changes.doc(undoTarget!.id))).data() as Change | undefined;
          if (!undone?.routine_id) throw new ApiError(404, 'Change not found.');
        }
        const routineId = undone?.routine_id ?? (validation.data as { routine_id: string }).routine_id;
        const routineRef = metaCollection.doc(routineMetaKey(routineId));
        const before = decodeRoutine(routineRef.id, (await tx.get(routineRef)).data() as CloudObject | undefined);
        if (existingChange) {
          if (existingChange.request_hash !== requestHash) throw new ApiError(409, 'This request ID was already used for a different operation.');
          return { record: existingChange, routine: before };
        }
        if (!before) throw new ApiError(404, 'Routine not found. Use list_routines for the ids.');
        const now = Math.max(Date.now(), before.updatedAt + 1);
        let after: RoutineRec;
        if (undone) {
          if (String(before.updatedAt) !== undone.resulting_version) throw new ApiError(409, 'The routine has changed since that change. Check it in Orbit instead.');
          after = { ...JSON.parse(undone.before_json!) as RoutineRec, updatedAt: now };
        } else {
          const args = operations.complete_routine.input.parse(validation.data);
          const countsFor = routineDateFor(before, args.date);
          if (isRoutineDoneForDate(before, countsFor) === args.done) return { record: null, routine: before };
          after = toggleRoutineForDate(before, countsFor, now);
        }
        const record: Change = {
          id: input.request_id, note_id: routineRef.id, routine_id: routineId, title: after.title, action: operation, actor: actor.name,
          created_at: now, before_json: JSON.stringify(before), resulting_version: String(now), request_hash: requestHash,
          ...(undone ? { undone_change_id: undone.id } : {}),
        };
        tx.set(routineRef, { json: JSON.stringify(after), updatedAt: now, deleted: false });
        tx.create(changeRef, record);
        return { record, routine: after };
      });
      const day = operation === 'complete_routine' ? (validation.data as { date: string }).date : null;
      const routine = result.routine && day ? publicRoutine(result.routine, day) : null;
      if (!result.record) return { changed: false, routine, url: routinesLink(appUrl) };
      return { ...publicChange(result.record, appUrl), changed: true, routine };
    }

    const newNoteId = randomUUID();
    const newTaskId = randomUUID();
    const mutation = await db.runTransaction(async (tx) => {
      await checkGrant(tx);
      const existingChange = (await tx.get(changeRef)).data() as Change | undefined;
      if (existingChange) {
        if (existingChange.request_hash !== requestHash) throw new ApiError(409, 'This request ID was already used for a different operation.');
        return existingChange;
      }

      const args = validation.data as { note_id?: string; date?: string; change_id?: string; version?: string };
      let undone: Change | undefined;
      if (operation === 'undo_change') {
        undone = (await tx.get(changes.doc(args.change_id!))).data() as Change | undefined;
        if (!undone) throw new ApiError(404, 'Change not found.');
      }
      const noteId = undone?.note_id ?? args.note_id
        ?? (operation === 'add_ai_note' ? HANDBOOK_ID
          : operation === 'log_ai_work' ? aiLogId(args.date!)
          : operation === 'append_daily_note' ? 'daily-' + args.date : newNoteId);
      const noteRef = notes.doc(noteId);
      const snapshot = await tx.get(noteRef);
      const before = decode(noteId, snapshot.data() as CloudObject | undefined);
      const startsHandbook = operation === 'add_ai_note' && noteId === HANDBOOK_ID;
      const startsDay = operation === 'append_daily_note' || operation === 'log_ai_work';
      if (!before && operation !== 'create_note' && !startsDay && !startsHandbook) throw new ApiError(404, 'Note not found.');
      if (snapshot.exists && !before && startsDay) throw new ApiError(409, 'This day has a permanently deleted note. Open the day in Orbit first.');
      // Notes a write links to must exist, so the log and AI documents never point at nothing.
      const linked = operation === 'log_ai_work' ? (validation.data as { notes: string[] }).notes
        : operation === 'create_note' ? (validation.data as { related_notes?: string[] }).related_notes ?? [] : [];
      if (linked.length) {
        const unique = [...new Set(linked)];
        const found = await tx.getAll(...unique.map((nid) => notes.doc(nid)));
        const missing = unique.filter((_, i) => {
          try { return !decode(unique[i], found[i].data() as CloudObject | undefined); } catch { return true; }
        });
        if (missing.length) throw new ApiError(404, 'These notes were not found: ' + missing.join(', ') + '.');
      }
      if (before?.syncConflictOf) throw new ApiError(409, 'Resolve this sync conflict in Orbit before making AI changes to it.');
      const expected = undone?.resulting_version ?? args.version;
      if (expected && (!before || await version(before) !== expected)) throw new ApiError(409, 'The note has changed. Read its latest version before editing, or review the change in Orbit.');
      if (before?.deletedAt && operation !== 'restore_note' && operation !== 'undo_change') throw new ApiError(409, 'Restore this note from Trash before editing it.');

      const now = Math.max(Date.now(), (before?.updatedAt ?? 0) + 1);
      let after: Obj;
      let taskId: string | undefined;
      switch (operation) {
        case 'create_note': {
          const args = operations.create_note.input.parse(validation.data);
          const typeId = args.type_id ?? 'page';
          if (typeId === 'daily') throw new ApiError(400, 'Use append_daily_note to create a daily note.');
          if (typeId === AI_LOG_TYPE) throw new ApiError(400, 'Use log_ai_work to write in the AI log.');
          const typeRecord = (await tx.get(db.collection('users').doc(actor.uid).collection('types').doc(typeId))).data();
          // The AI workspace's own types are built in, so they work before the app has synced them.
          const type = typeRecord && !typeRecord.deleted && typeRecord.json ? JSON.parse(typeRecord.json) as ObjType : AI_TYPES.find((t) => t.id === typeId) ?? null;
          if (!type && typeId !== 'page') throw new ApiError(404, 'This note type has not synced to Orbit.');
          const inAi = (args.space ?? 'ai') === 'ai';
          if (typeId === AI_DOC_TYPE) {
            if (!inAi) throw new ApiError(400, 'AI documents live in the AI workspace. Move one to the user’s space in Orbit once it is adopted.');
            const day = args.date ?? utcToday();
            after = makeNote(noteId, typeId, aiDocTitle(args.title, day), now, null, type?.defaultTemplate, true);
            after.props = { source: actor.name, date: day, status: docStatus[args.status ?? 'draft'], related: [...new Set(args.related_notes ?? [])] };
          } else {
            if (args.status || args.related_notes?.length) throw new ApiError(400, 'status and related_notes are for AI documents (type_id "ai-doc").');
            after = makeNote(noteId, typeId, args.title, now, null, type?.defaultTemplate, inAi);
          }
          if (args.text) after.content = appendText(after.content, args.text);
          break;
        }
        case 'log_ai_work': {
          const args = operations.log_ai_work.input.parse(validation.data);
          const log = before ?? makeNote(noteId, AI_LOG_TYPE, aiLogTitle(args.date), now, args.date, null, true);
          const [h, m] = args.time.split(':');
          after = { ...log, content: assignTaskIds(appendAiWork(log.content, {
            time: `${h.padStart(2, '0')}:${m}`, by: actor.name, title: args.title, done: args.done, date: args.date,
            notes: args.notes, open: args.open, confirm: args.confirm,
          }, randomUUID)) };
          break;
        }
        case 'append_daily_note': {
          const args = operations.append_daily_note.input.parse(validation.data);
          const note = before ?? makeNote(noteId, 'daily', dailyTitle(args.date), now, args.date);
          after = { ...note, content: appendText(note.content, args.text) };
          break;
        }
        case 'append_to_note': {
          const args = operations.append_to_note.input.parse(validation.data);
          after = { ...before!, content: appendText(before!.content, args.text) };
          break;
        }
        case 'update_note': {
          const args = operations.update_note.input.parse(validation.data);
          const replacement = args.replace_text;
          after = { ...before!, title: args.title ?? before!.title,
            content: replacement ? replaceText(before!.content, replacement.from, replacement.to)
              : args.insert_text ? insertText(before!.content, args.insert_text.anchor, args.insert_text.text, args.insert_text.position)
              : args.replace_body !== undefined ? replaceBody(before!.content, args.replace_body) : before!.content };
          break;
        }
        case 'add_ai_note': {
          const args = operations.add_ai_note.input.parse(validation.data);
          let note = before;
          if (!note) {
            // The first handbook note also starts the handbook itself.
            note = makeNote(HANDBOOK_ID, 'page', handbookTitle(), now, null);
            note.content = { type: 'doc', content: markdownToBlocks(handbookTemplate()) };
          }
          after = { ...note, aiNotes: appendAiNote(note.aiNotes, { id: input.request_id, at: now, by: actor.name, text: args.text }) };
          break;
        }
        case 'add_task': {
          const args = operations.add_task.input.parse(validation.data);
          taskId = newTaskId;
          after = {
            ...before!,
            content: appendTask(before!.content, taskId, args.text, args.due ?? null, args.priority ?? null, {
              kind: args.kind ?? (args.ai_todo ? 'todo' : null),
              ...(args.ai_todo ? { aiTodo: { kind: args.ai_todo, at: args.date ?? before!.dailyDate ?? utcToday() } } : {}),
            }),
          };
          break;
        }
        case 'update_task': {
          const args = operations.update_task.input.parse(validation.data);
          taskId = args.task_id;
          const content = patchTaskInDoc(before!.content, taskId, {
            ...(args.done !== undefined ? { checked: args.done } : {}),
            ...(args.due !== undefined ? { due: args.due } : {}),
            ...(args.priority !== undefined ? { priority: args.priority } : {}),
            ...(args.kind !== undefined ? { kind: args.kind } : {}),
          });
          if (!content) throw new ApiError(404, 'Task not found in this note.');
          after = { ...before!, content };
          break;
        }
        case 'trash_note':
          after = { ...before!, deletedAt: now };
          break;
        case 'restore_note':
          if (!before!.deletedAt) throw new ApiError(409, 'This note is already active.');
          after = { ...before!, deletedAt: null };
          break;
        case 'undo_change':
          after = undone!.before_json ? JSON.parse(undone!.before_json) as Obj : { ...before!, deletedAt: now };
          break;
      }
      after.updatedAt = now;
      after.tags = extractTags(after.content);
      const json = JSON.stringify(after);
      const beforeJson = before ? JSON.stringify(before) : null;
      if (Buffer.byteLength(json) > 850_000 || (beforeJson && Buffer.byteLength(beforeJson) > 850_000)) {
        throw new ApiError(413, 'This note is too large to edit and keep a recoverable copy.');
      }
      const record: Change = {
        id: input.request_id, note_id: noteId, title: after.title, action: operation, actor: actor.name, created_at: now,
        before_json: beforeJson, resulting_version: await version(after), request_hash: requestHash,
        ...(undone ? { undone_change_id: undone.id } : {}), ...(taskId ? { task_id: taskId } : {}),
      };
      tx.set(noteRef, { json, updatedAt: now, deleted: false });
      tx.create(changeRef, record);
      return record;
    });
    return publicChange(mutation, appUrl);
  }
  return { invoke };
}
