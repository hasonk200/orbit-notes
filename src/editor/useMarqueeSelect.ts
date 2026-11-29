import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { TextSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { BlockSelection, ITEM_TYPES, isBlockSelection, selectableChildren } from './extensions/BlockSelection';

/**
 * Notion / SiYuan-style rubber-band selection: drag from the page margins to pick blocks.
 *
 * The start point is kept in the scroll container's content coordinates, so scrolling with the
 * wheel (or the automatic scroll near the top and bottom edges) grows the selection instead of
 * dropping it. Block positions are measured once when the drag starts.
 */

export interface MarqueeBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface HitNode {
  pos: number;
  top: number;
  bottom: number;
  /** The block's own first line (for a list item) or header (for a group or toggle). */
  ownTop: number;
  ownBottom: number;
  children: HitNode[];
}

const IGNORE_SEL =
  'button, a, input, textarea, select, label, .block-gutter, .selection-block-bar, .block-sel-bar, .block-menu, .link-box, .table-bar, .note-outline, .zoom-bar, .callout-icon, .callout-tones, .task-check, .bg-head, .toggle-head, .obj-head, .obj-toolbar, .obj-props, .ai-notes-panel, .ctx-tasks-section, .backlinks';

const EDGE = 56;
const MAX_SPEED = 22;
const DRAG_THRESHOLD = 5;

/** The nearest ancestor that scrolls vertically (the pane on desktop), or the page itself. */
export function scrollParentOf(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return p;
  }
  return (document.scrollingElement as HTMLElement) ?? document.documentElement;
}

function viewportOf(scroller: HTMLElement) {
  if (scroller === document.scrollingElement || scroller === document.documentElement) {
    return { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight };
  }
  const r = scroller.getBoundingClientRect();
  // Leave the scrollbar out.
  return { top: r.top, left: r.left, right: r.left + scroller.clientWidth, bottom: r.top + scroller.clientHeight };
}

function elementOf(view: EditorView, pos: number): HTMLElement | null {
  const dom = view.nodeDOM(pos);
  return dom instanceof HTMLElement ? dom : (dom?.parentElement ?? null);
}

/** Measure every visible selectable block once, in the scroller's content coordinates. */
function measure(view: EditorView, toContentY: (clientY: number) => number): HitNode[] {
  const build = (node: Parameters<typeof selectableChildren>[0], pos: number): HitNode[] => {
    const out: HitNode[] = [];
    for (const c of selectableChildren(node, pos)) {
      const el = elementOf(view, c.pos);
      if (!el || !el.getClientRects().length) continue;
      const r = el.getBoundingClientRect();
      if (r.height <= 0) continue;
      const top = toContentY(r.top);
      const bottom = toContentY(r.bottom);
      const children = build(c.node, c.pos);
      let ownTop = top;
      let ownBottom = bottom;
      if (children.length) {
        let ownEl: Element | null = null;
        if (ITEM_TYPES.has(c.node.type.name)) ownEl = elementOf(view, c.pos + 1);
        else ownEl = el.querySelector('.bg-head, .toggle-head');
        if (ownEl) {
          const or = ownEl.getBoundingClientRect();
          ownTop = toContentY(or.top);
          ownBottom = toContentY(or.bottom);
        } else {
          ownBottom = children[0].top;
        }
      }
      out.push({ pos: c.pos, top, bottom, ownTop, ownBottom, children });
    }
    return out;
  };
  return build(view.state.doc, 0);
}

/** Notion's rule: touching a container's own line picks all of it, otherwise only the children touched. */
function collectHits(nodes: HitNode[], top: number, bottom: number, out: number[]) {
  for (const n of nodes) {
    if (n.bottom < top || n.top > bottom) continue;
    if (!n.children.length || (n.ownBottom >= top && n.ownTop <= bottom)) out.push(n.pos);
    else collectHits(n.children, top, bottom, out);
  }
}

export function useMarqueeSelect(editor: Editor | null, wrapRef: React.RefObject<HTMLDivElement | null>, enabled: boolean) {
  const [box, setBox] = useState<MarqueeBox | null>(null);
  const [dragging, setDragging] = useState(false);
  const draggingRef = useRef(false);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || !editor || !enabled || editor.isDestroyed) return;
    const host = (wrap.closest('.obj-page') as HTMLElement | null) ?? wrap;

    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0 || window.innerWidth <= 820 || editor.isDestroyed) return;
      const target = e.target as HTMLElement | null;
      if (!target || target.closest(IGNORE_SEL)) return;
      const view = editor.view;
      const pm = view.dom as HTMLElement;
      const pmRect = pm.getBoundingClientRect();
      const inMargin =
        e.clientX <= pmRect.left + 8 ||
        e.clientX >= pmRect.right - 8 ||
        e.clientY >= pmRect.bottom - 4 ||
        target === pm ||
        target === wrap ||
        target === host ||
        target.classList.contains('obj-inner') ||
        target.classList.contains('obj-editor');
      if (!inMargin) return;
      if (e.clientY < pmRect.top - 16 && target.closest('.obj-inner') && target !== host) return;

      const scroller = scrollParentOf(wrap);
      const scrollTarget: HTMLElement | Window = scroller === document.scrollingElement ? window : scroller;
      const vp = () => viewportOf(scroller);
      const toContentY = (clientY: number) => clientY - vp().top + scroller.scrollTop;
      const toContentX = (clientX: number) => clientX - vp().left + scroller.scrollLeft;
      const clampX = (x: number) => Math.min(Math.max(x, vp().left), vp().right);
      const clampY = (y: number) => Math.min(Math.max(y, vp().top), vp().bottom);

      const start = { x: toContentX(clampX(e.clientX)), y: toContentY(clampY(e.clientY)) };
      const pointer = { x: e.clientX, y: e.clientY };
      const prev = view.state.selection;
      const additive = (e.shiftKey || e.metaKey || e.ctrlKey) && isBlockSelection(prev);
      const base = additive ? (prev as BlockSelection).blocks : [];
      let tree: HitNode[] | null = null;
      let didDrag = false;
      let frame = 0;
      let lastKey = '';
      let anchorBlock: number | undefined;

      const update = () => {
        frame = 0;
        if (editor.isDestroyed || !tree) return;
        const cur = { x: toContentX(clampX(pointer.x)), y: toContentY(clampY(pointer.y)) };
        const top = Math.min(start.y, cur.y);
        const bottom = Math.max(start.y, cur.y);
        const left = Math.min(start.x, cur.x);
        const right = Math.max(start.x, cur.x);
        // Draw the box in the editor shell's coordinates, so it scrolls with the note.
        const wrapRect = wrap.getBoundingClientRect();
        const v = vp();
        const shellTop = wrapRect.top - v.top + scroller.scrollTop;
        const shellLeft = wrapRect.left - v.left + scroller.scrollLeft;
        setBox({ left: left - shellLeft, top: top - shellTop, width: right - left, height: bottom - top });

        const pmR = pm.getBoundingClientRect();
        const pmLeft = toContentX(pmR.left);
        const pmRight = toContentX(pmR.right);
        const hits: number[] = [];
        if (!(right < pmLeft - 240 || left > pmRight + 240)) collectHits(tree, top, bottom, hits);
        const blocks = [...base, ...hits];
        const key = blocks.join(',');
        if (key === lastKey) return;
        lastKey = key;
        if (anchorBlock == null && hits.length) anchorBlock = start.y <= cur.y ? hits[0] : hits[hits.length - 1];
        const head = hits.length ? (start.y <= cur.y ? hits[hits.length - 1] : hits[0]) : undefined;
        const sel = BlockSelection.create(view.state.doc, blocks, anchorBlock, head);
        const tr = view.state.tr.setSelection(sel ?? TextSelection.near(view.state.selection.$head));
        view.dispatch(tr.setMeta('addToHistory', false));
      };
      const schedule = () => {
        if (!frame) frame = requestAnimationFrame(update);
      };

      // Keep scrolling while the pointer rests near (or beyond) the top or bottom edge.
      let autoFrame = 0;
      const autoScroll = () => {
        autoFrame = 0;
        if (!didDrag) return;
        const v = vp();
        let dy = 0;
        if (pointer.y < v.top + EDGE) dy = -MAX_SPEED * Math.min(1, (v.top + EDGE - pointer.y) / EDGE);
        else if (pointer.y > v.bottom - EDGE) dy = MAX_SPEED * Math.min(1, (pointer.y - (v.bottom - EDGE)) / EDGE);
        if (dy) {
          const before = scroller.scrollTop;
          scroller.scrollTop = before + dy;
          if (scroller.scrollTop !== before) schedule();
        }
        autoFrame = requestAnimationFrame(autoScroll);
      };

      const onScroll = () => schedule();

      const onMove = (me: MouseEvent) => {
        pointer.x = me.clientX;
        pointer.y = me.clientY;
        if (!didDrag) {
          if (Math.hypot(me.clientX - e.clientX, me.clientY - e.clientY) < DRAG_THRESHOLD) return;
          didDrag = true;
          draggingRef.current = true;
          setDragging(true);
          document.body.classList.add('is-marquee-selecting');
          window.getSelection()?.removeAllRanges();
          tree = measure(view, toContentY);
          scrollTarget.addEventListener('scroll', onScroll, { passive: true });
          autoFrame = requestAnimationFrame(autoScroll);
        }
        me.preventDefault();
        schedule();
      };

      const finish = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        window.removeEventListener('blur', onUp);
        scrollTarget.removeEventListener('scroll', onScroll);
        cancelAnimationFrame(autoFrame);
        document.body.classList.remove('is-marquee-selecting');
      };

      const onUp = () => {
        finish();
        if (didDrag) {
          cancelAnimationFrame(frame);
          update();
          draggingRef.current = false;
          setDragging(false);
          setBox(null);
          if (!editor.isDestroyed && isBlockSelection(editor.state.selection)) {
            editor.view.focus();
          }
          // The mouseup would otherwise click whatever is under the pointer (and clear the selection).
          const eatClick = (ce: MouseEvent) => {
            ce.preventDefault();
            ce.stopPropagation();
          };
          window.addEventListener('click', eatClick, { capture: true, once: true });
          window.setTimeout(() => window.removeEventListener('click', eatClick, true), 80);
        } else if (!editor.isDestroyed && isBlockSelection(editor.state.selection)) {
          // A plain click on empty space lets go of the selected blocks.
          const sel = editor.state.selection;
          editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(sel.$head)));
        }
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      window.addEventListener('blur', onUp);
    };

    host.addEventListener('mousedown', onMouseDown);
    return () => host.removeEventListener('mousedown', onMouseDown);
  }, [editor, enabled, wrapRef]);

  return { box, dragging, draggingRef };
}
