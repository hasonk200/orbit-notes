import { useState } from 'react';
import type { Space } from '../db/schema';
import { spaceOf } from '../lib/spaces';
import { MenuSelect } from '../components/MenuSelect';
import { useT, useUI } from '../store/uiStore';
import { askConfirm } from '../components/ConfirmDialog';
import { RotateCcw, Trash } from 'lucide-react';
import { relativeTime } from '../lib/dates';
import { typeLabel } from '../lib/typeLabels';
import { deletePermanently, emptyTrash, restoreObject } from '../db/indexers';
import { displayTitle, useData, useTypeMap } from '../store/dataStore';
import { localizeError } from '../lib/i18n';
import { showToast } from '../components/Toast';
import { useOpen } from '../store/pane';

export function TrashView() {
  const space = useUI((s) => s.space);
  return <ScopedTrash key={space} initial={space} />;
}

function ScopedTrash({ initial }: { initial: Space }) {
  const [scope, setScope] = useState<Space | 'all'>(initial);
  const tr = useT();
  const objects = useData((s) => s.objects);
  const typeMap = useTypeMap();
  const open = useOpen();
  const remove = async (action: () => Promise<number>) => {
    try {
      await action();
    } catch (error) {
      showToast({ message: localizeError(error, tr) });
    }
  };
  const spaceLabel = (space: Space | 'all') => tr(space === 'all' ? 'Both spaces' : space === 'me' ? 'My space' : 'AI workspace');
  const spaceOptions = ([initial, initial === 'me' ? 'ai' : 'me', 'all'] as const).map((value) => ({ value, label: spaceLabel(value) }));
  const trashed = objects.filter((o) => o.deletedAt).sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));

  const shown = scope === 'all' ? trashed : trashed.filter((o) => spaceOf(o) === scope);
  const clear = async () => {
    // Freeze both IDs and owning spaces at confirmation time; later changes in another tab cannot enlarge it.
    const targets = shown.map((o) => ({ id: o.id, deletedAt: o.deletedAt, expectedSpace: spaceOf(o) }));
    if (!targets.length) return;
    const spaces: Space[] = scope === 'all' ? ['me', 'ai'] : [scope];
    const ok = await askConfirm({
      title: tr('Empty Trash: {space}?', { space: spaceLabel(scope) }),
      message: tr('Permanently delete {count} object(s)? This cannot be undone.', { count: targets.length }),
      items: spaces.map((s) => tr('{space}: {count}', { space: spaceLabel(s), count: targets.filter((o) => o.expectedSpace === s).length })),
      confirmLabel: tr('Delete {count} permanently', { count: targets.length }), danger: true,
    });
    if (ok) await remove(() => emptyTrash(targets));
  };
  return (
    <div className="page">
      <header className="page-head row">
        <div>
          <h1>{tr('Trash')}</h1>
          <p className="muted">{tr('Deleted objects stay here until you remove them for good. Their links show as “Deleted object”.')}</p>
        </div>
        <div className="spacer" />
      </header>
      <div className="trash-scope-bar">
        <MenuSelect label={tr('Trash scope')} value={scope} options={spaceOptions} onChange={setScope} />
        {shown.length > 0 && <button type="button" className="btn danger" onClick={() => void clear()}>
          <Trash size={14} /> {tr('Empty Trash: {space}', { space: spaceLabel(scope) })}
        </button>}
      </div>
      {shown.length === 0 && (
        <div className="empty-inline center">
          <strong>{tr('Trash is empty.')}</strong>
        </div>
      )}
      <div className="row-list trash-list">
        {shown.map((o) => {
          const t = typeMap.get(o.typeId);
          return (
            <div key={o.id} className="trash-row">
              <button type="button" className="obj-row" onClick={(e) => open(`/o/${encodeURIComponent(o.id)}?preview=trash`, e)}>
                <span className="obj-row-icon" style={{ ['--type-color' as any]: t?.color }}>
                  {o.icon || t?.icon}
                </span>
                <span className="obj-row-title">{displayTitle(o, tr)}</span>
                <span className="obj-row-type">
                  {spaceLabel(spaceOf(o))} · {t && typeLabel(t, tr)} · {tr('Deleted {time}', { time: relativeTime(o.deletedAt!, tr) })}
                </span>
              </button>
              <button type="button" className="btn small" onClick={() => restoreObject(o.id)}>
                <RotateCcw size={13} /> {tr('Restore')}
              </button>
              <button
                type="button"
                className="btn small danger"
                onClick={async () => {
                  if (await askConfirm({ title: tr('Delete permanently?'), message: tr('This cannot be undone.'), items: [spaceLabel(spaceOf(o)), displayTitle(o, tr)], confirmLabel: tr('Delete'), danger: true })) await remove(() => deletePermanently(o.id, o.deletedAt!, spaceOf(o)));
                }}
              >
                {tr('Delete')}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
