/**
 * Private notes and routines: the user locks them, and AI apps never see or touch them.
 * The lock is a plain `private: true` mark on the saved record, so it syncs with everything else
 * and the Orbit API (functions/) can check it on every request. Only the user can set or clear it.
 */
export const isPrivate = (record: { private?: boolean | null } | null | undefined) => record?.private === true;

/** The mark to store: unlocked records leave it off. */
export const privacyMark = (locked: boolean): { private?: true } => (locked ? { private: true } : {});
