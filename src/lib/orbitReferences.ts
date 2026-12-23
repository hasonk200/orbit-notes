import type { JSONContent } from '../db/schema';

/** Only the caller can say which objects exist in this account. No ID means no link. */
export interface ReferenceOptions {
  hasNote?: (id: string) => boolean;
}

export const availableNoteIds = (objects: ReadonlyArray<{ id: string; deletedAt?: number | null; private?: boolean | null }>) =>
  new Set(objects.filter(o => !o.deletedAt && !o.private).map(o => o.id));

type Reference = { raw: string; node: JSONContent };
const wiki = /^\[\[([^\s/\\|\[\]\u0000-\u001f\u007f]{1,400})(?:\|[^\[\]\r\n|]{1,500})?\]\]/u;
const tag = /^#([\p{L}\p{N}_][\p{L}\p{M}\p{N}_-]*(?:\/[\p{L}\p{N}_][\p{L}\p{M}\p{N}_-]*)*)/u;
const date = /^@(\d{4}-\d{2}-\d{2})(?![\p{L}\p{N}_-])/u;
const boundary = /[\s([{'"“‘*~（【「『，。；：、！？]/u;

/** Recognize unambiguous spellings only. Markdown controls code, escapes and link contexts. */
export function referenceAt(src: string, pos: number, max = src.length): Reference | undefined {
  const ch = src[pos];
  if (ch !== '[' && ch !== '#' && ch !== '@') return;
  if (ch === '[') {
    if (src[pos + 1] !== '[') return;
    const m = wiki.exec(src.slice(pos, Math.min(max, pos + 910)));
    if (m && !/^(?:\.{1,2}|__.*__)$/.test(m[1]) && src[pos + m[0].length] !== '(') return { raw: m[0], node: { type: 'objectLink', attrs: { id: m[1], display: 'inline' } } };
    // An unsupported title/path still owns its whole bracketed spelling: don't turn the
    // alias's #tag into a chip or run a title lookup that could point at the wrong note.
    const literal = /^\[\[[^\[\]\r\n]{1,905}\]\]/u.exec(src.slice(pos, Math.min(max, pos + 910)))?.[0];
    if (literal && src[pos + literal.length] !== '(') return { raw: literal, node: { type: 'text', text: literal } };
    return;
  }
  if (pos && !boundary.test(src[pos - 1])) return;
  if (ch === '#') {
    const m = tag.exec(src.slice(pos, Math.min(max, pos + 202)));
    if (!m || m[1].length > 200 || !/\p{L}/u.test(m[1]) ||
      /^(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(m[1])) return;
    return { raw: m[0], node: { type: 'tag', attrs: { name: m[1].toLowerCase() } } };
  }
  const m = date.exec(src.slice(pos, Math.min(max, pos + 13)));
  if (!m || m[1].startsWith('0000')) return;
  const d = new Date(m[1] + 'T00:00:00Z');
  if (!Number.isFinite(d.valueOf()) || d.toISOString().slice(0, 10) !== m[1]) return;
  return { raw: m[0], node: { type: 'dateRef', attrs: { date: m[1] } } };
}
