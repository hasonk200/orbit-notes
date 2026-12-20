import { ArrowUp, Pencil, Plus, Repeat } from 'lucide-react';
import { useState } from 'react';
import { createObject, getOrCreateDayNote } from '../db/indexers';
import { isDayType } from '../lib/spaces';
import { todayISO } from '../lib/dates';
import { typeLabel } from '../lib/typeLabels';
import { useSpaceTypes } from '../store/dataStore';
import { objPath, useOpen } from '../store/pane';
import { MANAGE_TYPES, useT, useUI } from '../store/uiStore';
import { BottomSheet, useBottomSheetClose } from './BottomSheet';
import { addQuickTodo } from '../components/quickTodo';

function CreateSheetContent() {
  const tr = useT();
  const space = useUI((s) => s.space);
  const types = useSpaceTypes();
  const open = useOpen();
  const setTypeEditor = useUI((s) => s.setTypeEditor);
  const closeSheet = useBottomSheetClose();
  const [todo, setTodo] = useState('');

  const addTodo = async () => {
    if (!todo.trim()) return;
    const added = await addQuickTodo(todo, { tr, space, open });
    if (added) closeSheet();
  };

  const create = (typeId: string) => {
    closeSheet(async () => {
      if (isDayType(typeId)) {
        await getOrCreateDayNote(todayISO());
        open(`/calendar?mode=day&date=${todayISO()}`);
        return;
      }
      const o = await createObject(typeId);
      open(objPath(o.id) + '?new=1');
    });
  };

  return (
    <>
      <form
        className="create-quick"
        onSubmit={(e) => {
          e.preventDefault();
          void addTodo();
        }}
      >
        <input
          value={todo}
          onChange={(e) => setTodo(e.target.value)}
          placeholder={tr('Add a to-do… (@tomorrow, !p1)')}
          aria-label={tr('Add a to-do… (@tomorrow, !p1)')}
          enterKeyHint="done"
        />
        <button type="submit" className="icon-btn round" title={tr('Add')} disabled={!todo.trim()}>
          <ArrowUp size={18} />
        </button>
      </form>
      <div className="create-grid">
        {types.map((t) => (
          <button key={t.id} type="button" className="create-tile" onClick={() => create(t.id)}
            title={isDayType(t.id) ? tr(space === 'ai' ? 'Today’s AI log' : 'Today’s note') : undefined}>
            <span className={`create-tile-icon${isDayType(t.id) ? ' is-today' : ''}`} style={{ ['--type-color' as string]: t.color }}>
              {t.icon}
            </span>
            <span>{typeLabel(t, tr)}</span>
          </button>
        ))}
        <button
          type="button"
          className="create-tile"
          onClick={() => closeSheet(() => open('/routines'))}
        >
          <span className="create-tile-icon is-routine">
            <Repeat size={20} />
          </span>
          <span>{tr('Routines')}</span>
        </button>
        <button type="button" className="create-tile" onClick={() => closeSheet(() => setTypeEditor(MANAGE_TYPES))}>
          <span className="create-tile-icon"><Pencil size={20} /></span>
          <span>{tr('Edit type')}</span>
        </button>
        <button
          type="button"
          className="create-tile is-new"
          onClick={() => closeSheet(() => setTypeEditor('new'))}
        >
          <span className="create-tile-icon">
            <Plus size={20} />
          </span>
          <span>{tr('New object type…')}</span>
        </button>
      </div>
    </>
  );
}

/** The "+" sheet on phones: a quick to-do box, then one tile per object type, today's daily note, routines and a new type. */
export function CreateSheet({ onClose }: { onClose: () => void }) {
  const tr = useT();
  return (
    <BottomSheet onClose={onClose} title={tr('Create')} label={tr('Create')}>
      <CreateSheetContent />
    </BottomSheet>
  );
}
