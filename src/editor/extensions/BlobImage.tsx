import { useRef, useState } from 'react';
import { useT } from '../../store/uiStore';
import { Node, type Editor } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { saveImage, useBlobUrl } from '../../db/blobs';

const SIZE_PRESETS: { label: string; width: number | null }[] = [
  { label: 'Small', width: 30 },
  { label: 'Medium', width: 50 },
  { label: 'Large', width: 75 },
  { label: 'Full width', width: 100 },
  { label: 'Original size', width: null },
];

/** Keep a stored width (percent of the text column) within 10–100, or null for the image's own size. */
export function clampImageWidth(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? parseFloat(value) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(Math.min(100, Math.max(10, n)));
}

function BlobImageView({ node, selected, updateAttributes, editor }: ReactNodeViewProps) {
  const tr = useT();
  const url = useBlobUrl(node.attrs.blobId);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const width = dragWidth ?? clampImageWidth(node.attrs.width);
  const editable = editor.isEditable;

  const startResize = (e: React.PointerEvent, side: 'left' | 'right') => {
    const wrap = wrapRef.current;
    const img = wrap?.querySelector('img');
    if (!wrap || !img) return;
    e.preventDefault();
    e.stopPropagation();
    const column = wrap.getBoundingClientRect().width || 1;
    const startX = e.clientX;
    const startPx = img.getBoundingClientRect().width;
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    let latest = clampImageWidth((startPx / column) * 100);
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) * (side === 'right' ? 1 : -1);
      latest = clampImageWidth(((startPx + dx) / column) * 100);
      setDragWidth(latest);
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      setDragWidth(null);
      updateAttributes({ width: latest });
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  };

  return (
    <NodeViewWrapper className={`blob-image${selected ? ' is-selected' : ''}${dragWidth != null ? ' is-resizing' : ''}`} data-drag-handle>
      <div ref={wrapRef} className="blob-image-column">
        {url ? (
          <div className="blob-image-frame" style={width ? { width: `${width}%` } : undefined}>
            <img src={url} alt={node.attrs.alt ?? ''} draggable={false} />
            {editable && (
              <>
                <span className="blob-image-handle left" contentEditable={false} title={tr('Drag to resize')} onPointerDown={(e) => startResize(e, 'left')} />
                <span className="blob-image-handle right" contentEditable={false} title={tr('Drag to resize')} onPointerDown={(e) => startResize(e, 'right')} />
              </>
            )}
            {dragWidth != null && <span className="blob-image-size-badge">{dragWidth}%</span>}
          </div>
        ) : (
          <div className="blob-image-loading">{tr('Loading image…')}</div>
        )}
      </div>
      {editable && selected && url && (
        <div className="blob-image-sizes" contentEditable={false} role="group" aria-label={tr('Image size')}>
          {SIZE_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              className={clampImageWidth(node.attrs.width) === p.width ? 'active' : ''}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => updateAttributes({ width: p.width })}
            >
              {tr(p.label)}
            </button>
          ))}
        </div>
      )}
    </NodeViewWrapper>
  );
}

export async function insertImageFiles(editor: Editor, files: File[], pos?: number) {
  for (const f of files) {
    if (!f.type.startsWith('image/')) continue;
    const blobId = await saveImage(f);
    const content = { type: 'blobImage', attrs: { blobId, alt: f.name } };
    if (pos != null) editor.chain().focus().insertContentAt(pos, content).run();
    else editor.chain().focus().insertContent(content).run();
  }
}

export function pickImage(editor: Editor) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.multiple = true;
  input.onchange = () => void insertImageFiles(editor, [...(input.files ?? [])]);
  input.click();
}

/** Image stored as a binary Blob in IndexedDB; the document only keeps { blobId, alt }. */
export const BlobImage = Node.create({
  name: 'blobImage',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return {
      blobId: { default: null, parseHTML: (el) => el.getAttribute('data-blob-id'), renderHTML: (a) => ({ 'data-blob-id': a.blobId }) },
      alt: { default: '' },
      /** Width as a percent of the text column; null shows the image at its own size (never wider than the column). */
      width: {
        default: null,
        parseHTML: (el) => clampImageWidth(el.getAttribute('data-width')),
        renderHTML: (a) => (clampImageWidth(a.width) ? { 'data-width': String(clampImageWidth(a.width)) } : {}),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'figure[data-blob-id]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['figure', HTMLAttributes];
  },
  addNodeView() {
    return ReactNodeViewRenderer(BlobImageView);
  },
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        key: new PluginKey('blobImagePaste'),
        props: {
          handlePaste: (_view, event) => {
            const files = [...(event.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
            if (!files.length) return false;
            event.preventDefault();
            void insertImageFiles(editor, files);
            return true;
          },
          handleDrop: (view, event) => {
            const files = [...((event as DragEvent).dataTransfer?.files ?? [])].filter((f) => f.type.startsWith('image/'));
            if (!files.length) return false;
            event.preventDefault();
            const coords = view.posAtCoords({ left: (event as DragEvent).clientX, top: (event as DragEvent).clientY });
            void insertImageFiles(editor, files, coords?.pos);
            return true;
          },
        },
      }),
    ];
  },
});
