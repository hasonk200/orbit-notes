import { db, getMeta, setMeta, SCHEMA_VERSION } from './schema';
import { AI_TYPES } from '../lib/spaces';
import { BUILTIN_TYPES } from '../lib/builtinTypes';

export { BUILTIN_TYPES };

export async function ensureSeed() {
  const version = await getMeta<number>('schemaVersion');
  if (version == null) {
    await db.transaction('rw', db.types, db.meta, async () => {
      const existing = await db.types.count();
      if (existing === 0) await db.types.bulkPut(BUILTIN_TYPES);
      await setMeta('schemaVersion', SCHEMA_VERSION);
    });
  }
  await ensureAiTypes();
}

/** Add the AI workspace's types to databases made before they existed. Existing copies are left alone. */
export async function ensureAiTypes() {
  await db.transaction('rw', db.types, async () => {
    const have = new Set((await db.types.bulkGet(AI_TYPES.map((t) => t.id))).filter(Boolean).map((t) => t!.id));
    const missing = AI_TYPES.filter((t) => !have.has(t.id));
    if (missing.length) await db.types.bulkPut(missing);
  });
}
