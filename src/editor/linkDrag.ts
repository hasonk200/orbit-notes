import type { EditorView } from '@tiptap/pm/view';

/**
 * The `[[link]]` pill being dragged, so a drop in the same editor moves it instead of copying it.
 * Pills start their own drag (for calendar days), which keeps ProseMirror from tracking the move.
 */
let current: { view: EditorView; from: number; size: number; id: string } | null = null;

export function startLinkDrag(view: EditorView, from: number, size: number, id: string) {
  current = { view, from, size, id };
}

export function endLinkDrag() {
  current = null;
}

/** The dragged pill's range when it lives in `view` and still holds the link `id`. */
export function draggedLinkIn(view: EditorView, id: string): { from: number; to: number } | null {
  if (!current || current.view !== view || current.id !== id) return null;
  const node = view.state.doc.nodeAt(current.from);
  if (!node || node.type.name !== 'objectLink' || node.attrs.id !== id || node.nodeSize !== current.size) return null;
  return { from: current.from, to: current.from + current.size };
}
