import { mergeAttributes, Node } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react';
import { CalendarBlockView } from '../../components/CalendarBlock';
import type { CalendarQuery } from '../../lib/calendarBlock';
import { useData } from '../../store/dataStore';
import { typeLabel } from '../../lib/typeLabels';
import { getT } from '../../store/uiStore';

/** A type's display name (translated for built-in types), for text and Markdown copies of a calendar block. */
export function calendarTypeName(typeId: string): string | undefined {
  const t = useData.getState().types.find((x) => x.id === typeId);
  return t ? typeLabel(t, getT()) : undefined;
}

const DEFAULT_QUERY: CalendarQuery = { source: 'type', type: '', field: '' };

function normalizeQuery(raw: unknown): CalendarQuery {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_QUERY };
  const q = raw as Partial<CalendarQuery>;
  return {
    source: q.source === 'tag' ? 'tag' : 'type',
    type: typeof q.type === 'string' ? q.type : '',
    tag: typeof q.tag === 'string' ? q.tag : '',
    field: typeof q.field === 'string' ? q.field : '',
    ...(typeof q.projectId === 'string' && q.projectId ? { projectId: q.projectId } : {}),
  };
}

function CalendarNodeView({ node, updateAttributes, editor, selected }: ReactNodeViewProps) {
  const query = normalizeQuery(node.attrs.query);
  const startEditing = query.source === 'type' ? !query.type : !query.tag;
  return (
    <NodeViewWrapper className={`calendar-block-wrap${selected ? ' is-selected' : ''}`} contentEditable={false} data-drag-handle="">
      <CalendarBlockView
        query={query}
        onChange={(q) => updateAttributes({ query: q })}
        editable={editor.isEditable}
        startEditing={startEditing}
      />
    </NodeViewWrapper>
  );
}

/** A block that shows a month calendar of notes of a type or items with a #tag. */
export const CalendarBlock = Node.create({
  name: 'calendarBlock',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return {
      query: {
        default: { ...DEFAULT_QUERY },
        parseHTML: (el: HTMLElement) => {
          try {
            return normalizeQuery(JSON.parse(el.getAttribute('data-query') ?? ''));
          } catch {
            return { ...DEFAULT_QUERY };
          }
        },
        renderHTML: (a: Record<string, any>) => ({ 'data-query': JSON.stringify(normalizeQuery(a.query)) }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-calendar-block]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes({ 'data-calendar-block': '' }, HTMLAttributes)];
  },
  renderText({ node }) {
    const q = normalizeQuery(node.attrs.query);
    if (q.source === 'tag' && q.tag) return `📅 #${q.tag}`;
    if (q.source === 'type' && q.type) return `📅 ${calendarTypeName(q.type) ?? q.type}`;
    return '';
  },
  addNodeView() {
    return ReactNodeViewRenderer(CalendarNodeView);
  },
});
