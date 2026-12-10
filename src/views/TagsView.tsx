import { useT } from '../store/uiStore';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Pencil, X } from 'lucide-react';
import { useSpaceObjects, useTypeMap } from '../store/dataStore';
import { useOpen, usePane } from '../store/pane';
import { ObjectRow } from '../components/ObjectCard';
import { LiveSearchTable } from '../components/LiveSearchTable';
import { db, uid } from '../db/schema';
import { renameTag } from '../db/indexers';
import { normalizeText } from '../lib/search';
import { normalizeTagName, supertagFor } from '../lib/supertags';
import { tagTaskKind } from '../lib/tagTasks';
import { propertyLabel, typeLabel } from '../lib/typeLabels';
import { useData } from '../store/dataStore';
import { useUI } from '../store/uiStore';

/** The fields a tag gives its items, and the button to set them up. */
function SupertagPanel({ tag }: { tag: string }) {
  const tr = useT();
  const types = useData((s) => s.types);
  const setTypeEditor = useUI((s) => s.setTypeEditor);
  const type = supertagFor(types, tag);
  const setup = async () => {
    if (type) return setTypeEditor(type.id);
    // Reuse a type with the same name, otherwise make one for this tag.
    const same = types.find((t) => !t.tag && t.id !== 'daily' && [t.name, typeLabel(t, tr)].some((n) => normalizeText(n) === normalizeText(tag)));
    if (same) {
      await db.types.put({ ...same, tag, updatedAt: Date.now() });
      return setTypeEditor(same.id);
    }
    const id = `tag-${uid().slice(0, 8)}`;
    await db.types.put({ id, name: tag, icon: '🏷️', color: '#6d5efc', properties: [], defaultTemplate: null, order: types.length, tag, updatedAt: Date.now() });
    setTypeEditor(id);
  };
  return (
    <div className="supertag-panel">
      {type && type.properties.length ? (
        <>
          <span className="muted small">{tr('Items tagged #{tag} have these fields:', { tag })}</span>
          <span className="supertag-fields">
            {type.properties.map((p) => (
              <span key={p.key} className="supertag-field">
                {propertyLabel(type, p, tr)}
              </span>
            ))}
          </span>
          <button type="button" className="btn-ghost small" onClick={setup}>
            {tr('Edit fields')}
          </button>
        </>
      ) : (
        <>
          <span className="muted small">{tr('Give #{tag} fields (like amount or due date) and every item with this tag can fill them in.', { tag })}</span>
          <button type="button" className="btn small" onClick={setup}>
            ＋ {tr('Add fields')}
          </button>
        </>
      )}
    </div>
  );
}

/**
 * The big `#tag` title on a tag page. Hovering it shades the words and shows a pencil;
 * clicking turns it into an input for the new name (Enter or Save confirms, Esc or click-outside cancels).
 * Task tags (#待辦/#todo/#任務/#task) cannot be renamed: their name is the task kind itself.
 */
function TagTitle({ tag }: { tag: string }) {
  const tr = useT();
  const open = useOpen();
  const { replace } = usePane();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(tag);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  // Clicking anywhere outside the rename box cancels straight away (unsaved draft discarded).
  useEffect(() => {
    if (!editing) return;
    const down = (e: MouseEvent) => {
      if (!busy && !boxRef.current?.contains(e.target as globalThis.Node)) {
        setEditing(false);
        setError(null);
      }
    };
    document.addEventListener('mousedown', down);
    return () => document.removeEventListener('mousedown', down);
  }, [editing, busy]);

  if (tagTaskKind(tag)) {
    return (
      <h1>
        <span className="tag-title-static">#{tag}</span>
      </h1>
    );
  }

  const start = () => {
    setDraft(tag);
    setError(null);
    setEditing(true);
  };
  const cancel = () => {
    setEditing(false);
    setError(null);
  };
  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    const next = normalizeTagName(draft);
    if (!next) {
      setError(tr('A tag name can’t be empty.'));
      return;
    }
    if (next === normalizeTagName(tag)) {
      cancel();
      return;
    }
    setBusy(true);
    try {
      // A live-search block may ask for the old tag even when no note is titled with it;
      // renameTag refuses onto a name already in use, so the check inside is authoritative.
      const result = await renameTag(tag, draft);
      if (!result.ok) {
        setError(
          result.reason === 'exists'
            ? tr('There is already a tag called #{tag}.', { tag: next })
            : result.reason === 'task-tag'
              ? tr('That name is reserved for to-dos and project tasks.')
              : tr('That tag no longer exists.'),
        );
        return;
      }
      setEditing(false);
      if (result.changedObjects > 0) replace(`/tags/${encodeURIComponent(result.name)}`);
      else open('/tags', null);
    } catch {
      setError(tr('Couldn’t rename the tag. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  if (!editing) {
    return (
      <h1>
        <button
          type="button"
          className="tag-title-btn"
          title={tr('Click to rename #{tag}', { tag })}
          aria-label={tr('Rename #{tag}', { tag })}
          onClick={start}
        >
          #{tag}
          <Pencil size={16} className="tag-title-pencil" aria-hidden="true" />
        </button>
      </h1>
    );
  }

  return (
    <div className="tag-rename" ref={boxRef}>
      <form className="tag-rename-form" onSubmit={submit}>
        <span aria-hidden="true">#</span>
        <input
          autoFocus
          value={draft}
          disabled={busy}
          aria-invalid={!!error}
          aria-label={tr('New tag name')}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              cancel();
            }
          }}
          onFocus={(e) => e.target.select()}
        />
        <button type="submit" className="btn small primary" disabled={busy || !normalizeTagName(draft)}>
          {tr('Save')}
        </button>
        <button type="button" className="icon-btn tiny" title={tr('Cancel')} aria-label={tr('Cancel')} onClick={cancel} disabled={busy}>
          <X size={14} />
        </button>
      </form>
      {error && (
        <p className="tag-rename-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function TagsView({ tag }: { tag?: string }) {
  const tr = useT();
  const objects = useSpaceObjects();
  const typeMap = useTypeMap();
  const open = useOpen();
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const o of objects) for (const t of o.tags) m.set(t, (m.get(t) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], tr.language));
  }, [objects, tr]);
  const max = Math.max(1, ...counts.map(([, n]) => n));

  if (tag) {
    const list = objects.filter((o) => o.tags.includes(tag)).sort((a, b) => b.updatedAt - a.updatedAt);
    return (
      <div className="page">
        <header className="page-head">
          <button type="button" className="btn-ghost" onClick={(e) => open('/tags', e)}>
            ← {tr('All tags')}
          </button>
          <TagTitle tag={tag} />
          <p className="muted">{tr('{count} item(s)', { count: list.length })}</p>
        </header>
        <SupertagPanel tag={tag} />
        <LiveSearchTable query={{ tag }} editable={false} />
        {list.length > 0 && <h3 className="section-title">{tr('Notes with this tag')}</h3>}
        <div className="row-list">
          {list.map((o) => (
            <ObjectRow key={o.id} obj={o} type={typeMap.get(o.typeId)} />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <header className="page-head">
        <h1>{tr('Tags')}</h1>
        <p className="muted">{tr('Type # in any note to tag it.')}</p>
      </header>
      {counts.length === 0 && (
        <div className="empty-inline center">
          <strong>{tr('No tags yet.')}</strong>
          <span>{tr('Type #idea or #reading in a note to create one.')}</span>
        </div>
      )}
      <div className="tag-cloud">
        {counts.map(([t, n]) => (
          <button key={t} type="button" className="tag-chip big" style={{ fontSize: `${0.9 + (n / max) * 0.6}rem` }} onClick={(e) => open(`/tags/${encodeURIComponent(t)}`, e)}>
            #{t} <span className="count">{n}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
