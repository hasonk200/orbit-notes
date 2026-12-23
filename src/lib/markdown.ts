import MarkdownIt, { type Env, type Token } from 'markdown-it';
import cjkFriendly from 'markdown-it-cjk-friendly';
import type { JSONContent } from '../db/schema';
import { uid } from './uid';
import { isTaskTag } from './tagTasks';
import { referenceAt, tagReferenceText, type ReferenceOptions } from './orbitReferences';

/**
 * Markdown → Orbit editor JSON, shared by the editor (paste) and the AI API.
 *
 * Parsing is done by markdown-it (CommonMark + GFM tables and strikethrough) with the
 * CJK-friendly emphasis rule, so `這是一份**「…」的手冊**。` is bold like in other apps.
 * This file only translates its tokens into Orbit nodes, plus a few note-taking habits:
 * - every line is its own line (no merging of neighbouring lines into one paragraph)
 * - `•` bullets and `☐` / `☑` boxes become lists and to-dos
 * - `---` is always a divider, a plain line after a list or quote is not swallowed by it,
 *   and a numbered line like `2.` starts a list even right after text
 * - bare https://, file:// and mailto: addresses become links (not `name.md` file names)
 * - a blank line between ordinary blocks is kept as one empty line, since Orbit
 *   paragraphs have no spacing of their own
 */

type Mark = { type: string; attrs?: Record<string, unknown> };

/** Allowlist for clickable links in Markdown and live editor input (blocks javascript:, data:, vbscript:, etc.). */
export function isAllowedLinkUrl(url: string): boolean {
  return /^\s*(?:https?:\/\/|mailto:|file:\/\/\/?)/i.test(url);
}

/** Matches a completed `[label](allowed-url)` followed by a space for live editor conversion. */
export const MARKDOWN_LINK_INPUT_RE = /\[([^\[\]\n]+)\]\(((?:https?:\/\/|mailto:|file:\/\/\/?)(?:[^\s()]|\([^\s()]*\))+)\)\s$/;

const md = new MarkdownIt({ html: false, linkify: false, typographer: false });
md.use(cjkFriendly);
// Only allow explicit safe link schemes (including local file:// links used on desktop).
md.validateLink = isAllowedLinkUrl;

// SiYuan-style superblock container: :::block [collapsed,ungrouped] Optional title ... :::
md.block.ruler.before(
  'fence',
  'block_group',
  (state, startLine, endLine, silent) => {
    const startPos = state.bMarks[startLine] + state.tShift[startLine];
    const startMax = state.eMarks[startLine];
    if (state.sCount[startLine] - state.blkIndent >= 4) return false;
    const head = state.src.slice(startPos, startMax);
    const m = head.match(/^:::block(?:\s+\[([^\]]+)\])?(?:\s+(.*))?\s*$/);
    if (!m) return false;
    if (silent) return true;

    const flagSet = new Set(
      (m[1] ?? '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    );
    const collapsed = flagSet.has('collapsed');
    const groupTasks = !flagSet.has('ungrouped');
    const title = (m[2] ?? '').trim();

    let nextLine = startLine + 1;
    let depth = 1;
    let foundClose = false;
    let fenceMarker: string | null = null;
    while (nextLine < endLine) {
      const pos = state.bMarks[nextLine] + state.tShift[nextLine];
      const max = state.eMarks[nextLine];
      const line = state.src.slice(pos, max);
      if (state.sCount[nextLine] - state.blkIndent < 4) {
        if (fenceMarker) {
          if (line.trim().startsWith(fenceMarker)) fenceMarker = null;
        } else {
          const fm = line.match(/^(`{3,}|~{3,})/);
          if (fm) fenceMarker = fm[1];
          else if (/^:::block(?:\s|$)/.test(line)) depth++;
          else if (/^:::\s*$/.test(line)) {
            depth--;
            if (depth === 0) {
              foundClose = true;
              break;
            }
          }
        }
      }
      nextLine++;
    }

    const oldParent = state.parentType;
    const oldLineMax = state.lineMax;
    state.parentType = 'container' as any;
    state.lineMax = nextLine;

    const open = state.push('block_group_open', 'div', 1);
    open.markup = ':::block';
    open.block = true;
    open.meta = { title, collapsed, groupTasks };
    open.map = [startLine, nextLine + (foundClose ? 1 : 0)];

    state.md.block.tokenize(state, startLine + 1, nextLine);

    const close = state.push('block_group_close', 'div', -1);
    close.markup = ':::';
    close.block = true;

    state.parentType = oldParent;
    state.lineMax = oldLineMax;
    state.line = foundClose ? nextLine + 1 : nextLine;
    return true;
  },
  { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
);

/**
 * Tolerate accidental spaces right inside `** ... **` markers (e.g. `**0.1 標題 **` or `** 截止**`)
 * while leaving inline backtick code spans untouched.
 */
export function normalizeLooseBold(src: string): string {
  if (!src.includes('**')) return src;
  const spans: string[] = [];
  const masked = src.replace(/(`+)[\s\S]*?\1/g, (m) => {
    const idx = spans.push(m) - 1;
    return `\uE000${idx}\uE001`;
  });
  const fixed = masked.replace(/(?<!\*)\*\*(?!\*)((?:[^*\n]|\*(?!\*))+?)(?<!\*)\*\*(?!\*)/g, (full, inner: string, offset: number) => {
    const trimmed = inner.trim();
    if (!trimmed || !/^[ \t]|[ \t]$/.test(inner)) return full;
    const leadSpace = /^[ \t]/.test(inner) && offset > 0 && !/\s/.test(masked[offset - 1]) ? ' ' : '';
    const end = offset + full.length;
    const trailSpace = /[ \t]$/.test(inner) && end < masked.length && !/\s/.test(masked[end]) ? ' ' : '';
    return `${leadSpace}**${trimmed}**${trailSpace}`;
  });
  return fixed.replace(/\uE000(\d+)\uE001/g, (_, idx) => spans[Number(idx)]);
}

function hasNodeMark(node: JSONContent, type: string): boolean {
  return !!node.marks?.some((m) => m.type === type);
}

function withBoldMark(marks?: Mark[]): Mark[] {
  const next = (marks ?? []).map((m) => ({ ...m }));
  if (!next.some((m) => m.type === 'bold')) next.push({ type: 'bold' });
  return next;
}

function tokenText(n: JSONContent): string {
  if (n.type === 'text') return n.text ?? '';
  if (n.type === 'hardBreak') return '\n';
  return 'x';
}

/**
 * Repair paired `** ... **` literal markers inside TipTap inline nodes (including saved notes
 * and rich HTML pastes), even when spanning across inline `code` nodes like `** (` + `Max` + `)**`,
 * while leaving `code`-marked `**` untouched. Returns a new array if changed, or `null`.
 */
export function repairLooseBoldInInline(nodes: JSONContent[]): JSONContent[] | null {
  type Delim = { nodeIdx: number; offset: number };
  const delims: Delim[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.type !== 'text' || !n.text || hasNodeMark(n, 'code') || hasNodeMark(n, 'bold')) continue;
    const re = /(?<!\*)\*\*(?!\*)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(n.text))) delims.push({ nodeIdx: i, offset: m.index });
  }
  if (delims.length < 2) return null;

  const pairs: { open: Delim; close: Delim }[] = [];
  for (let i = 0; i + 1 < delims.length; ) {
    const open = delims[i];
    const close = delims[i + 1];
    let between = '';
    for (let k = open.nodeIdx; k <= close.nodeIdx; k++) {
      const n = nodes[k];
      if (n.type !== 'text') {
        between += 'x';
        continue;
      }
      const txt = n.text ?? '';
      const s = k === open.nodeIdx ? open.offset + 2 : 0;
      const e = k === close.nodeIdx ? close.offset : txt.length;
      between += txt.slice(s, e);
    }
    if (between.trim()) {
      pairs.push({ open, close });
      i += 2;
    } else {
      i += 1;
    }
  }
  if (!pairs.length) return null;

  // Map each nodeIdx -> sorted list of delimiter markers inside that node
  type SplitMark = { offset: number; kind: 'open' | 'close'; pairId: number };
  const splits = new Map<number, SplitMark[]>();
  pairs.forEach((p, idx) => {
    const oList = splits.get(p.open.nodeIdx) ?? [];
    oList.push({ offset: p.open.offset, kind: 'open', pairId: idx });
    splits.set(p.open.nodeIdx, oList);
    const cList = splits.get(p.close.nodeIdx) ?? [];
    cList.push({ offset: p.close.offset, kind: 'close', pairId: idx });
    splits.set(p.close.nodeIdx, cList);
  });

  type Token = { kind: 'node'; node: JSONContent } | { kind: 'open' | 'close'; pairId: number; marks?: Mark[] };
  const tokens: Token[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const marksAtNode = splits.get(i);
    if (!marksAtNode || n.type !== 'text') {
      tokens.push({ kind: 'node', node: n });
      continue;
    }
    marksAtNode.sort((a, b) => a.offset - b.offset);
    const txt = n.text ?? '';
    let cursor = 0;
    for (const sm of marksAtNode) {
      if (sm.offset > cursor) {
        tokens.push({ kind: 'node', node: { ...n, text: txt.slice(cursor, sm.offset) } });
      }
      tokens.push({ kind: sm.kind, pairId: sm.pairId, marks: n.marks });
      cursor = sm.offset + 2;
    }
    if (cursor < txt.length) {
      tokens.push({ kind: 'node', node: { ...n, text: txt.slice(cursor) } });
    }
  }

  const out: JSONContent[] = [];
  const pushNode = (n: JSONContent) => {
    if (n.type === 'text' && !n.text) return;
    const prev = out[out.length - 1];
    if (
      n.type === 'text' &&
      prev?.type === 'text' &&
      JSON.stringify(prev.marks ?? []) === JSON.stringify(n.marks ?? [])
    ) {
      prev.text = (prev.text ?? '') + (n.text ?? '');
    } else {
      out.push(n);
    }
  };
  const endsWithSpace = () => {
    const prev = out[out.length - 1];
    if (!prev) return true;
    const s = tokenText(prev);
    return !s || /\s$/.test(s);
  };
  const startsWithSpace = (idx: number) => {
    for (let k = idx; k < tokens.length; k++) {
      const tk = tokens[k];
      if (tk.kind === 'node') {
        const s = tokenText(tk.node);
        if (!s) continue;
        return /^\s/.test(s);
      }
      if (tk.kind === 'open') return false;
    }
    return true;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (tk.kind === 'node') {
      pushNode({ ...tk.node, ...(tk.node.marks ? { marks: tk.node.marks.map((m) => ({ ...m })) } : {}) });
      continue;
    }
    if (tk.kind === 'open') {
      const inner: JSONContent[] = [];
      let j = i + 1;
      while (j < tokens.length && !(tokens[j].kind === 'close' && (tokens[j] as { pairId: number }).pairId === tk.pairId)) {
        const sub = tokens[j];
        if (sub.kind === 'node') inner.push({ ...sub.node, ...(sub.node.marks ? { marks: sub.node.marks.map((m) => ({ ...m })) } : {}) });
        j++;
      }
      let hadLeadSpace = false;
      let hadTrailSpace = false;
      const first = inner[0];
      if (first?.type === 'text' && first.text && !hasNodeMark(first, 'code') && /^[ \t]+/.test(first.text)) {
        hadLeadSpace = true;
        first.text = first.text.replace(/^[ \t]+/, '');
      }
      const last = inner[inner.length - 1];
      if (last?.type === 'text' && last.text && !hasNodeMark(last, 'code') && /[ \t]+$/.test(last.text)) {
        hadTrailSpace = true;
        last.text = last.text.replace(/[ \t]+$/, '');
      }
      if (hadLeadSpace && !endsWithSpace()) {
        pushNode(tk.marks?.length ? { type: 'text', text: ' ', marks: tk.marks.map((m) => ({ ...m })) } : { type: 'text', text: ' ' });
      }
      for (const item of inner) {
        if (item.type === 'text' && !item.text) continue;
        if (item.type === 'text' && !hasNodeMark(item, 'code')) {
          pushNode({ ...item, marks: withBoldMark(item.marks) });
        } else {
          pushNode(item);
        }
      }
      if (hadTrailSpace && !startsWithSpace(j + 1)) {
        pushNode(tk.marks?.length ? { type: 'text', text: ' ', marks: tk.marks.map((m) => ({ ...m })) } : { type: 'text', text: ' ' });
      }
      i = j;
    }
  }

  return out;
}

/**
 * Walk a TipTap document (skipping codeBlocks) and repair any paired `** ... **` literal markers
 * in paragraphs/headings. Returns a cloned repaired document, or `null` if nothing needed fixing.
 */
export function repairLooseBoldInDoc(doc: JSONContent | undefined): JSONContent | null {
  if (!doc) return null;
  let changed = false;
  const walkFix = (node: JSONContent): JSONContent => {
    if (node.type === 'codeBlock') return node;
    if ((node.type === 'paragraph' || node.type === 'heading') && Array.isArray(node.content)) {
      const fixed = repairLooseBoldInInline(node.content);
      if (fixed) {
        changed = true;
        return { ...node, content: fixed };
      }
      return node;
    }
    if (!Array.isArray(node.content)) return node;
    let childChanged = false;
    const nextContent = node.content.map((c) => {
      const next = walkFix(c);
      if (next !== c) childChanged = true;
      return next;
    });
    return childChanged ? { ...node, content: nextContent } : node;
  };
  const nextDoc = walkFix(doc);
  return changed ? nextDoc : null;
}

// ---------- Bare links ----------

const URL_START = /(?:https?:\/\/|file:\/\/\/?|mailto:)/giu;
const URL_BODY = /^[^\s<>"'`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}　-〿＀-￯]+/u;

/** Find bare addresses in plain text, stopping before CJK text, trailing punctuation or an unmatched `)`. */
export function findUrls(text: string): { start: number; end: number }[] {
  const found: { start: number; end: number }[] = [];
  URL_START.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = URL_START.exec(text))) {
    const start = m.index;
    if (start > 0 && /[\p{L}\p{N}_/]/u.test(text[start - 1]) && !/[\p{Script=Han}]/u.test(text[start - 1])) continue;
    const body = text.slice(start).match(URL_BODY)?.[0] ?? '';
    let url = body;
    for (;;) {
      const last = url[url.length - 1];
      if (/[.,;:!?*_~]/.test(last)) url = url.slice(0, -1);
      else if (last === ')' && (url.match(/\)/g)?.length ?? 0) > (url.match(/\(/g)?.length ?? 0)) url = url.slice(0, -1);
      else break;
    }
    if (url.length <= m[0].length) continue;
    found.push({ start, end: start + url.length });
    URL_START.lastIndex = start + url.length;
  }
  return found;
}

function textNodes(text: string, marks: Mark[], out: JSONContent[]) {
  if (!text) return;
  const node = (t: string, ms: Mark[]) => out.push(ms.length ? { type: 'text', text: t, marks: ms.map((x) => ({ ...x })) } : { type: 'text', text: t });
  if (marks.some((x) => x.type === 'link' || x.type === 'code')) return node(text, marks);
  let at = 0;
  for (const u of findUrls(text)) {
    if (u.start > at) node(text.slice(at, u.start), marks);
    const href = text.slice(u.start, u.end);
    node(href, [...marks, { type: 'link', attrs: { href } }]);
    at = u.end;
  }
  if (at < text.length) node(text.slice(at), marks);
}

// The rule runs while Markdown still knows which punctuation was escaped. Searching the
// final text nodes would turn literal examples, link labels and escaped characters into chips.
interface ReferenceEnv extends Env, ReferenceOptions {
  onReference?: (source: string, pos: number, raw: string, node: JSONContent) => void;
}
const urlRanges = new WeakMap<object, ReturnType<typeof findUrls>>();
md.inline.ruler.before('escape', 'orbit_reference', (state, silent) => {
  // During a link-label lookahead, let markdown-it count both nested square brackets.
  if (silent || state.linkLevel) return false;
  const escaped = state.src[state.pos] === '\\' &&
    (['#', '@'].includes(state.src[state.pos + 1]) || state.src.startsWith('[[', state.pos + 1));
  if (!escaped && !['[', '#', '@'].includes(state.src[state.pos])) return false;
  let ref = referenceAt(state.src, state.pos + (escaped ? 1 : 0), state.posMax);
  if (escaped) {
    // Consume a complete escaped reference as one literal, including an alias's tag/date markers.
    // When not a recognized reference, only unescape that leading marker, like Markdown.
    const raw = ref?.raw ?? (state.src.startsWith('[[', state.pos + 1) ? '[[' : state.src[state.pos + 1]);
    ref = { raw: '\\' + raw, node: { type: 'text', text: raw } };
  }
  if (!ref) return false;
  if (!urlRanges.has(state)) urlRanges.set(state, findUrls(state.src));
  const ranges = urlRanges.get(state)!;
  let lo = 0, hi = ranges.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (ranges[mid].end <= state.pos) lo = mid + 1; else hi = mid;
  }
  if (ranges[lo]?.start <= state.pos) return false;
  if (!silent) {
    const env: ReferenceEnv = state.env ?? {};
    env.onReference?.(state.src, state.pos, ref.raw, ref.node);
    const token = state.push('orbit_reference', '', 0);
    token.content = ref.raw;
    if (ref.node.type !== 'objectLink' || env.hasNote?.(ref.node.attrs!.id)) token.meta = ref.node;
  }
  state.pos += ref.raw.length;
  return true;
});

/** IDs actually used outside code, escapes and URLs. The server bulk-reads only these. */
export function markdownNoteIds(src: string, inline = false): string[] {
  if (!src.includes('[[')) return [];
  const ids = new Set<string>();
  const options = { hasNote: () => true };
  const tokens = inline ? md.parseInline(src, options) : md.parse(prepare(src).text, options);
  for (const block of tokens) {
    for (const token of block.type === 'inline' ? block.children ?? [] : []) {
      const node = token.meta as JSONContent | null;
      if (token.type === 'orbit_reference' && node?.type === 'objectLink' && node.attrs?.id) ids.add(node.attrs.id);
    }
  }
  return [...ids];
}

/** Exact edits and task names are plain text: only replace explicit references, not other Markdown. */
export function referenceInline(src: string, options: ReferenceOptions = {}): JSONContent[] {
  if (!/[#@]|\[\[/.test(src)) return src ? [{ type: 'text', text: src }] : [];
  const out: JSONContent[] = [];
  let last = 0;
  const env: ReferenceEnv = { ...options, onReference: (source, pos, raw, node) => {
    if (source !== src || pos < last || (node.type === 'objectLink' && !options.hasNote?.(node.attrs!.id))) return;
    if (pos > last) out.push({ type: 'text', text: src.slice(last, pos) });
    // Exact edits don't reassign IDs on the rest of the user's document.
    out.push(isTaskTag(node) ? { ...node, attrs: { ...node.attrs, taskId: uid() } } : node);
    last = pos + raw.length;
  } };
  md.parseInline(src, env);
  if (last < src.length) out.push({ type: 'text', text: src.slice(last) });
  return out;
}

// ---------- Inline ----------

const BREAK: JSONContent = { type: '__break' };

/** Inline tokens → text nodes; line breaks come back as BREAK markers. */
function inlineNodes(tokens: Token[]): JSONContent[] {
  const out: JSONContent[] = [];
  const marks: Mark[] = [];
  const close = (type: string) => {
    const i = marks.map((x) => x.type).lastIndexOf(type);
    if (i >= 0) marks.splice(i, 1);
  };
  for (const t of tokens) {
    switch (t.type) {
      case 'orbit_reference':
        if (t.meta) out.push({ ...t.meta, ...(marks.length ? { marks: [...marks] } : {}) });
        else textNodes(t.content, marks, out);
        break;
      case 'text':
      case 'text_special':
        textNodes(t.content, marks, out);
        break;
      case 'strong_open':
        marks.push({ type: 'bold' });
        break;
      case 'strong_close':
        close('bold');
        break;
      case 'em_open':
        marks.push({ type: 'italic' });
        break;
      case 'em_close':
        close('italic');
        break;
      case 's_open':
        marks.push({ type: 'strike' });
        break;
      case 's_close':
        close('strike');
        break;
      case 'link_open':
        marks.push({ type: 'link', attrs: { href: String(t.attrGet('href') ?? '') } });
        break;
      case 'link_close':
        close('link');
        break;
      case 'code_inline': {
        // A code span holding nothing but an address is meant to be opened, so make it a link.
        const url = findUrls(t.content)[0];
        const linked = marks.find((x) => x.type === 'link');
        if (!linked && url && url.start === 0 && url.end === t.content.length) out.push({ type: 'text', text: t.content, marks: [{ type: 'link', attrs: { href: t.content } }] });
        else if (t.content) out.push({ type: 'text', text: t.content, marks: [...(linked ? [{ ...linked }] : []), { type: 'code' }] });
        break;
      }
      case 'image': {
        // Orbit stores pictures as attachments, so a Markdown image becomes a link to it.
        const src = String(t.attrGet('src') ?? '');
        const alt = t.content || src;
        out.push(src ? { type: 'text', text: alt, marks: [{ type: 'link', attrs: { href: src } }] } : { type: 'text', text: alt });
        break;
      }
      case 'softbreak':
      case 'hardbreak':
        out.push(BREAK);
        break;
      default:
        if (t.content) textNodes(t.content, marks, out);
    }
  }
  return out;
}

const toParagraph = (content: JSONContent[]): JSONContent => (content.length ? { type: 'paragraph', content } : { type: 'paragraph' });

/** Split inline content at line breaks: each written line is its own paragraph. */
function splitLines(nodes: JSONContent[]): JSONContent[][] {
  const lines: JSONContent[][] = [[]];
  for (const n of nodes) {
    if (n === BREAK) lines.push([]);
    else lines[lines.length - 1].push(n);
  }
  return lines;
}

const joinLines = (nodes: JSONContent[]) => nodes.map((n) => (n === BREAK ? { type: 'text', text: ' ' } : n));

/** Inline Markdown → text nodes with marks (line breaks become spaces). */
export function parseInline(src: string, options: ReferenceOptions = {}): JSONContent[] {
  const tokens = md.parseInline(normalizeLooseBold(src), { ...options })[0]?.children ?? [];
  return joinLines(inlineNodes(tokens));
}

// ---------- Note-taking habits, applied to the source lines ----------

interface Prepared {
  text: string;
  /** Line numbers of blank lines added here, which do not count as gaps the writer left. */
  synthetic: Set<number>;
}

const QUOTE_PREFIX = /^((?: {0,3}>[ ]?)*)(.*)$/;
const LIST_MARKER = /^(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;

function prepare(markdown: string): Prepared {
  const input = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  const synthetic = new Set<number>();
  let fence: string | null = null;
  let prev = null as { depth: number; text: string; inList: boolean } | null;
  const blank = (prefix: string) => {
    synthetic.add(out.length);
    out.push(prefix.trimEnd());
  };
  for (const raw of input) {
    if (fence) {
      out.push(raw);
      if (raw.replace(QUOTE_PREFIX, '$2').trim().startsWith(fence)) fence = null;
      continue;
    }
    const [, prefix, rest0] = raw.match(QUOTE_PREFIX)!;
    const depth = (prefix.match(/>/g) ?? []).length;
    const indent = rest0.length - rest0.trimStart().length;
    let rest = rest0;
    let body = rest0.trimStart();
    // Symbols people type for bullets and boxes.
    const sym = body.match(/^([•·▪●◦‣]|[☐□]|[☑☒])\s+/);
    if (sym) {
      const repl = /[☐□]/.test(sym[1]) ? '- [ ] ' : /[☑☒]/.test(sym[1]) ? '- [x] ' : '- ';
      body = repl + body.slice(sym[0].length);
      rest = rest0.slice(0, indent) + body;
    }
    const fenceOpen = body.match(FENCE_OPEN);
    if (!fenceOpen) {
      rest = normalizeLooseBold(rest);
      body = rest.trimStart();
    }
    const isBlank = body.trim() === '';
    const isList = LIST_MARKER.test(body);
    if (prev && !isBlank && prev.text.trim() !== '') {
      const sameLevel = depth === prev.depth;
      const lazyAfterQuote = depth < prev.depth;
      const lazyAfterList = sameLevel && prev.inList && indent === 0 && !isList;
      const dividerAfterText = sameLevel && /^ {0,3}(?:-[ \t]*){3,}$/.test(body) && !prev.inList;
      const numberAfterText = sameLevel && indent === 0 && /^\d{1,9}[.)]\s/.test(body) && !/^1[.)]/.test(body) && !prev.inList;
      const tableAfterText = sameLevel && /^\|/.test(body) && !/^\|/.test(prev.text.trim());
      if (lazyAfterQuote || lazyAfterList || dividerAfterText || numberAfterText || tableAfterText) blank(prefix);
    }
    out.push(prefix + rest);
    if (fenceOpen) fence = fenceOpen[1];
    const inList: boolean = isBlank ? false : isList || (!!prev?.inList && indent > 0 && depth === prev.depth);
    prev = { depth, text: body, inList };
  }
  return { text: out.join('\n'), synthetic };
}

// ---------- Blocks ----------

type Group = { nodes: JSONContent[]; map: [number, number] | null };

const SPACED = new Set(['heading', 'horizontalRule', 'table', 'codeBlock', 'blockGroup']);

class Converter {
  constructor(private tokens: Token[], private lines: string[], private synthetic: Set<number>) {}

  /** Was there a blank line the writer left just before line `line`? */
  private gapBefore(line: number, floor: number) {
    for (let k = line - 1; k >= floor; k--) {
      const content = this.lines[k]?.replace(QUOTE_PREFIX, '$2') ?? '';
      if (content.trim() !== '') return false;
      if (!this.synthetic.has(k)) return true;
    }
    return false;
  }

  /** Parse blocks until `end` (a closing token type) and return them, keeping written gaps when asked. */
  blocks(i: number, end: string | null, keepGaps: boolean): [JSONContent[], number] {
    const groups: Group[] = [];
    while (i < this.tokens.length) {
      const t = this.tokens[i];
      if (end && t.type === end) {
        i += 1;
        break;
      }
      const [nodes, next] = this.block(i);
      if (nodes.length) groups.push({ nodes, map: t.map ? [t.map[0], t.map[1]] : null });
      i = next;
    }
    const out: JSONContent[] = [];
    groups.forEach((g, n) => {
      const prev = groups[n - 1];
      if (keepGaps && prev && g.map && prev.map && this.gapBefore(g.map[0], prev.map[0])) {
        const a = prev.nodes[prev.nodes.length - 1];
        const b = g.nodes[0];
        if (!SPACED.has(a.type ?? '') && !SPACED.has(b.type ?? '')) out.push({ type: 'paragraph' });
      }
      out.push(...g.nodes);
    });
    return [out, i];
  }

  private block(i: number): [JSONContent[], number] {
    const t = this.tokens[i];
    switch (t.type) {
      case 'paragraph_open': {
        const inline = this.tokens[i + 1];
        return [splitLines(inlineNodes(inline.children ?? [])).map(toParagraph), i + 3];
      }
      case 'heading_open': {
        const content = joinLines(inlineNodes(this.tokens[i + 1].children ?? []));
        const level = Math.min(Number(t.tag.slice(1)) || 1, 3);
        return [[{ type: 'heading', attrs: { level }, ...(content.length ? { content } : {}) }], i + 3];
      }
      case 'bullet_list_open':
      case 'ordered_list_open': {
        const close = t.type === 'bullet_list_open' ? 'bullet_list_close' : 'ordered_list_close';
        const [items, next] = this.blocks(i + 1, close, false);
        const start = Number(t.attrGet('start') ?? 1);
        return [this.lists(items, t.type === 'ordered_list_open', start), next];
      }
      case 'list_item_open': {
        const [kids, next] = this.blocks(i + 1, 'list_item_close', false);
        return [[this.item(kids)], next];
      }
      case 'blockquote_open': {
        const [kids, next] = this.blocks(i + 1, 'blockquote_close', true);
        return [[{ type: 'blockquote', content: kids.length ? kids : [{ type: 'paragraph' }] }], next];
      }
      case 'block_group_open': {
        const [kids, next] = this.blocks(i + 1, 'block_group_close', true);
        const meta = (t.meta ?? {}) as { title?: string; collapsed?: boolean; groupTasks?: boolean };
        return [
          [
            {
              type: 'blockGroup',
              attrs: {
                groupId: uid(),
                title: meta.title ?? '',
                collapsed: !!meta.collapsed,
                groupTasks: meta.groupTasks !== false,
              },
              content: kids.length ? kids : [{ type: 'paragraph' }],
            },
          ],
          next,
        ];
      }
      case 'fence':
      case 'code_block': {
        const code = t.content.replace(/\n$/, '');
        const language = t.info.trim().split(/\s+/)[0] || null;
        return [[{ type: 'codeBlock', attrs: { language }, ...(code ? { content: [{ type: 'text', text: code }] } : {}) }], i + 1];
      }
      case 'hr':
        return [[{ type: 'horizontalRule' }], i + 1];
      case 'table_open':
        return this.table(i);
      default:
        return [[], i + 1];
    }
  }

  /** A list item; `[ ]` / `[x]` at its start makes it a to-do. */
  private item(kids: JSONContent[]): JSONContent {
    const content = kids.length ? kids : [{ type: 'paragraph' }];
    const first = content[0];
    const lead = first.type === 'paragraph' ? first.content?.[0] : undefined;
    const box = lead?.type === 'text' && !lead.marks ? lead.text!.match(/^\[([ xX])\](?:\s+|$)/) : null;
    if (!box) return { type: 'listItem', content };
    const rest = lead!.text!.slice(box[0].length);
    const firstContent = [...(rest ? [{ ...lead!, text: rest }] : []), ...first.content!.slice(1)];
    const checked = box[1] !== ' ';
    return {
      type: 'taskItem',
      attrs: { checked, ...(checked ? { status: 'done', completedAt: Date.now() } : {}) },
      content: [toParagraph(firstContent), ...content.slice(1)],
    };
  }

  /** Group items into lists: runs of to-dos become task lists. */
  private lists(items: JSONContent[], ordered: boolean, start: number): JSONContent[] {
    const out: JSONContent[] = [];
    for (const item of items) {
      const type = item.type === 'taskItem' ? 'taskList' : ordered ? 'orderedList' : 'bulletList';
      const last = out[out.length - 1];
      if (last?.type === type) last.content!.push(item);
      else out.push({ type, content: [item] });
    }
    const firstOrdered = out.find((l) => l.type === 'orderedList');
    if (firstOrdered && start !== 1) firstOrdered.attrs = { start };
    return out;
  }

  private table(i: number): [JSONContent[], number] {
    const rows: JSONContent[] = [];
    let row: JSONContent[] | null = null;
    while (i < this.tokens.length && this.tokens[i].type !== 'table_close') {
      const t = this.tokens[i];
      if (t.type === 'tr_open') row = [];
      else if (t.type === 'tr_close' && row) {
        rows.push({ type: 'tableRow', content: row });
        row = null;
      } else if ((t.type === 'th_open' || t.type === 'td_open') && row) {
        const content = joinLines(inlineNodes(this.tokens[i + 1].children ?? []));
        row.push({ type: t.type === 'th_open' ? 'tableHeader' : 'tableCell', content: [toParagraph(content)] });
        i += 2;
      }
      i += 1;
    }
    return [rows.length ? [{ type: 'table', content: rows }] : [], i + 1];
  }
}

/** Convert Markdown (or plain text) to the editor's block nodes. Empty input gives []. */
export function markdownToBlocks(markdown: string, options: ReferenceOptions = {}): JSONContent[] {
  if (!markdown.trim()) return [];
  const { text, synthetic } = prepare(markdown);
  const tokens = md.parse(text, { ...options });
  return new Converter(tokens, text.split('\n'), synthetic).blocks(0, null, true)[0];
}

// ---------- Paste detection ----------

const LOOKS = [
  /^#{1,6}\s+\S/, // heading
  /^(```|~~~)/, // code fence
  /^:::block(?:\s|$)/, // superblock group
  /^(?:[-*+]\s+\[[ xX]\]|[☐□☑☒])\s+/, // to-do
  /^[-*+•]\s+\S/, // bullet
  /^\d{1,3}[.)]\s+\S/, // numbered
  /^>\s?/, // quote
  /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/, // table rule
];

/** True when text uses Markdown block or link syntax, so pasting it should keep that structure. */
export function looksLikeMarkdown(text: string) {
  return text.split(/\r?\n/).some((raw) => {
    const line = raw.trim();
    if (/\\(?:[#@]|\[\[)/.test(line)) return true;
    if (/[#@]|\[\[/.test(line) && parseInline(line, { hasNote: () => true }).some(n => ['objectLink', 'tag', 'dateRef'].includes(n.type ?? ''))) return true;
    return LOOKS.some((re) => re.test(line)) || /\[[^\]\n]+\]\([^)\s]+\)|\*\*[^*\n]+\*\*|`[^`\n]+`/.test(line);
  });
}

// ---------- Editor JSON → Markdown ----------

function escapeCode(text: string): string {
  const ticks = text.match(/`+/g);
  const max = ticks ? Math.max(...ticks.map((t) => t.length)) : 0;
  const fence = '`'.repeat(max + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function escapeLiteralReferences(text: string): string {
  if (!/[#@]|\[\[/.test(text)) return text;
  const pieces: string[] = [];
  let from = 0;
  // Read from the stored literal: no lookups, and no suggestion that can create an object.
  for (let i = 0; i < text.length; i++) {
    const ref = referenceAt(text, i);
    if (!ref || ref.node.type === 'text') continue;
    pieces.push(text.slice(from, i), String.fromCharCode(92), ref.raw);
    from = i + ref.raw.length;
    i = from - 1;
  }
  return pieces.join('') + text.slice(from);
}

function inlineToMarkdown(nodes?: JSONContent[]): string {
  if (!nodes?.length) return '';
  return nodes
    .map((n) => {
      if (n.type === 'hardBreak') return '  \n';
      if (n.type === 'objectLink') return `[[${String(n.attrs?.id ?? n.attrs?.label ?? '')}]]`;
      if (n.type === 'tag') return tagReferenceText(String(n.attrs?.name ?? n.attrs?.tag ?? ''));
      if (n.type === 'dateRef') return `@${String(n.attrs?.date ?? n.attrs?.label ?? '')}`;
      if (n.type === 'image') {
        const alt = String(n.attrs?.alt ?? '');
        const src = String(n.attrs?.src ?? '');
        return src ? `![${alt}](${src})` : alt;
      }
      if (n.type !== 'text') return n.content ? inlineToMarkdown(n.content) : '';
      let s = n.text ?? '';
      const marks = n.marks ?? [];
      const code = marks.some((m) => m.type === 'code');
      const link = marks.find((m) => m.type === 'link');
      if (code) {
        s = escapeCode(s);
      } else {
        if (!link) s = escapeLiteralReferences(s);
        if (marks.some((m) => m.type === 'bold')) s = `**${s}**`;
        if (marks.some((m) => m.type === 'italic')) s = `*${s}*`;
        if (marks.some((m) => m.type === 'strike')) s = `~~${s}~~`;
      }
      if (link) {
        const href = String(link.attrs?.href ?? '');
        if (href && s !== href) s = `[${s}](${href})`;
      }
      return s;
    })
    .join('');
}

function serializeList(list: JSONContent, indent: string, ordered: boolean, task: boolean): string[] {
  const lines: string[] = [];
  let num = Number(list.attrs?.start ?? 1);
  for (const item of list.content ?? []) {
    const kids = item.content ?? [];
    const prefix = task ? `- [${item.attrs?.checked ? 'x' : ' '}] ` : ordered ? `${num++}. ` : '- ';
    let first = true;
    for (const child of kids) {
      if (child.type === 'bulletList' || child.type === 'orderedList' || child.type === 'taskList') {
        lines.push(
          ...serializeList(
            child,
            indent + '  ',
            child.type === 'orderedList',
            child.type === 'taskList',
          ),
        );
      } else {
        const text = inlineToMarkdown(child.content);
        lines.push((first ? indent + prefix : indent + '  ') + text);
        first = false;
      }
    }
    if (first) lines.push(indent + prefix.trimEnd());
  }
  return lines;
}

function serializeBlock(node: JSONContent): string {
  switch (node.type) {
    case 'heading': {
      const level = Math.max(1, Math.min(6, Number(node.attrs?.level ?? 1)));
      return `${'#'.repeat(level)} ${inlineToMarkdown(node.content)}`.trimEnd();
    }
    case 'paragraph':
      return inlineToMarkdown(node.content);
    case 'horizontalRule':
      return '---';
    case 'codeBlock': {
      const lang = String(node.attrs?.language ?? '');
      const code = (node.content ?? []).map((n) => n.text ?? '').join('');
      const maxTicks = Math.max(2, ...(code.match(/`+/g) ?? []).map((t) => t.length));
      const fence = '`'.repeat(maxTicks + 1);
      return `${fence}${lang}\n${code}\n${fence}`;
    }
    case 'blockquote': {
      const inner = blocksToMarkdown(node.content ?? []).split('\n');
      return inner.map((line) => (line ? `> ${line}` : '>')).join('\n');
    }
    case 'callout': {
      const kind = String(node.attrs?.kind ?? 'note').toUpperCase();
      const inner = blocksToMarkdown(node.content ?? []).split('\n');
      return [`> [!${kind}]`, ...inner.map((line) => (line ? `> ${line}` : '>'))].join('\n');
    }
    case 'toggle': {
      const title = String(node.attrs?.summary ?? '');
      const body = blocksToMarkdown(node.content ?? []);
      return body ? `- **${title}**\n${body.split('\n').map((l) => `  ${l}`).join('\n')}` : `- **${title}**`;
    }
    case 'blockGroup': {
      const title = String(node.attrs?.title ?? '').trim();
      const collapsed = !!node.attrs?.collapsed;
      const groupTasks = node.attrs?.groupTasks !== false;
      const flags: string[] = [];
      if (collapsed) flags.push('collapsed');
      if (!groupTasks) flags.push('ungrouped');
      const head = [':::block', flags.length ? `[${flags.join(',')}]` : '', title].filter(Boolean).join(' ');
      const inner = blocksToMarkdown(node.content ?? []).replace(/\n+$/, '');
      return inner ? `${head}\n${inner}\n:::` : `${head}\n:::`;
    }
    case 'bulletList':
      return serializeList(node, '', false, false).join('\n');
    case 'orderedList':
      return serializeList(node, '', true, false).join('\n');
    case 'taskList':
      return serializeList(node, '', false, true).join('\n');
    case 'table': {
      const rows = (node.content ?? []).map((r) =>
        (r.content ?? []).map((cell) => inlineToMarkdown(cell.content?.[0]?.content).replace(/\|/g, '\\|')),
      );
      if (!rows.length) return '';
      const width = Math.max(...rows.map((r) => r.length));
      const padRow = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`;
      const sep = `| ${Array.from({ length: width }, () => '---').join(' | ')} |`;
      return [padRow(rows[0]), sep, ...rows.slice(1).map(padRow)].join('\n');
    }
    case 'liveSearch': {
      const tag = String(node.attrs?.query?.tag ?? '').trim();
      return tag ? `🔍 #${tag}` : '';
    }
    case 'calendarBlock': {
      const q = node.attrs?.query;
      if (q?.source === 'tag' && q.tag) return `📅 #${q.tag}`;
      if (q?.source === 'type' && q.type) return `📅 ${typeNameOf?.(String(q.type)) || q.type}`;
      return '';
    }
    default:
      return node.content ? inlineToMarkdown(node.content) : '';
  }
}

/** Names a calendar block's type while `blocksToMarkdown` runs (the type list lives in the app, not here). */
let typeNameOf: ((typeId: string) => string | undefined) | undefined;

export interface BlocksToMarkdownOptions {
  /** Shows a type-sourced calendar block by the type's name instead of its id. */
  typeName?: (typeId: string) => string | undefined;
}

/** Serialize Orbit editor block nodes back into clean Markdown. */
export function blocksToMarkdown(blocks: JSONContent[], opts: BlocksToMarkdownOptions = {}): string {
  const outer = typeNameOf;
  typeNameOf = opts.typeName ?? outer;
  try {
    return serializeBlocks(blocks);
  } finally {
    typeNameOf = outer;
  }
}

function serializeBlocks(blocks: JSONContent[]): string {
  if (!blocks.length) return '';
  const out: string[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === 'paragraph' && (!b.content || b.content.length === 0)) {
      if (out.length && out[out.length - 1] !== '') out.push('');
      continue;
    }
    const text = serializeBlock(b);
    const prev = blocks[i - 1];
    if (out.length && out[out.length - 1] !== '' && prev && (SPACED.has(prev.type ?? '') || SPACED.has(b.type ?? ''))) {
      out.push('');
    }
    out.push(text);
  }
  return out.join('\n').replace(/\n+$/, '\n');
}
