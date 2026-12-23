import { typeLabel } from '../../lib/typeLabels';
import { includesText, normalizeText } from '../../lib/search';
import { getT, MANAGE_TYPES, useT, useUI } from '../../store/uiStore';
import { mergeAttributes, Node } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react';
import { PluginKey } from '@tiptap/pm/state';
import Suggestion, { exitSuggestion } from '@tiptap/suggestion';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, Trash2, Unlink } from 'lucide-react';
import { displayTitle, useData, useObject } from '../../store/dataStore';
import { objPath, useOpen } from '../../store/pane';
import { createObject, getOrCreateDayNote, softDelete } from '../../db/indexers';
import { askConfirm } from '../../components/ConfirmDialog';
import { endLinkDrag, startLinkDrag } from '../linkDrag';
import { firstText } from '../../lib/content';
import { todayISO } from '../../lib/dates';
import { isDayType, typesForSpace } from '../../lib/spaces';
import { runItem, suggestRender, type SuggestItem } from '../suggestStore';
import { LinkPreview } from '../../components/LinkPreview';

function ObjectLinkView({ node, updateAttributes, selected, editor, getPos }: ReactNodeViewProps) {
  const tr = useT();
  const id = node.attrs.id as string;
  const display = (node.attrs.display as string) === 'card' ? 'card' : 'inline';
  const obj = useObject(id);
  const objects = useData((s) => s.objects);
  const type = useData((s) => s.types.find((t) => t.id === obj?.typeId));
  const open = useOpen();
  const ref = useRef<HTMLSpanElement>(null);
  const [hover, setHover] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const timer = useRef<number>(0);
  const gone = !obj || !!obj.deletedAt;
  const titleOf = (oid: string) => displayTitle(objects.find((x) => x.id === oid));

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', close, true);
    };
  }, [ctxMenu]);

  const objTypeId = obj?.typeId;
  useEffect(() => {
    const el = ref.current;
    if (!el || gone) return;
    const onDragStart = (e: DragEvent) => {
      e.stopPropagation();
      const pos = typeof getPos === 'function' ? getPos() : undefined;
      if (typeof pos === 'number' && editor.isEditable) startLinkDrag(editor.view, pos, node.nodeSize, id);
      e.dataTransfer?.setData('application/x-orbit-object', id);
      if (objTypeId) e.dataTransfer?.setData(`application/x-orbit-type-${objTypeId.toLowerCase()}`, '1');
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    };
    // Cleared after the drop handler has run (dragend fires after drop).
    const onDragEnd = () => window.setTimeout(endLinkDrag, 0);
    el.addEventListener('dragstart', onDragStart, true);
    el.addEventListener('dragend', onDragEnd);
    return () => {
      el.removeEventListener('dragstart', onDragStart, true);
      el.removeEventListener('dragend', onDragEnd);
    };
  }, [id, gone, objTypeId, editor, getPos, node.nodeSize]);

  const enter = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setHover(true), 350);
  };
  const leave = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setHover(false), 200);
  };
  const click = (e: React.MouseEvent) => {
    e.preventDefault();
    if (gone) return;
    open(objPath(id), e);
  };
  const onContextMenu = (e: React.MouseEvent) => {
    if (gone && !editor.isEditable) return;
    e.preventDefault();
    e.stopPropagation();
    setHover(false);
    setCtxMenu({
      x: Math.max(8, Math.min(e.clientX, window.innerWidth - 200)),
      y: Math.max(8, Math.min(e.clientY, window.innerHeight - 140)),
    });
  };
  const removeLink = () => {
    const pos = typeof getPos === 'function' ? getPos() : undefined;
    if (typeof pos !== 'number' || !editor.isEditable) return;
    editor.chain().focus().deleteRange({ from: pos, to: pos + node.nodeSize }).run();
  };

  const icon = obj?.icon || type?.icon || '📄';
  return (
    <NodeViewWrapper
      as="span"
      ref={ref}
      className={`olink olink-mode-${display}${gone ? ' olink-gone' : ''}${selected ? ' is-selected' : ''}`}
      style={{ ['--type-color' as any]: type?.color ?? '#8b8a86' }}
      onMouseEnter={enter}
      onMouseLeave={leave}
      onClick={click}
      onContextMenu={onContextMenu}
      draggable={!gone}
      data-drag-handle
    >
      {display === 'card' && !gone ? (
        <span className="olink-card" contentEditable={false}>
          <span className="olink-card-icon">{icon}</span>
          <span className="olink-card-body">
            <span className="olink-card-title">{displayTitle(obj, tr)}</span>
            <span className="olink-card-meta">{type && typeLabel(type, tr)}</span>
            <span className="olink-card-snippet">{firstText(obj!.content, 120, titleOf)}</span>
          </span>
        </span>
      ) : (
        <span className="olink-pill" contentEditable={false}>
          <span className="olink-icon">{gone ? '⊘' : icon}</span>
          <span className="olink-title">{gone ? tr('Deleted object') : displayTitle(obj, tr)}</span>
        </span>
      )}
      {hover && !gone && (
        <LinkPreview
          anchor={ref.current}
          objectId={id}
          display={display}
          onToggleDisplay={() => updateAttributes({ display: display === 'card' ? 'inline' : 'card' } as any)}
          onEnter={() => window.clearTimeout(timer.current)}
          onLeave={leave}
        />
      )}
      {ctxMenu &&
        createPortal(
          <div
            className="popover menu cal-ctx-menu"
            style={{ left: ctxMenu.x, top: ctxMenu.y }}
            role="menu"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            {!gone && (
              <button
                type="button"
                className="menu-item"
                role="menuitem"
                onClick={(e) => {
                  setCtxMenu(null);
                  open(objPath(id), e);
                }}
              >
                <ExternalLink size={14} /> {tr('Open')}
              </button>
            )}
            {editor.isEditable && (
              <button
                type="button"
                className="menu-item"
                role="menuitem"
                onClick={() => {
                  setCtxMenu(null);
                  removeLink();
                }}
              >
                <Unlink size={14} /> {tr('Remove link')}
              </button>
            )}
            {!gone && editor.isEditable && !id.startsWith('daily-') && !id.startsWith('ai-log-') && (
              <button
                type="button"
                className="menu-item danger"
                role="menuitem"
                onClick={async () => {
                  setCtxMenu(null);
                  const ok = await askConfirm({
                    title: tr('Move this note to Trash? You can restore it from Trash.'),
                    confirmLabel: tr('Move to Trash'),
                    danger: true,
                  });
                  if (ok) void softDelete(id);
                }}
              >
                <Trash2 size={14} /> {tr('Move to Trash')}
              </button>
            )}
          </div>,
          document.body,
        )}
    </NodeViewWrapper>
  );
}

const objectLinkKey = new PluginKey('objectLinkSuggest');

const linkItems = ({ query }: { query: string }): SuggestItem[] => {
  const tr = getT();
  const q = normalizeText(query.trim());
  const { objects, types } = useData.getState();
  const space = useUI.getState().space;
  const typeOf = new Map(types.map((t) => [t.id, t]));
  const matches = objects
    .filter((o) => !o.deletedAt && includesText(displayTitle(o, tr), q))
    .sort((a, b) => {
      const at = normalizeText(displayTitle(a, tr)).startsWith(q) ? 0 : 1;
      const bt = normalizeText(displayTitle(b, tr)).startsWith(q) ? 0 : 1;
      return at - bt || b.updatedAt - a.updatedAt;
    })
    .slice(0, 8);
  const insert = (id: string) => (editor: any, range: any) =>
    editor
      .chain()
      .focus()
      .insertContentAt(range, [
        { type: 'objectLink', attrs: { id, display: 'inline' } },
        { type: 'text', text: ' ' },
      ])
      .run();
  const items: SuggestItem[] = matches.map((o) => ({
    key: o.id,
    label: displayTitle(o, tr),
    icon: o.icon || typeOf.get(o.typeId)?.icon,
    hint: typeLabel(typeOf.get(o.typeId), tr),
    section: 'Link to',
    run: insert(o.id),
  }));
  if (q) {
    const exact = objects.some((o) => !o.deletedAt && normalizeText(displayTitle(o, tr)) === q);
    if (!exact) {
      // Match the sidebar's active space, saved order and names, even past the sixth item.
      // Day types link to today's singleton; never manufacture an arbitrary named daily note.
      for (const t of typesForSpace(types, objects, space)) {
        const day = isDayType(t.id);
        items.push({
          key: 'new-' + t.id,
          label: day ? typeLabel(t, tr) : tr('New {type}: “{title}”', { type: typeLabel(t, tr), title: query.trim() }),
          hint: day ? tr(space === 'ai' ? 'Today’s AI log' : 'Today’s note') : undefined,
          icon: t.icon,
          section: 'Create',
          run: (editor, range) => {
            const note = day ? getOrCreateDayNote(todayISO(), space) : createObject(t.id, { title: query.trim(), space });
            void note.then((o) => insert(o.id)(editor, range));
          },
        });
      }
      items.push({
        key: 'manage-object-types',
        label: tr('Edit type'),
        icon: '⚙',
        section: 'Object Types',
        run: (editor) => {
          // Keep the text being entered; managing a type is not inserting an object link.
          exitSuggestion(editor.view, objectLinkKey);
          useUI.getState().setTypeEditor(MANAGE_TYPES);
        },
      });
    }
  }
  return items;
};

const watchLinkItems = (query: string, publish: (items: SuggestItem[]) => void) => {
  const refresh = () => publish(linkItems({ query }));
  const data = useData.subscribe((s, prev) => {
    if (s.types !== prev.types || s.objects !== prev.objects) refresh();
  });
  const ui = useUI.subscribe((s, prev) => {
    if (s.space !== prev.space || s.language !== prev.language) refresh();
  });
  return () => { data(); ui(); };
};

export const ObjectLink = Node.create({
  name: 'objectLink',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      id: { default: null, parseHTML: (el) => el.getAttribute('data-id'), renderHTML: (a) => ({ 'data-id': a.id }) },
      display: {
        default: 'inline',
        parseHTML: (el) => el.getAttribute('data-display') || 'inline',
        renderHTML: (a) => ({ 'data-display': a.display }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-object-link]' }];
  },
  renderHTML({ HTMLAttributes, node }) {
    const o = useData.getState().objects.find((x) => x.id === node.attrs.id);
    return ['span', mergeAttributes({ 'data-object-link': '' }, HTMLAttributes), `[[${displayTitle(o, getT())}]]`];
  },
  renderText({ node }) {
    return `[[${String(node.attrs.id ?? '')}]]`; // plain clipboard: stable ID, not a mutable title
  },
  addNodeView() {
    return ReactNodeViewRenderer(ObjectLinkView, { as: 'span' });
  },
  addProseMirrorPlugins() {
    return [
      Suggestion<SuggestItem, SuggestItem>({
        editor: this.editor,
        pluginKey: objectLinkKey,
        char: '[[',
        allowSpaces: true,
        allowedPrefixes: null,
        allow: ({ state, range }) => {
          const at = state.doc.resolve(range.from);
          const tail = at.parent.textBetween(at.parentOffset, at.parent.content.size, '\n', '\uFFFC');
          const typed = state.doc.textBetween(range.from, range.to, '\n', '\uFFFC');
          // A closed but unresolved literal is not a request to create a new note, even
          // when the cursor is placed in the middle and the user subsequently presses Enter.
          return !typed.includes(']') && !/^\[\[[^\[\]\n]*\]\]/.test(tail) &&
            !at.parent.type.spec.code && !at.marks().some(m => m.type.name === 'code' || m.type.name === 'link');
        },
        items: linkItems,
        render: suggestRender('Link an object', watchLinkItems),
        command: runItem,
      }),
    ];
  },
});
