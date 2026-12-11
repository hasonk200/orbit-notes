import { Redo2, Undo2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { editorKey, useNoteEditors } from '../editor/noteEditors';
import { usePane } from '../store/pane';
import { useT } from '../store/uiStore';

/**
 * Undo / redo for a note's text, for the desktop toolbar (the phone has them in the keyboard toolbar).
 * Greyed out when there is nothing to undo or redo. Same as Ctrl+Z and Ctrl+Y inside the note.
 */
export function UndoRedoButtons({ objectId }: { objectId: string }) {
  const tr = useT();
  const { pane } = usePane();
  const editor = useNoteEditors((s) => s.editors[editorKey(objectId, pane)] ?? s.editors[editorKey(objectId, 'main')]);
  const [, force] = useState(0);

  useEffect(() => {
    if (!editor) return;
    const refresh = () => force((n) => n + 1);
    editor.on('transaction', refresh);
    return () => {
      editor.off('transaction', refresh);
    };
  }, [editor]);

  const live = !!editor && !editor.isDestroyed && editor.isEditable;
  const canUndo = live && editor.can().undo();
  const canRedo = live && editor.can().redo();
  // Keep the cursor where it was: the button must not take focus from the note.
  const keep = (e: React.MouseEvent) => e.preventDefault();
  return (
    <>
      <button
        type="button"
        className="icon-btn"
        title={tr('Undo (Ctrl+Z)')}
        aria-label={tr('Undo')}
        disabled={!canUndo}
        onMouseDown={keep}
        onClick={() => editor?.chain().focus().undo().run()}
      >
        <Undo2 size={16} />
      </button>
      <button
        type="button"
        className="icon-btn"
        title={tr('Redo (Ctrl+Y)')}
        aria-label={tr('Redo')}
        disabled={!canRedo}
        onMouseDown={keep}
        onClick={() => editor?.chain().focus().redo().run()}
      >
        <Redo2 size={16} />
      </button>
    </>
  );
}
