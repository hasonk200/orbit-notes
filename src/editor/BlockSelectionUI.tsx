import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import type { EditorState } from '@tiptap/pm/state';
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Copy,
  CopyPlus,
  FileCode,
  IndentDecrease,
  IndentIncrease,
  Layers,
  MoreHorizontal,
  Scissors,
  Trash2,
  Ungroup,
  X,
} from 'lucide-react';
import { Popover } from '../components/Popover';
import { ActionSheet, type MenuAction } from '../mobile/BottomSheet';
import { useT } from '../store/uiStore';
import {
  BlockSelection,
  copySelectedBlocks,
  deleteSelectedBlocks,
  duplicateSelectedBlocks,
  groupSelectedBlocks,
  indentSelectedBlocks,
  inSelectMode,
  isBlockSelection,
  moveSelectedBlocks,
  runBlockCommand,
  selectAllBlocks,
  selectedGroup,
  selectionIsListItems,
  setSelectMode,
  ungroupSelectedBlock,
  visibleFlatBlocks,
} from './extensions/BlockSelection';
import { scrollParentOf } from './useMarqueeSelect';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
/** Shortcut text the way each platform writes it (⌘⇧↑ on a Mac, Ctrl+Shift+↑ elsewhere). */
export function keys(...parts: ('Mod' | 'Shift' | 'Alt' | string)[]) {
  if (isMac) return parts.map((p) => (p === 'Mod' ? '⌘' : p === 'Shift' ? '⇧' : p === 'Alt' ? '⌥' : p)).join('');
  return parts.map((p) => (p === 'Mod' ? 'Ctrl' : p)).join('+');
}

/** Re-render whenever the editor's state changes, returning the current block selection (if any). */
export function useBlockSelection(editor: Editor | null) {
  const [, force] = useState(0);
  useEffect(() => {
    if (!editor) return;
    const bump = () => force((n) => n + 1);
    editor.on('transaction', bump);
    return () => {
      editor.off('transaction', bump);
    };
  }, [editor]);
  const state = editor && !editor.isDestroyed ? editor.state : null;
  return {
    sel: state && isBlockSelection(state.selection) ? (state.selection as BlockSelection) : null,
    mode: state ? inSelectMode(state) : false,
  };
}

function elementAt(editor: Editor, pos: number): HTMLElement | null {
  const dom = editor.view.nodeDOM(pos);
  return dom instanceof HTMLElement ? dom : (dom?.parentElement ?? null);
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The tint behind selected blocks: one soft rounded band for each run of blocks that sit
 * next to each other, drawn in the editor shell so it scrolls with the note.
 */
export function BlockSelectionLayer({ editor, wrapRef }: { editor: Editor | null; wrapRef: React.RefObject<HTMLDivElement | null> }) {
  const [boxes, setBoxes] = useState<Box[]>([]);

  useEffect(() => {
    if (!editor) return;
    let frame = 0;
    const compute = () => {
      frame = 0;
      const wrap = wrapRef.current;
      if (!wrap || editor.isDestroyed) return;
      const sel = editor.state.selection;
      if (!isBlockSelection(sel)) {
        setBoxes((b) => (b.length ? [] : b));
        return;
      }
      const w = wrap.getBoundingClientRect();
      // Blocks with no unselected block between them share one band, even across a heading's margin.
      const flat = visibleFlatBlocks(editor.view);
      const rects: (Box & { from: number; to: number })[] = [];
      for (const r of sel.ranges) {
        const el = elementAt(editor, r.$from.pos);
        if (!el || !el.getClientRects().length) continue;
        const b = el.getBoundingClientRect();
        if (b.height <= 0) continue;
        rects.push({ left: b.left - w.left, top: b.top - w.top, width: b.width, height: b.height, from: r.$from.pos, to: r.$to.pos });
      }
      const nextAfter = (to: number) => flat.find((p) => p >= to);
      const merged: (Box & { to: number })[] = [];
      for (const r of rects) {
        const last = merged[merged.length - 1];
        const touching = last && r.top <= last.top + last.height + 14;
        const adjacent = last && nextAfter(last.to) === r.from && r.top - (last.top + last.height) < 64;
        if (last && (touching || adjacent) && r.left < last.left + last.width && r.left + r.width > last.left) {
          const left = Math.min(last.left, r.left);
          const right = Math.max(last.left + last.width, r.left + r.width);
          const bottom = Math.max(last.top + last.height, r.top + r.height);
          last.left = left;
          last.width = right - left;
          last.height = bottom - last.top;
          last.to = r.to;
        } else merged.push({ ...r });
      }
      const PAD_X = 6;
      const PAD_Y = 3;
      setBoxes(merged.map((b) => ({ left: b.left - PAD_X, top: b.top - PAD_Y, width: b.width + PAD_X * 2, height: b.height + PAD_Y * 2 })));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(compute);
    };
    editor.on('transaction', schedule);
    const ro = new ResizeObserver(schedule);
    ro.observe(editor.view.dom);
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      editor.off('transaction', schedule);
      ro.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [editor, wrapRef]);

  return (
    <>
      {boxes.map((b, i) => (
        <div key={i} className="block-sel-rect" style={{ left: b.left, top: b.top, width: b.width, height: b.height }} aria-hidden="true" />
      ))}
    </>
  );
}

/** Copy with a short "copied" check on the button that did it. */
function useCopy(editor: Editor) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = useCallback(
    async (markdownOnly = false) => {
      const ok = await copySelectedBlocks(editor.view, markdownOnly);
      if (!ok) return false;
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1400);
      return true;
    },
    [editor],
  );
  return { copied, copy };
}

type Cmd = (s: EditorState, d: ((tr: import('@tiptap/pm/state').Transaction) => void) | undefined) => boolean;

/** Every action that works on the selected blocks, shared by the bar, the menu and the phone sheet. */
function useBlockActions(editor: Editor, after?: () => void) {
  const run = (cmd: Cmd) => () => {
    runBlockCommand(editor, cmd);
    after?.();
  };
  const group = selectedGroup(editor.state);
  return {
    group,
    listItems: selectionIsListItems(editor.state),
    duplicate: run(duplicateSelectedBlocks),
    remove: run(deleteSelectedBlocks),
    groupOrUngroup: run((s, d) => (group ? ungroupSelectedBlock(s, d) : groupSelectedBlocks(s, d))),
    moveUp: run((s, d) => moveSelectedBlocks(s, d, -1)),
    moveDown: run((s, d) => moveSelectedBlocks(s, d, 1)),
    indent: run((s, d) => indentSelectedBlocks(s, d, true)),
    outdent: run((s, d) => indentSelectedBlocks(s, d, false)),
    toggleCollapse: () => {
      if (!group) return;
      editor.view.dispatch(editor.state.tr.setNodeMarkup(group.pos, undefined, { ...group.node.attrs, collapsed: !group.node.attrs.collapsed }));
      after?.();
    },
    selectAll: () => {
      selectAllBlocks(editor.view);
      after?.();
    },
  };
}

/** The block menu (from the bar's ⋯, a right-click, or the drag handle), like SiYuan's, with shortcuts on the right. */
export function BlockMenu({ editor, anchor, rect, onClose }: { editor: Editor; anchor?: HTMLElement | null; rect?: DOMRect | null; onClose: () => void }) {
  const tr = useT();
  const a = useBlockActions(editor, onClose);
  const { copy } = useCopy(editor);
  if (!isBlockSelection(editor.state.selection)) return null;
  const item = (icon: React.ReactNode, label: string, onClick: () => void, shortcut?: string, danger?: boolean) => (
    <button type="button" className={danger ? 'danger' : undefined} onClick={onClick}>
      {icon}
      <span className="block-menu-label">{label}</span>
      {shortcut && <kbd>{shortcut}</kbd>}
    </button>
  );
  return (
    <Popover anchor={anchor} rect={rect} onClose={onClose} className="block-menu block-sel-menu">
      <div onMouseDown={(e) => e.preventDefault()}>
        {item(<Copy size={15} />, tr('Copy'), () => void copy().then(onClose), keys('Mod', 'C'))}
        {item(<FileCode size={15} />, tr('Copy as Markdown'), () => void copy(true).then(onClose))}
        {item(
          <Scissors size={15} />,
          tr('Cut'),
          () =>
            void copy().then((ok) => {
              if (ok) runBlockCommand(editor, deleteSelectedBlocks);
              onClose();
            }),
          keys('Mod', 'X'),
        )}
        {item(<CopyPlus size={15} />, tr('Duplicate blocks'), a.duplicate, keys('Mod', 'D'))}
        <div className="block-menu-sep" />
        {item(<ArrowUp size={15} />, tr('Move up'), a.moveUp, keys('Mod', 'Shift', '↑'))}
        {item(<ArrowDown size={15} />, tr('Move down'), a.moveDown, keys('Mod', 'Shift', '↓'))}
        {a.listItems && item(<IndentIncrease size={15} />, tr('Indent'), a.indent, 'Tab')}
        {a.listItems && item(<IndentDecrease size={15} />, tr('Outdent'), a.outdent, keys('Shift', 'Tab'))}
        <div className="block-menu-sep" />
        {a.group
          ? item(<Ungroup size={15} />, tr('Ungroup block'), a.groupOrUngroup, keys('Mod', 'Alt', 'G'))
          : item(<Layers size={15} />, tr('Group into block'), a.groupOrUngroup, keys('Mod', 'Alt', 'G'))}
        {a.group &&
          item(
            a.group.node.attrs.collapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />,
            a.group.node.attrs.collapsed ? tr('Expand') : tr('Collapse'),
            a.toggleCollapse,
          )}
        {item(<CheckCheck size={15} />, tr('Select all'), a.selectAll, keys('Mod', 'A'))}
        <div className="block-menu-sep" />
        {item(<Trash2 size={15} />, tr('Delete'), a.remove, isMac ? '⌫' : 'Del', true)}
      </div>
    </Popover>
  );
}

/**
 * The small floating bar over the selected blocks (desktop). It follows the selection and
 * sticks to the top of the pane while the first selected block is scrolled out of view.
 */
export function BlockSelectionBar({
  editor,
  wrapRef,
  hidden,
}: {
  editor: Editor;
  wrapRef: React.RefObject<HTMLDivElement | null>;
  hidden: boolean;
}) {
  const tr = useT();
  const { sel } = useBlockSelection(editor);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [menu, setMenu] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const a = useBlockActions(editor);
  const { copied, copy } = useCopy(editor);
  const blocksKey = sel ? sel.blocks.join(',') : '';

  const place = useCallback(() => {
    const wrap = wrapRef.current;
    const s = editor.state.selection;
    if (!wrap || editor.isDestroyed || !isBlockSelection(s)) return setPos(null);
    const first = elementAt(editor, s.blocks[0]);
    const last = elementAt(editor, s.blocks[s.blocks.length - 1]);
    if (!first || !last) return setPos(null);
    const w = wrap.getBoundingClientRect();
    const fr = first.getBoundingClientRect();
    const lr = last.getBoundingClientRect();
    const scroller = scrollParentOf(wrap);
    const vpTop = scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top;
    const barH = barRef.current?.offsetHeight ?? 38;
    const barW = barRef.current?.offsetWidth ?? 320;
    const want = fr.top - w.top - barH - 10;
    const stickTop = vpTop - w.top + 8;
    const top = Math.min(Math.max(want, stickTop), lr.bottom - w.top - barH);
    // Sit at the right end of the selection, where it covers the least text.
    const right = Math.max(fr.right, lr.right) - w.left + 6;
    const left = Math.max(-8, Math.min(right - barW, w.width - barW));
    setPos({ top, left });
  }, [editor, wrapRef]);

  useLayoutEffect(() => {
    if (!sel || hidden) return;
    place();
  }, [blocksKey, hidden, place, sel]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!sel || hidden || !wrap) return;
    const scroller = scrollParentOf(wrap);
    const target: HTMLElement | Window = scroller === document.scrollingElement ? window : scroller;
    let frame = 0;
    const onScroll = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          place();
        });
    };
    target.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    editor.on('transaction', onScroll);
    return () => {
      cancelAnimationFrame(frame);
      target.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      editor.off('transaction', onScroll);
    };
  }, [editor, hidden, place, sel, wrapRef]);

  useEffect(() => {
    if (!sel) setMenu(false);
  }, [sel]);

  if (!sel || hidden) return null;
  const count = sel.ranges.length;
  const btn = (label: string, icon: React.ReactNode, onClick: () => void, extra?: string) => (
    <button type="button" className={`bsb-btn${extra ? ' ' + extra : ''}`} title={label} aria-label={label} onClick={onClick}>
      {icon}
    </button>
  );
  return (
    <>
      <div
        ref={barRef}
        className="block-sel-bar"
        style={pos ? { top: pos.top, left: pos.left } : { visibility: 'hidden' }}
        onMouseDown={(e) => e.preventDefault()}
        role="toolbar"
        aria-label={tr('{count} selected', { count })}
      >
        <span className="bsb-count">{tr('{count} selected', { count })}</span>
        <span className="bsb-sep" />
        {btn(`${tr('Copy')} (${keys('Mod', 'C')})`, copied ? <Check size={15} /> : <Copy size={15} />, () => void copy(), copied ? 'is-done' : undefined)}
        {btn(`${tr('Duplicate blocks')} (${keys('Mod', 'D')})`, <CopyPlus size={15} />, a.duplicate)}
        {a.group
          ? btn(`${tr('Ungroup block')} (${keys('Mod', 'Alt', 'G')})`, <Ungroup size={15} />, a.groupOrUngroup)
          : btn(`${tr('Group into block')} (${keys('Mod', 'Alt', 'G')})`, <Layers size={15} />, a.groupOrUngroup)}
        {btn(`${tr('Delete')} (${isMac ? '⌫' : 'Del'})`, <Trash2 size={15} />, a.remove, 'danger')}
        <button
          ref={moreRef}
          type="button"
          className={`bsb-btn${menu ? ' is-open' : ''}`}
          title={tr('More actions')}
          aria-label={tr('More actions')}
          aria-expanded={menu}
          onClick={() => setMenu((v) => !v)}
        >
          <MoreHorizontal size={15} />
        </button>
        <span className="bsb-sep" />
        {btn(`${tr('Clear')} (Esc)`, <X size={14} />, () => {
          const s = editor.state.selection;
          if (isBlockSelection(s)) editor.commands.setTextSelection(s.$head.pos);
          editor.commands.blur();
        })}
      </div>
      {menu && <BlockMenu editor={editor} anchor={moreRef.current} onClose={() => setMenu(false)} />}
    </>
  );
}

/** The phone's floating pill while "select blocks" mode is on. */
export function MobileBlockSelectBar({ editor }: { editor: Editor }) {
  const tr = useT();
  const { sel, mode } = useBlockSelection(editor);
  const [sheet, setSheet] = useState(false);
  const exit = () => setSelectMode(editor, false);
  const a = useBlockActions(editor);
  const { copied, copy } = useCopy(editor);
  if (!mode) return null;
  const count = sel?.ranges.length ?? 0;
  const done = (fn: () => void) => () => {
    fn();
    setSelectMode(editor, false);
  };
  const btn = (label: string, icon: React.ReactNode, onClick: () => void, extra?: string) => (
    <button type="button" className={`kb-btn${extra ? ' ' + extra : ''}`} aria-label={label} title={label} disabled={!count} onClick={onClick}>
      {icon}
    </button>
  );
  const sheetActions: MenuAction[] = [
    { key: 'up', icon: <ArrowUp size={20} />, label: tr('Move up'), onClick: a.moveUp },
    { key: 'down', icon: <ArrowDown size={20} />, label: tr('Move down'), onClick: a.moveDown },
    ...(a.listItems
      ? [
          { key: 'in', icon: <IndentIncrease size={20} />, label: tr('Indent'), onClick: a.indent },
          { key: 'out', icon: <IndentDecrease size={20} />, label: tr('Outdent'), onClick: a.outdent },
        ]
      : []),
    { key: 'all', group: 1, icon: <CheckCheck size={20} />, label: tr('Select all'), onClick: a.selectAll },
    { key: 'md', group: 1, icon: <FileCode size={20} />, label: tr('Copy as Markdown'), onClick: () => void copy(true) },
    {
      key: 'cut',
      group: 1,
      icon: <Scissors size={20} />,
      label: tr('Cut'),
      onClick: () =>
        void copy().then((ok) => {
          if (ok) done(() => runBlockCommand(editor, deleteSelectedBlocks))();
        }),
    },
  ];
  return (
    <>
      <div className="kb-bar mbs-bar" role="toolbar" aria-label={tr('Select blocks')}>
        <div className="kb-pill mbs-pill">
          <span className="mbs-count">{count ? tr('{count} selected', { count }) : tr('Tap blocks to select')}</span>
          {btn(tr('Copy'), copied ? <Check size={19} /> : <Copy size={19} />, () => void copy(), copied ? 'is-done' : undefined)}
          {btn(tr('Duplicate blocks'), <CopyPlus size={19} />, done(a.duplicate))}
          {btn(a.group ? tr('Ungroup block') : tr('Group into block'), a.group ? <Ungroup size={19} /> : <Layers size={19} />, done(a.groupOrUngroup))}
          {btn(tr('Delete'), <Trash2 size={19} />, done(a.remove), 'danger')}
          {btn(tr('More actions'), <MoreHorizontal size={19} />, () => setSheet(true))}
        </div>
        <div className="kb-pill kb-done">
          <button type="button" className="kb-btn mbs-done" aria-label={tr('Done selecting')} title={tr('Done selecting')} onClick={exit}>
            <Check size={19} />
          </button>
        </div>
      </div>
      {sheet && <ActionSheet actions={sheetActions} onClose={() => setSheet(false)} label={tr('More actions')} />}
    </>
  );
}
