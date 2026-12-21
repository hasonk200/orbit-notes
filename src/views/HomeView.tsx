import { typeLabel } from '../lib/typeLabels';
import { CalendarDays, CircleCheck, Network, Repeat, Search, SquareCheckBig } from 'lucide-react';
import { createObject, getOrCreateDaily } from '../db/indexers';
import { useData, useSpaceObjects, useTypeMap } from '../store/dataStore';
import { creatableTypes } from '../lib/spaces';
import { objPath, useOpen } from '../store/pane';
import { useT, useUI } from '../store/uiStore';
import { todayISO } from '../lib/dates';
import { ObjectRow } from '../components/ObjectCard';

export function HomeView() {
  const tr = useT();
  const objects = useSpaceObjects();
  const allObjects = useData((s) => s.objects);
  const types = creatableTypes(useData((s) => s.types), allObjects, 'me');
  const typeMap = useTypeMap();
  const open = useOpen();
  const setPalette = useUI((s) => s.setPalette);
  const recent = [...objects].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 10);

  return (
    <div className="page">
      <header className="page-head">
        <h1>{tr('Explore')}</h1>
        <p className="muted">{tr('Jump back in, or start something new.')}</p>
      </header>
      <div className="explore-cards">
        <button type="button" className="explore-card" onClick={() => setPalette(true)}>
          <span className="explore-icon" style={{ ['--tone' as string]: 'var(--cat-purple)' }}>
            <Search size={18} />
          </span>
          <span className="explore-label">{tr('Search')}</span>
          <kbd>Ctrl K</kbd>
        </button>
        <button
          type="button"
          className="explore-card"
          onClick={async (e) => {
            const altKey = e.altKey;
            await getOrCreateDaily(todayISO());
            open(`/calendar?mode=day&date=${todayISO()}`, { altKey });
          }}
        >
          <span className="explore-icon" style={{ ['--tone' as string]: 'var(--cat-rose)' }}>
            <CalendarDays size={18} />
          </span>
          <span className="explore-label">{tr('Today’s note')}</span>
        </button>
        <button type="button" className="explore-card" onClick={(e) => open('/todos', e)}>
          <span className="explore-icon" style={{ ['--tone' as string]: 'var(--cat-blue)' }}>
            <CircleCheck size={18} />
          </span>
          <span className="explore-label">{tr('To-do')}</span>
        </button>
        <button type="button" className="explore-card" onClick={(e) => open('/routines', e)}>
          <span className="explore-icon" style={{ ['--tone' as string]: 'var(--cat-green)' }}>
            <Repeat size={18} />
          </span>
          <span className="explore-label">{tr('Routines')}</span>
        </button>
        <button type="button" className="explore-card" onClick={(e) => open('/tasks', e)}>
          <span className="explore-icon" style={{ ['--tone' as string]: 'var(--cat-orange)' }}>
            <SquareCheckBig size={18} />
          </span>
          <span className="explore-label">{tr('Tasks')}</span>
        </button>
        <button type="button" className="explore-card" onClick={(e) => open('/graph', e)}>
          <span className="explore-icon" style={{ ['--tone' as string]: 'var(--cat-violet)' }}>
            <Network size={18} />
          </span>
          <span className="explore-label">{tr('Graph')}</span>
        </button>
      </div>

      <h4 className="section-label">{tr('Quick create')}</h4>
      <div className="quick-types">
        {types
          .map((t) => (
            <button
              key={t.id}
              type="button"
              className="chip"
              style={{ ['--type-color' as any]: t.color }}
              onClick={async (e) => {
                const altKey = e.altKey;
                const o = await createObject(t.id);
                open(objPath(o.id) + '?new=1', { altKey });
              }}
            >
              {t.icon} {typeLabel(t, tr)}
            </button>
          ))}
      </div>

      <h4 className="section-label">{tr('Recently edited')}</h4>
      {recent.length === 0 && <p className="muted small">{tr('Nothing yet. Create your first object above.')}</p>}
      <div className="row-list">
        {recent.map((o) => (
          <ObjectRow key={o.id} obj={o} type={typeMap.get(o.typeId)} />
        ))}
      </div>
    </div>
  );
}
