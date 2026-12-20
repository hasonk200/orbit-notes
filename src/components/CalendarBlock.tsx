import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { addDays, addMonths, endOfMonth, endOfWeek, format, isSameMonth, startOfMonth, startOfWeek } from 'date-fns';
import { CalendarDays, CalendarOff, ChevronLeft, ChevronRight, ExternalLink, Pencil, Plus, Trash2, X } from 'lucide-react';
import type { ObjType, PropertyDef } from '../db/schema';
import { createObject, saveObject, setProp, softDelete } from '../db/indexers';
import { requestJump } from '../editor/jump';
import { calendarEntries, calendarProjectScope, canDragCalendarEntry, dateFieldChoices, patchItemFieldInDoc, writableDateField, type CalendarEntry, type CalendarQuery } from '../lib/calendarBlock';
import { dailyTitle, dateLabel, fromISODate, logicalDay, toISODate, todayISO } from '../lib/dates';
import { isChinese } from '../lib/i18n';
import { includesText } from '../lib/search';
import { AI_LOG_TYPE } from '../lib/spaces';
import { normalizeTagName, supertagFor } from '../lib/supertags';
import { propertyLabel, typeLabel } from '../lib/typeLabels';
import { displayTitle, useActiveObjects, useData } from '../store/dataStore';
import { objPath, useOpen } from '../store/pane';
import { useT, useUI } from '../store/uiStore';
import { useTaggedItems } from './LiveSearchTable';
import { askConfirm } from './ConfirmDialog';
import { MenuSelect, type MenuOption } from './MenuSelect';
import { Popover } from './Popover';

function TagInput({ value, onCommit, placeholder, list }: { value: string; onCommit: (v: string) => void; placeholder: string; list: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input
      value={v}
      list={list}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== value && onCommit(v)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (v !== value) onCommit(v);
        }
      }}
    />
  );
}

function CalendarEditor({
  query,
  onChange,
  types,
  tags,
  activeType,
  dateFields,
  projectOptions,
}: {
  query: CalendarQuery;
  onChange: (q: CalendarQuery) => void;
  types: readonly ObjType[];
  tags: readonly string[];
  activeType?: ObjType;
  dateFields: readonly PropertyDef[];
  projectOptions: MenuOption<string>[];
}) {
  const tr = useT();
  const setTypeEditor = useUI((s) => s.setTypeEditor);
  const listId = useMemo(() => 'cal-tags-' + Math.random().toString(36).slice(2), []);
  const typeOptions = useMemo(
    () => [
      { value: '', label: tr('Choose a type…') },
      ...types.map((t) => ({ value: t.id, label: `${t.icon} ${typeLabel(t, tr)}` })),
    ],
    [types, tr],
  );
  const fieldOptions = useMemo(
    () => [
      { value: '', label: tr('Automatic') },
      { value: 'note', label: tr('Note date') },
      ...dateFields.map((d) => ({ value: d.key, label: propertyLabel(activeType, d, tr) })),
    ],
    [dateFields, activeType, tr],
  );

  return (
    <div className="ls-editor cal-editor">
      <div className="cal-editor-field">
        <span className="cal-editor-label">{tr('Source')}</span>
        <div className="segmented small">
          <button
            type="button"
            className={query.source === 'type' ? 'active' : ''}
            onClick={() => query.source !== 'type' && onChange({ ...query, source: 'type', field: '' })}
          >
            {tr('Type')}
          </button>
          <button
            type="button"
            className={query.source === 'tag' ? 'active' : ''}
            onClick={() => query.source !== 'tag' && onChange({ ...query, source: 'tag', field: '' })}
          >
            {tr('Tag')}
          </button>
        </div>
      </div>
      {query.source === 'type' ? (
        <label>
          <span>{tr('Type')}</span>
          <MenuSelect
            look="field"
            label={tr('Type')}
            value={query.type ?? ''}
            onChange={(type) => onChange({ ...query, type, field: '' })}
            options={typeOptions}
          />
        </label>
      ) : (
        <label>
          <span>{tr('Tag')}</span>
          <span className="ls-hash">
            #
            <TagInput
              value={query.tag ?? ''}
              placeholder={tr('e.g. bill')}
              list={listId}
              onCommit={(raw) => {
                const tag = normalizeTagName(raw);
                onChange({ ...query, tag, field: tag === normalizeTagName(query.tag ?? '') ? (query.field ?? '') : '' });
              }}
            />
          </span>
          <datalist id={listId}>
            {tags.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </label>
      )}
      <label>
        <span>{tr('Date field')}</span>
        <MenuSelect
          look="field"
          label={tr('Date field')}
          value={query.field ?? ''}
          onChange={(field) => onChange({ ...query, field })}
          options={fieldOptions}
        />
      </label>
      <label className="cal-project-field">
        <span>{tr('Project')}</span>
        <MenuSelect
          look="field"
          label={tr('Project')}
          value={query.projectId ?? ''}
          onChange={(id) => {
            const { projectId: _previous, ...rest } = query;
            onChange(id ? { ...rest, projectId: id } : rest);
          }}
          options={projectOptions}
        />
      </label>
      {query.source === 'type' && activeType && dateFields.length === 0 && activeType.id !== 'daily' && activeType.id !== AI_LOG_TYPE && (
        <div className="cal-editor-hint">
          <span>{tr('{type} has no date field yet, so notes sit on the day they were created. Add one (for example “Shift day”) and pick it here.', { type: typeLabel(activeType, tr) })}</span>
          <button type="button" className="btn small" onClick={() => setTypeEditor(activeType.id)}>
            <Plus size={14} /> {tr('Add a date field')}
          </button>
        </div>
      )}
    </div>
  );
}

/** Inline Notion-style month view for a single object type or #tag inside any note. */
export function CalendarBlockView({
  query,
  onChange,
  editable = true,
  startEditing = false,
}: {
  query: CalendarQuery;
  onChange?: (q: CalendarQuery) => void;
  editable?: boolean;
  startEditing?: boolean;
}) {
  const tr = useT();
  const open = useOpen();
  const dayStartHour = useUI((s) => s.dayStartHour);
  const objects = useActiveObjects();
  const allTypes = useData((s) => s.types);
  const items = useTaggedItems();
  const links = useData((s) => s.links);

  const [local, setLocal] = useState<CalendarQuery>(query);
  useEffect(() => setLocal(query), [query]);
  const q = onChange ? query : local;
  const change = (next: CalendarQuery) => {
    setPickingExisting(false);
    if (onChange) onChange(next);
    else setLocal(next);
  };

  const [editing, setEditing] = useState(startEditing);
  const [month, setMonth] = useState(() => startOfMonth(fromISODate(todayISO())));
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [dragEntry, setDragEntry] = useState<CalendarEntry | null>(null);
  const [dropDay, setDropDay] = useState<string | null>(null);
  const [pickingExisting, setPickingExisting] = useState(false);
  const [pickQuery, setPickQuery] = useState('');
  const [ctxMenu, setCtxMenu] = useState<{ entry: CalendarEntry; x: number; y: number } | null>(null);
  const addExistingBtn = useRef<HTMLButtonElement>(null);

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

  const nonAiTypes = useMemo(() => allTypes.filter((t) => t.space !== 'ai'), [allTypes]);
  const tag = normalizeTagName(q.tag ?? '');
  const activeType = q.source === 'type' ? allTypes.find((t) => t.id === q.type) : supertagFor(allTypes, tag);
  const dateFields = useMemo(() => dateFieldChoices(activeType), [activeType]);
  const allTags = useMemo(() => [...new Set(items.flatMap((i) => i.tags))].sort(), [items]);

  const scope = useMemo(() => calendarProjectScope(q.projectId, objects, links), [q.projectId, objects, links]);
  const projectName = scope?.project ? displayTitle(scope.project, tr) : scope ? tr('Unavailable project') : '';
  const projectOptions = useMemo(() => [
    { value: '', label: tr('All projects') },
    ...(scope && !scope.project ? [{ value: q.projectId!, label: tr('Unavailable project') }] : []),
    ...objects.filter((o) => o.typeId === 'project')
      .map((o) => ({ value: o.id, label: displayTitle(o, tr) }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })),
  ], [objects, tr, q.projectId, scope]);

  const configured = q.source === 'type' ? Boolean(activeType) : Boolean(tag);
  const writableField = useMemo(() => writableDateField(q, activeType), [q, activeType]);
  const isMovableType = Boolean(activeType && activeType.id !== 'daily' && activeType.id !== AI_LOG_TYPE);
  // Only a real date field can be written: `dailyDate` belongs to daily notes and AI logs, never to other notes.
  const canAcceptTypeDrop = Boolean(editable && configured && (!scope || scope.project) && q.source === 'type' && isMovableType && writableField);
  const canQuickCreate = canAcceptTypeDrop;
  const canDropAny = Boolean(editable && (canAcceptTypeDrop || (q.source === 'tag' && writableField)));

  const entriesByDate = useMemo(
    () =>
      calendarEntries({
        query: q,
        projectScope: scope,
        objects,
        types: allTypes,
        items,
        titleOf: (o) => displayTitle(o, tr),
        createdDay: (o) => toISODate(logicalDay(new Date(o.createdAt), dayStartHour)),
      }),
    [q, scope, objects, allTypes, items, tr, dayStartHour],
  );

  const days = useMemo(() => {
    const out: Date[] = [];
    for (let d = startOfWeek(startOfMonth(month)); d <= endOfWeek(endOfMonth(month)); d = addDays(d, 1)) out.push(d);
    return out;
  }, [month]);

  const today = todayISO();
  const monthPrefix = format(month, 'yyyy-MM-');
  const monthCount = useMemo(() => {
    let total = 0;
    for (const [date, list] of entriesByDate) if (date.startsWith(monthPrefix)) total += list.length;
    return total;
  }, [entriesByDate, monthPrefix]);

  const fieldLabel = useMemo(() => {
    if (!q.field) return '';
    if (q.field === 'note') return tr('Note date');
    const def = dateFields.find((d) => d.key === q.field);
    return def ? propertyLabel(activeType, def, tr) : '';
  }, [q.field, dateFields, activeType, tr]);

  const openEntry = (it: CalendarEntry, e: React.MouseEvent) => {
    open(objPath(it.objectId), e);
    if (it.path) window.setTimeout(() => requestJump(it.objectId, it.path!), 60);
  };

  const stepMonth = (dir: number) => {
    setMonth((m) => startOfMonth(addMonths(m, dir)));
    setSelectedDay(null);
    setPickingExisting(false);
  };

  const assignObjectToDay = async (objectId: string, targetIso: string) => {
    if (!editable || q.source !== 'type' || !activeType || !writableField) return;
    if (objectId.startsWith('daily-') || objectId.startsWith('ai-log-') || (scope && !scope.noteIds.has(objectId))) return;
    await setProp(objectId, writableField, targetIso);
  };

  const createOnDay = async (iso: string, e: React.MouseEvent) => {
    if (!canQuickCreate || !activeType) return;
    if (!writableField) return;
    const obj = await createObject(activeType.id, { props: { [writableField]: iso } }, { linkedProjectId: scope?.project?.id });
    open(`${objPath(obj.id)}?new=1`, e);
  };

  const moveEntryToDay = async (entry: CalendarEntry, targetIso: string) => {
    if (!editable || entry.date === targetIso) return;
    if (q.source === 'type') {
      const key = entry.fieldKey ?? writableField;
      if (key) await setProp(entry.objectId, key, targetIso);
      return;
    }
    const key = entry.fieldKey ?? writableField;
    if (!key) return;
    if (q.source === 'tag' && activeType && entry.path) {
      await saveObject(entry.objectId, (cur) => ({
        content: patchItemFieldInDoc(cur.content, entry.path!, activeType.id, key, targetIso) ?? cur.content,
      }));
    }
  };

  const removeEntryFromCalendar = async (entry: CalendarEntry) => {
    if (!editable) return;
    if (q.source === 'type') {
      if (entry.fieldKey) await setProp(entry.objectId, entry.fieldKey, null);
      return;
    }
    if (q.source === 'tag' && activeType && entry.path && entry.fieldKey) {
      await saveObject(entry.objectId, (cur) => ({
        content: patchItemFieldInDoc(cur.content, entry.path!, activeType.id, entry.fieldKey!, null) ?? cur.content,
      }));
    }
  };

  const canRemoveEntry = (entry: CalendarEntry) => {
    if (!editable) return false;
    if (q.source === 'type') return Boolean(entry.fieldKey);
    return Boolean(q.source === 'tag' && activeType && entry.path && entry.fieldKey);
  };

  const openEntryMenu = (entry: CalendarEntry, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu({
      entry,
      x: Math.max(8, Math.min(e.clientX, window.innerWidth - 200)),
      y: Math.max(8, Math.min(e.clientY, window.innerHeight - 140)),
    });
  };

  const selectedEntries = selectedDay ? (entriesByDate.get(selectedDay) ?? []) : [];
  const existingCandidates = useMemo(() => {
    if (!canQuickCreate || !activeType || !selectedDay) return [];
    const onDay = new Set(selectedEntries.map((e) => e.objectId));
    return objects
      .filter((o) => !o.deletedAt && o.typeId === activeType.id && !onDay.has(o.id) && (!scope || scope.noteIds.has(o.id)))
      .filter((o) => includesText(displayTitle(o, tr), pickQuery) || (o.title && includesText(o.title, pickQuery)))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 12);
  }, [canQuickCreate, activeType, selectedDay, selectedEntries, objects, scope, pickQuery, tr]);

  const toggleDay = (iso: string) => {
    setPickingExisting(false);
    if (!configured) {
      if (editable && onChange) setEditing(true);
      return;
    }
    setSelectedDay((prev) => (prev === iso ? null : iso));
  };

  const canAcceptExternalDrag = (types: readonly string[]) => {
    if (!canAcceptTypeDrop || !activeType) return false;
    if (!types.includes('application/x-orbit-object')) return false;
    const typeMarkers = types.filter((t) => t.startsWith('application/x-orbit-type-'));
    if (!typeMarkers.length) return true;
    return typeMarkers.includes(`application/x-orbit-type-${activeType.id.toLowerCase()}`);
  };

  return (
    <div className="cal-block">
      <div className="ls-head cal-block-head">
        <CalendarDays size={14} />
        {configured ? (
          <span className={`ls-summary${projectName ? ' cal-scoped-summary' : ''}`}>
            {q.source === 'type' && activeType ? (
              <strong>
                {activeType.icon} {typeLabel(activeType, tr)}
              </strong>
            ) : (
              <strong>#{tag}</strong>
            )}
            {fieldLabel ? <span> · {fieldLabel}</span> : null}
            {projectName && (
              <span className="cal-project-summary" title={tr('Project') + ': ' + projectName}>
                <span className="cal-project-separator" aria-hidden="true"> · </span>{projectName}
              </span>
            )}
          </span>
        ) : (
          <span className="ls-summary muted">{tr('Calendar: pick a type or tag')}</span>
        )}
        <div className="cal-block-nav">
          <button type="button" className="icon-btn tiny" title={tr('Previous month')} aria-label={tr('Previous month')} onClick={() => stepMonth(-1)}>
            <ChevronLeft size={14} />
          </button>
          <span className="cal-block-month">{dateLabel(month, tr, 'MMMM yyyy', 'yyyy年M月')}</span>
          <button type="button" className="icon-btn tiny" title={tr('Next month')} aria-label={tr('Next month')} onClick={() => stepMonth(1)}>
            <ChevronRight size={14} />
          </button>
          <button
            type="button"
            className="btn small cal-block-today"
            onClick={() => {
              setMonth(startOfMonth(fromISODate(todayISO())));
              setSelectedDay(null);
              setPickingExisting(false);
            }}
          >
            {tr('Today')}
          </button>
        </div>
        {configured && <span className="ls-count">{monthCount}</span>}
        {editable && onChange && (
          <button
            type="button"
            className={`icon-btn tiny${editing ? ' active' : ''}`}
            title={tr('Edit calendar')}
            aria-label={tr('Edit calendar')}
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            <Pencil size={13} />
          </button>
        )}
      </div>

      {editing && editable && onChange && (
        <CalendarEditor query={q} onChange={change} types={nonAiTypes} tags={allTags} activeType={activeType} dateFields={dateFields} projectOptions={projectOptions} />
      )}

      <div className="month-grid cal-block-grid">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => (
              <div key={d} className="month-dow" style={{ color: `var(--wd-${i})` }}>
                {isChinese(tr.language) ? dateLabel(new Date(2024, 0, 7 + i), tr, 'EEEEEE') : d}
              </div>
            ))}
            {days.map((d) => {
              const iso = toISODate(d);
              const list = entriesByDate.get(iso) ?? [];
              const activeDay = selectedDay === iso;
              const isDropTarget = dropDay === iso;
              return (
                <div
                  key={iso}
                  className={`month-cell${isSameMonth(d, month) ? '' : ' other'}${iso === today ? ' today' : ''}${activeDay ? ' cal-day-active' : ''}${isDropTarget ? ' cal-drop-target' : ''}`}
                  onClick={() => toggleDay(iso)}
                  onDragOver={(e) => {
                    const hasExternal = canAcceptExternalDrag(Array.from(e.dataTransfer?.types ?? []));
                    if (!canDropAny || (!dragEntry && !hasExternal)) return;
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = 'move';
                    if (dropDay !== iso) setDropDay(iso);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropDay((cur) => (cur === iso ? null : cur));
                  }}
                  onDrop={(e) => {
                    const externalId = e.dataTransfer?.getData('application/x-orbit-object');
                    if (!canDropAny || (!dragEntry && !externalId)) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setDropDay(null);
                    if (dragEntry) {
                      const moved = dragEntry;
                      setDragEntry(null);
                      void moveEntryToDay(moved, iso);
                      return;
                    }
                    if (externalId && canAcceptTypeDrop && activeType) {
                      const dropped = objects.find((o) => o.id === externalId && !o.deletedAt);
                      if (dropped && dropped.typeId === activeType.id) {
                        void assignObjectToDay(dropped.id, iso);
                      }
                    }
                  }}
                >
                  <div className="month-cell-head">
                    <button
                      type="button"
                      className="month-num"
                      aria-label={dailyTitle(iso, tr)}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleDay(iso);
                      }}
                    >
                      {d.getDate()}
                    </button>
                    {canQuickCreate && activeType && (
                      <button
                        type="button"
                        className="cal-cell-add"
                        title={tr('New {type}', { type: typeLabel(activeType, tr) })}
                        aria-label={tr('New {type}', { type: typeLabel(activeType, tr) })}
                        onClick={(e) => {
                          e.stopPropagation();
                          void createOnDay(iso, e);
                        }}
                      >
                        <Plus size={12} />
                      </button>
                    )}
                  </div>
                  {list.slice(0, 3).map((it) => {
                    const draggable = editable && canDragCalendarEntry(it, q, activeType);
                    return (
                      <button
                        key={it.key}
                        type="button"
                        className={`month-item${it.done ? ' done' : ''}${dragEntry?.key === it.key ? ' is-dragging' : ''}`}
                        style={{ ['--type-color' as any]: it.color }}
                        title={it.label}
                        draggable={draggable}
                        onDragStart={(e) => {
                          if (!draggable) return;
                          e.stopPropagation();
                          setDragEntry(it);
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('application/x-orbit-object', it.objectId);
                          e.dataTransfer.setData('text/plain', it.label);
                        }}
                        onDragEnd={() => {
                          setDragEntry(null);
                          setDropDay(null);
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          openEntry(it, e);
                        }}
                        onContextMenu={(e) => openEntryMenu(it, e)}
                      >
                        <span className={it.icon ? 'cal-icon' : 'cal-icon cal-dot'} aria-hidden={!it.icon}>
                          {it.icon || '•'}
                        </span>{' '}
                        <span className="cal-label">{it.label}</span>
                      </button>
                    );
                  })}
                  {list.length > 3 && <div className="month-more">{tr('+{count} more', { count: list.length - 3 })}</div>}
                </div>
              );
            })}
          </div>
          {configured && monthCount === 0 && (
            <div className="empty-inline center cal-block-empty">
              <strong>{tr('Nothing in this month yet.')}</strong>
            </div>
          )}
          {selectedDay && (
            <div className="cal-day-panel">
              <div className="cal-day-panel-head">
                <strong>{dailyTitle(selectedDay, tr)}</strong>
                <span className="ls-count">{selectedEntries.length}</span>
                <button type="button" className="icon-btn tiny" title={tr('Close')} aria-label={tr('Close')} onClick={() => setSelectedDay(null)}>
                  <X size={13} />
                </button>
              </div>
              {selectedEntries.length ? (
                <div className="cal-day-list">
                  {selectedEntries.map((it) => {
                    const draggable = editable && canDragCalendarEntry(it, q, activeType);
                    return (
                      <button
                        key={it.key}
                        type="button"
                        className={`month-item cal-day-item${it.done ? ' done' : ''}${dragEntry?.key === it.key ? ' is-dragging' : ''}`}
                        style={{ ['--type-color' as any]: it.color }}
                        draggable={draggable}
                        onDragStart={(e) => {
                          if (!draggable) return;
                          e.stopPropagation();
                          setDragEntry(it);
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('application/x-orbit-object', it.objectId);
                          e.dataTransfer.setData('text/plain', it.label);
                        }}
                        onDragEnd={() => {
                          setDragEntry(null);
                          setDropDay(null);
                        }}
                        onClick={(e) => openEntry(it, e)}
                        onContextMenu={(e) => openEntryMenu(it, e)}
                      >
                        {it.icon && <span>{it.icon}</span>} <span>{it.label}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="muted small cal-day-empty">{tr('Nothing on this day.')}</p>
              )}
              {canQuickCreate && activeType && (
                <div className="cal-day-actions">
                  <button type="button" className="btn small" onClick={(e) => void createOnDay(selectedDay, e)}>
                    <Plus size={13} /> {tr('New {type}', { type: typeLabel(activeType, tr) })}
                  </button>
                  <button
                    type="button"
                    ref={addExistingBtn}
                    className="btn-ghost small"
                    onClick={() => {
                      setPickQuery('');
                      setPickingExisting((v) => !v);
                    }}
                  >
                    {tr('Add existing')}
                  </button>
                  {pickingExisting && (
                    <Popover anchor={addExistingBtn.current} onClose={() => setPickingExisting(false)} className="rel-picker">
                      <input
                        autoFocus
                        placeholder={tr('Search {type}…', { type: typeLabel(activeType, tr, 'objects') })}
                        value={pickQuery}
                        onChange={(e) => setPickQuery(e.target.value)}
                      />
                      <div className="rel-options">
                        {existingCandidates.map((o) => (
                          <button
                            key={o.id}
                            type="button"
                            onClick={() => {
                              void assignObjectToDay(o.id, selectedDay);
                              setPickingExisting(false);
                            }}
                          >
                            {o.icon || activeType.icon} {displayTitle(o, tr)}
                          </button>
                        ))}
                        {existingCandidates.length === 0 && <div className="muted small pad">{tr('Nothing else to add.')}</div>}
                      </div>
                    </Popover>
                  )}
                </div>
              )}
            </div>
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
            <button
              type="button"
              className="menu-item"
              role="menuitem"
              onClick={(e) => {
                const target = ctxMenu.entry;
                setCtxMenu(null);
                openEntry(target, e);
              }}
            >
              <ExternalLink size={14} /> {tr('Open')}
            </button>
            {canRemoveEntry(ctxMenu.entry) && (
              <button
                type="button"
                className="menu-item"
                role="menuitem"
                onClick={() => {
                  const target = ctxMenu.entry;
                  setCtxMenu(null);
                  void removeEntryFromCalendar(target);
                }}
              >
                <CalendarOff size={14} /> {tr('Remove from calendar')}
              </button>
            )}
            {editable &&
              q.source === 'type' &&
              !ctxMenu.entry.objectId.startsWith('daily-') &&
              !ctxMenu.entry.objectId.startsWith('ai-log-') && (
                <button
                  type="button"
                  className="menu-item danger"
                  role="menuitem"
                  onClick={async () => {
                    const target = ctxMenu.entry;
                    setCtxMenu(null);
                    const ok = await askConfirm({
                      title: tr('Move this note to Trash? You can restore it from Trash.'),
                      confirmLabel: tr('Move to Trash'),
                      danger: true,
                    });
                    if (ok) void softDelete(target.objectId);
                  }}
                >
                  <Trash2 size={14} /> {tr('Move to Trash')}
                </button>
              )}
          </div>,
          document.body,
        )}
    </div>
  );
}
