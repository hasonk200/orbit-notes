import { useT } from '../store/uiStore';
import type { Editor } from '@tiptap/react';
import { GripVertical, Plus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BlockSelection, blocksBetween, isBlockSelection } from './extensions/BlockSelection';
import { BlockMenu } from './BlockSelectionUI';
import { useData } from '../store/dataStore';

interface HoveredBlock {
  index: number;
  top: number;
}

interface DropIndicator {
  index: number; // target insertion index (0..childCount)
  top: number;
}

function topLevelBlocks(editor: Editor) {
  const blocks: { pos: number; size: number; index: number }[] = [];
  let pos = 0;
  for (let i = 0; i < editor.state.doc.childCount; i++) {
    const child = editor.state.doc.child(i);
    blocks.push({ pos, size: child.nodeSize, index: i });
    pos += child.nodeSize;
  }
  return blocks;
}

/** Move `count` top-level blocks starting at `fromIdx` so they land before `toInsertIdx`; keeps them selected if they were. */
function moveTopLevelBlocks(editor: Editor, fromIdx: number, count: number, toInsertIdx: number) {
  const blocks = topLevelBlocks(editor);
  if (fromIdx < 0 || fromIdx + count > blocks.length) return;
  if (toInsertIdx >= fromIdx && toInsertIdx <= fromIdx + count) return;
  const { doc } = editor.state;
  const nodes = Array.from({ length: count }, (_, i) => doc.child(fromIdx + i));
  const start = blocks[fromIdx].pos;
  const end = blocks[fromIdx + count - 1].pos + blocks[fromIdx + count - 1].size;
  const tr = editor.state.tr;
  let newStart: number;
  if (toInsertIdx > fromIdx) {
    const targetPos = toInsertIdx >= blocks.length ? doc.content.size : blocks[toInsertIdx].pos;
    tr.insert(targetPos, nodes);
    tr.delete(start, end);
    newStart = targetPos - (end - start);
  } else {
    const targetPos = blocks[toInsertIdx].pos;
    tr.delete(start, end);
    tr.insert(targetPos, nodes);
    newStart = targetPos;
  }
  if (isBlockSelection(editor.state.selection)) {
    const starts: number[] = [];
    let p = newStart;
    for (const n of nodes) {
      starts.push(p);
      p += n.nodeSize;
    }
    const sel = BlockSelection.create(tr.doc, starts);
    if (sel) tr.setSelection(sel);
  }
  editor.view.dispatch(tr.scrollIntoView());
}

/** The selected blocks as a run of neighbouring top-level blocks, if that is what they are. */
function selectedTopRun(editor: Editor): { first: number; count: number } | null {
  const sel = editor.state.selection;
  if (!isBlockSelection(sel)) return null;
  const blocks = topLevelBlocks(editor);
  const idxs = sel.blocks.map((p) => blocks.findIndex((b) => b.pos === p));
  if (idxs.some((i) => i < 0) || idxs.some((i, k) => k > 0 && i !== idxs[k - 1] + 1)) return null;
  return { first: idxs[0], count: idxs.length };
}

/** Return the note id when a dragged block holds a single `[[objectLink]]`, so it can be dropped onto a calendar day. */
function blockObjectId(editor: Editor, fromIdx: number, count: number): string | null {
  if (count !== 1) return null;
  const blk = editor.state.doc.child(fromIdx);
  if (!blk) return null;
  const ids: string[] = [];
  blk.descendants((n) => {
    if (n.type.name === 'objectLink' && n.attrs?.id) ids.push(String(n.attrs.id));
  });
  return ids.length === 1 ? ids[0] : null;
}

export function BlockDragHandle({
  editor,
  containerRef,
}: {
  editor: Editor | null;
  containerRef: React.RefObject<HTMLDivElement | null>;
}) {
  const tr = useT();
  const [hovered, setHovered] = useState<HoveredBlock | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const [dropInd, setDropInd] = useState<DropIndicator | null>(null);
  const gripRef = useRef<HTMLButtonElement>(null);
  const draggingRef = useRef<number | null>(null);
  const dragCountRef = useRef(1);
  const hideTimer = useRef<number>(0);

  const getPmChildren = useCallback((): HTMLElement[] => {
    const pm = containerRef.current?.querySelector('.ProseMirror') as HTMLElement | null;
    if (!pm) return [];
    return Array.from(pm.children) as HTMLElement[];
  }, [containerRef]);

  useEffect(() => {
    const wrap = containerRef.current;
    if (!wrap || !editor || !editor.isEditable) return;

    const onMouseMove = (e: MouseEvent) => {
      if (draggingRef.current !== null || menuOpen) return;
      const kids = getPmChildren();
      if (!kids.length) return;
      const wrapRect = wrap.getBoundingClientRect();
      const y = e.clientY;
      let matchIdx = -1;
      for (let i = 0; i < kids.length; i++) {
        const r = kids[i].getBoundingClientRect();
        if (y >= r.top - 4 && y <= r.bottom + 4) {
          matchIdx = i;
          break;
        }
      }
      if (matchIdx >= 0) {
        window.clearTimeout(hideTimer.current);
        const r = kids[matchIdx].getBoundingClientRect();
        setHovered({ index: matchIdx, top: r.top - wrapRect.top + 3 });
      }
    };

    const onMouseLeave = () => {
      if (draggingRef.current !== null || menuOpen) return;
      hideTimer.current = window.setTimeout(() => setHovered(null), 180);
    };

    const onDragOver = (e: DragEvent) => {
      if (draggingRef.current === null) return;
      if (
        (e.target as HTMLElement | null)?.closest?.('.cal-block .month-cell') &&
        e.dataTransfer?.types?.includes('application/x-orbit-object')
      ) {
        setDropInd(null);
        return;
      }
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      const kids = getPmChildren();
      if (!kids.length) return;
      const wrapRect = wrap.getBoundingClientRect();
      const y = e.clientY;

      let insertIdx = kids.length;
      let lineTop = kids[kids.length - 1].getBoundingClientRect().bottom - wrapRect.top + 2;
      for (let i = 0; i < kids.length; i++) {
        const r = kids[i].getBoundingClientRect();
        if (y < r.top + r.height / 2) {
          insertIdx = i;
          lineTop = r.top - wrapRect.top - 2;
          break;
        }
      }
      setDropInd({ index: insertIdx, top: lineTop });
    };

    const onDrop = (e: DragEvent) => {
      if (draggingRef.current === null) return;
      if (
        (e.target as HTMLElement | null)?.closest?.('.cal-block .month-cell') &&
        e.dataTransfer?.types?.includes('application/x-orbit-object')
      ) {
        draggingRef.current = null;
        setDraggingIdx(null);
        setDropInd(null);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const from = draggingRef.current;
      const kids = getPmChildren();
      const y = e.clientY;
      let insertIdx = kids.length;
      for (let i = 0; i < kids.length; i++) {
        const r = kids[i].getBoundingClientRect();
        if (y < r.top + r.height / 2) {
          insertIdx = i;
          break;
        }
      }
      draggingRef.current = null;
      setDraggingIdx(null);
      setDropInd(null);
      moveTopLevelBlocks(editor, from, dragCountRef.current, insertIdx);
    };

    wrap.addEventListener('mousemove', onMouseMove);
    wrap.addEventListener('mouseleave', onMouseLeave);
    wrap.addEventListener('dragover', onDragOver);
    wrap.addEventListener('drop', onDrop, true);
    return () => {
      window.clearTimeout(hideTimer.current);
      wrap.removeEventListener('mousemove', onMouseMove);
      wrap.removeEventListener('mouseleave', onMouseLeave);
      wrap.removeEventListener('dragover', onDragOver);
      wrap.removeEventListener('drop', onDrop, true);
    };
  }, [containerRef, editor, getPmChildren, menuOpen]);

  if (!editor || !editor.isEditable) return null;

  const insertBelow = () => {
    if (!hovered) return;
    const blocks = topLevelBlocks(editor);
    const blk = blocks[hovered.index];
    if (!blk) return;
    const insertPos = blk.pos + blk.size;
    editor
      .chain()
      .focus()
      .insertContentAt(insertPos, { type: 'paragraph' })
      .setTextSelection(insertPos + 1)
      .insertContent('/')
      .run();
  };

  /** Click on the grip: select the block (Shift extends, Ctrl/Cmd adds) and open the block menu. */
  const onGripClick = (e: React.MouseEvent) => {
    if (!hovered) return;
    const blk = topLevelBlocks(editor)[hovered.index];
    if (!blk) return;
    const { state, view } = editor;
    const sel = state.selection;
    const current = isBlockSelection(sel) ? sel.blocks : [];
    let next: BlockSelection | null;
    if (e.shiftKey && isBlockSelection(sel)) next = BlockSelection.create(state.doc, blocksBetween(view, sel.anchorBlock, blk.pos), sel.anchorBlock, blk.pos);
    else if ((e.metaKey || e.ctrlKey) && isBlockSelection(sel)) {
      const has = current.includes(blk.pos);
      next = BlockSelection.create(state.doc, has ? current.filter((p) => p !== blk.pos) : [...current, blk.pos], sel.anchorBlock, blk.pos);
    } else if (current.includes(blk.pos)) next = sel as BlockSelection;
    else next = BlockSelection.create(state.doc, [blk.pos]);
    if (!next) return;
    if (next !== sel) view.dispatch(state.tr.setSelection(next));
    view.focus();
    setMenuOpen(!e.shiftKey && !(e.metaKey || e.ctrlKey) ? !menuOpen || next !== sel : false);
  };

  return (
    <>
      {hovered && (
        <div
          className={`block-gutter${draggingIdx !== null ? ' is-dragging' : ''}`}
          style={{ top: hovered.top }}
          onMouseEnter={() => window.clearTimeout(hideTimer.current)}
        >
          <button type="button" className="gutter-btn" title={tr('Insert block below (/)')} onClick={insertBelow}>
            <Plus size={14} />
          </button>
          <button
            ref={gripRef}
            type="button"
            className="gutter-btn gutter-grip"
            draggable
            title={tr('Drag to reorder · Click for block actions')}
            onDragStart={(e) => {
              const run = selectedTopRun(editor);
              const inRun = run && hovered.index >= run.first && hovered.index < run.first + run.count;
              draggingRef.current = inRun ? run.first : hovered.index;
              dragCountRef.current = inRun ? run.count : 1;
              setDraggingIdx(hovered.index);
              setMenuOpen(false);
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/orbit-block', String(hovered.index));
              const oid = blockObjectId(editor, draggingRef.current, dragCountRef.current);
              if (oid) {
                e.dataTransfer.setData('application/x-orbit-object', oid);
                const obj = useData.getState().objects.find((o) => o.id === oid && !o.deletedAt);
                if (obj?.typeId) e.dataTransfer.setData(`application/x-orbit-type-${obj.typeId.toLowerCase()}`, '1');
              }
            }}
            onDragEnd={() => {
              draggingRef.current = null;
              setDraggingIdx(null);
              setDropInd(null);
            }}
            onClick={onGripClick}
          >
            <GripVertical size={14} />
          </button>
        </div>
      )}
      {dropInd && <div className="block-drop-line" style={{ top: dropInd.top }} />}
      {menuOpen && hovered && isBlockSelection(editor.state.selection) && (
        <BlockMenu editor={editor} anchor={gripRef.current} onClose={() => setMenuOpen(false)} />
      )}
    </>
  );
}
