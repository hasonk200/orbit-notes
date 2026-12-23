import { db } from './schema';
import { markdownNoteIds } from '../lib/markdown';
import { availableNoteIds, type ReferenceOptions } from '../lib/orbitReferences';

/** Local .md imports and the quick-add dialog use this device's active Orbit database only. */
export async function localReferenceOptions(text: string, inline = false): Promise<ReferenceOptions> {
  const ids = markdownNoteIds(text, inline);
  if (!ids.length) return {};
  const notes = await db.objects.bulkGet(ids);
  const allowed = availableNoteIds(notes.filter(o => o !== undefined));
  return { hasNote: id => allowed.has(id) };
}
