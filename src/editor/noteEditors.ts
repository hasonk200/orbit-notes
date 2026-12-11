import { create } from 'zustand';
import type { Editor } from '@tiptap/react';

export const editorKey = (id: string, pane = 'main') => `${pane}:${id}`;

/** The open editor of each note per pane, so toolbars outside the editor (undo / redo) act on the right split pane. */
export const useNoteEditors = create<{ editors: Record<string, Editor> }>(() => ({ editors: {} }));

/** Called by ObjectEditor when its editor is ready; the returned function forgets it again. */
export function registerNoteEditor(id: string, editor: Editor, pane = 'main') {
  const key = editorKey(id, pane);
  useNoteEditors.setState((s) => ({ editors: { ...s.editors, [key]: editor } }));
  return () =>
    useNoteEditors.setState((s) => {
      if (s.editors[key] !== editor) return s;
      const { [key]: _gone, ...rest } = s.editors;
      return { editors: rest };
    });
}
