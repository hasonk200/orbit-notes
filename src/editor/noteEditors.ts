import { create } from 'zustand';
import type { Editor } from '@tiptap/react';

/** The open editor of each note, by note id, so toolbars outside the editor (undo / redo) can act on it. */
export const useNoteEditors = create<{ editors: Record<string, Editor> }>(() => ({ editors: {} }));

/** Called by ObjectEditor when its editor is ready; the returned function forgets it again. */
export function registerNoteEditor(id: string, editor: Editor) {
  useNoteEditors.setState((s) => ({ editors: { ...s.editors, [id]: editor } }));
  return () =>
    useNoteEditors.setState((s) => {
      if (s.editors[id] !== editor) return s;
      const { [id]: _gone, ...rest } = s.editors;
      return { editors: rest };
    });
}
