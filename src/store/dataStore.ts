import { create } from 'zustand';
import { liveQuery } from 'dexie';
import { useMemo } from 'react';
import { db, type CollectionRec, type LinkRec, type Obj, type ObjType, type TaskRec } from '../db/schema';
import { dailyTitle } from '../lib/dates';
import { translators } from '../lib/i18n';
import { AI_LOG_TYPE, aiLogTitle, objectsInSpace, spaceOf, tasksInSpace, typesForSpace } from '../lib/spaces';
import { ROUTINE_KEY_PREFIX, sortRoutines, type RoutineRec } from '../lib/routines';
import { useUI } from './uiStore';

interface DataState {
  ready: boolean;
  objects: Obj[];
  types: ObjType[];
  collections: CollectionRec[];
  tasks: TaskRec[];
  links: LinkRec[];
  routines: RoutineRec[];
  pinned: string[];
  lastBackupAt: number | null;
}

/** One shared live query over the whole (personal-sized) database. Every component selects from it. */
export const useData = create<DataState>(() => ({
  ready: false,
  objects: [],
  types: [],
  collections: [],
  tasks: [],
  links: [],
  routines: [],
  pinned: [],
  lastBackupAt: null,
}));

let readSequence = 0;
let publishedSequence = 0;

async function readDataSnapshot() {
  const sequence = ++readSequence;
  const [objects, types, collections, tasks, links, routineRows, pinned, lastBackupAt] = await db.transaction(
    'r', [db.objects, db.types, db.collections, db.tasks, db.links, db.meta], () => Promise.all([
      db.objects.toArray(),
      db.types.orderBy('order').toArray(),
      db.collections.orderBy('order').toArray(),
      db.tasks.toArray(),
      db.links.toArray(),
      db.meta.where('key').startsWith(ROUTINE_KEY_PREFIX).toArray(),
      db.meta.get('pinned'),
      db.meta.get('lastBackupAt'),
    ]),
  );
  return {
    sequence,
    objects,
    types,
    collections: collections.filter((c) => !c.deletedAt),
    tasks,
    links,
    routines: sortRoutines(
      routineRows
        .map((r) => r.value as RoutineRec | undefined)
        .filter((r): r is RoutineRec => Boolean(r && r.id && r.title)),
    ),
    pinned: (pinned?.value as string[]) ?? [],
    lastBackupAt: (lastBackupAt?.value as number) ?? null,
  };
}

function publishDataSnapshot({ sequence, ...data }: Awaited<ReturnType<typeof readDataSnapshot>>) {
  // A manual Home refresh and the live query may finish out of order.
  if (sequence < publishedSequence) return;
  publishedSequence = sequence;
  useData.setState({ ...data, ready: true });
}

/** Refresh Home from IndexedDB without reloading the page or disturbing open panes. */
export async function refreshLocalData() {
  publishDataSnapshot(await readDataSnapshot());
}

let started = false;
export function startDataSync() {
  if (started) return;
  started = true;
  liveQuery(readDataSnapshot).subscribe({
    next: publishDataSnapshot,
    error: (e) => console.error('Orbit live query failed', e),
  });
}

export function useObjMap() {
  const objects = useData((s) => s.objects);
  return useMemo(() => new Map(objects.map((o) => [o.id, o])), [objects]);
}

export function useTypeMap() {
  const types = useData((s) => s.types);
  return useMemo(() => new Map(types.map((t) => [t.id, t])), [types]);
}

export function useActiveObjects() {
  const objects = useData((s) => s.objects);
  return useMemo(() => objects.filter((o) => !o.deletedAt), [objects]);
}

/** Active notes in the space you are in. */
export function useSpaceObjects() {
  const objects = useData((s) => s.objects);
  const space = useUI((s) => s.space);
  return useMemo(() => objectsInSpace(objects, space), [objects, space]);
}

/** Tasks whose note is in the space you are in. */
export function useSpaceTasks() {
  const tasks = useData((s) => s.tasks);
  const objMap = useObjMap();
  const space = useUI((s) => s.space);
  return useMemo(() => tasksInSpace(tasks, objMap, space), [tasks, objMap, space]);
}

/** Routines belonging to the space you are in. */
export function useSpaceRoutines() {
  const routines = useData((s) => s.routines);
  const space = useUI((s) => s.space);
  return useMemo(() => routines.filter((r) => spaceOf(r) === space), [routines, space]);
}

/** Object types listed in the space you are in. */
export function useSpaceTypes() {
  const types = useData((s) => s.types);
  const objects = useData((s) => s.objects);
  const space = useUI((s) => s.space);
  return useMemo(() => typesForSpace(types, objects, space), [types, objects, space]);
}

export function useObject(id?: string | null) {
  return useData((s) => (id ? s.objects.find((o) => o.id === id) : undefined));
}

export function displayTitle(o: Obj | null | undefined, t = translators.en) {
  if (!o) return t('Deleted object');
  const title = o.title?.trim();
  if (o.dailyDate && o.typeId === AI_LOG_TYPE && title === aiLogTitle(o.dailyDate)) return aiLogTitle(o.dailyDate, t);
  if (o.dailyDate && title === dailyTitle(o.dailyDate)) return dailyTitle(o.dailyDate, t);
  return title || t('Untitled');
}

export async function togglePinned(id: string) {
  await db.transaction('rw', db.meta, async () => {
    const [pinned, timestamp] = await db.meta.bulkGet(['pinned', 'pinnedUpdatedAt']);
    const cur: string[] = pinned?.value ?? [];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    await db.meta.bulkPut([
      { key: 'pinned', value: next },
      { key: 'pinnedUpdatedAt', value: Math.max(Date.now(), (timestamp?.value ?? 0) + 1) },
    ]);
  });
}
