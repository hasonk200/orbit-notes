import { LocalizedError } from '../lib/i18n';

type Flush = () => Promise<void>;
const drafts = new Map<string, Set<Flush>>();

/** Leaving an editor must stop if writing any of its open drafts failed. */
export async function saveDraftsBeforeNavigation() {
  await Promise.all([...drafts.keys()].map(flushDrafts));
}

export function registerDraft(id: string, flush: Flush) {
  const callbacks = drafts.get(id) ?? new Set<Flush>();
  callbacks.add(flush);
  drafts.set(id, callbacks);
  return () => {
    callbacks.delete(flush);
    if (!callbacks.size) drafts.delete(id);
  };
}

export async function flushDrafts(id: string) {
  await Promise.all(Array.from(drafts.get(id) ?? [], (flush) => flush()));
}

/** Save every open editor's pending changes (before a reload, for example). */
export async function flushAllDrafts() {
  const results = await Promise.allSettled([...drafts.keys()].map(flushDrafts));
  const failure = results.find((r) => r.status === 'rejected');
  if (failure) throw new LocalizedError('Couldn’t save all edits. Check your device storage and try again.', undefined, { cause: failure.reason });
}
