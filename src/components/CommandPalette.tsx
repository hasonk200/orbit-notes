import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { createObject, getOrCreateDayNote, prepareDiaryNavigation } from '../db/indexers';
import { displayTitle, useData } from '../store/dataStore';
import { aiLogTitle, isDayType, spaceOf, typesForSpace } from '../lib/spaces';
import { exactObjectPath, objPath, useOpen } from '../store/pane';
import { useT, useUI } from '../store/uiStore';
import { docText } from '../lib/content';
import { buildNoteSearch, includesText, normalizeText, scopedResults } from '../lib/search';
import { isComposing } from '../lib/keyboard';
import { propertyLabel, typeLabel } from '../lib/typeLabels';
import { dailyTitle, parseQuickDate, todayISO } from '../lib/dates';
import { formatPropValue } from './PropertyPanel';
import { Modal } from './Popover';

type OpenKeys = { altKey?: boolean; metaKey?: boolean; ctrlKey?: boolean };
const SEARCH_PAGE = 12;

interface Cmd {
  key: string;
  icon: React.ReactNode;
  label: string;
  hint?: string;
  snippet?: string;
  section: string;
  run: (keys: OpenKeys) => void | Promise<void>;
}

function snippetAround(text: string, terms: string[], len = 110) {
  const lower = normalizeText(text);
  let i = -1;
  for (const t of terms) {
    i = lower.indexOf(t.toLowerCase());
    if (i >= 0) break;
  }
  if (i < 0) return text.slice(0, len);
  const start = Math.max(0, i - 30);
  return (start > 0 ? '…' : '') + text.slice(start, start + len).replace(/\s+/g, ' ') + (start + len < text.length ? '…' : '');
}

export function CommandPalette() {
  const tr = useT();
  const setPalette = useUI((s) => s.setPalette);
  const objects = useData((s) => s.objects);
  const types = useData((s) => s.types);
  const collections = useData((s) => s.collections);
  const space = useUI((s) => s.space);
  const open = useOpen();
  const [q, setQ] = useState('');
  // Search looks in the space you are in; one tap widens it to both spaces.
  const [scope, setScope] = useState<'space' | 'all'>('space');
  const [index, setIndex] = useState(0);
  const [limit, setLimit] = useState(SEARCH_PAGE);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const close = () => setPalette(false);

  const { search, texts, objectMap } = useMemo(() => {
    const typeMap = new Map(types.map((t) => [t.id, t]));
    const objectMap = new Map(objects.map((o) => [o.id, o]));
    const titleOf = (id: string) => displayTitle(objectMap.get(id), tr);
    const texts = new Map<string, string>();
    const docs = objects
      .filter((o) => !o.deletedAt)
      .map((o) => {
        const body = docText(o.content, titleOf);
        texts.set(o.id, body);
        const type = typeMap.get(o.typeId);
        const props = (type?.properties ?? []).flatMap((def) => {
          const value = o.props[def.key];
          const label = propertyLabel(type, def, tr);
          const formatted = formatPropValue(def, value, objectMap, type, tr);
          const original = typeof value === 'string' && def.kind !== 'relation' ? value : '';
          return [...new Set([label, def.name, formatted, original])].filter(Boolean);
        }).join(' ');
        const title = displayTitle(o, tr);
        return { id: o.id, title: title === o.title ? title : `${title} ${o.title}`, props, body, tags: o.tags.join(' ') };
      });
    return { search: buildNoteSearch(docs), texts, objectMap };
  }, [objects, types, tr]);

  // Expanding a page or toggling the scope should not re-run full-text ranking.
  const ranked = useMemo(() => q.trim() ? search(q.trim(), Infinity) : [], [q, search]);
  const cmds = useMemo<Cmd[]>(() => {
    const typeMap = new Map(types.map((t) => [t.id, t]));
    const spaceTypes = typesForSpace(types, objects, space);
    const query = q.trim();
    const out: Cmd[] = [];
    const go = (path: string) => (keys: OpenKeys) => {
      close();
      open(path, keys);
    };
    if (query) {
      const { visible, elsewhere, matches } = scopedResults(ranked, objectMap, scope === 'space' ? space : 'all', limit);
      for (const r of visible) {
        const o = objectMap.get(r.id);
        if (!o) continue;
        const otherSpace = spaceOf(o) !== space;
        const t = typeMap.get(o.typeId);
        out.push({
          key: o.id,
          icon: o.icon || t?.icon,
          label: displayTitle(o, tr),
          hint: t && (otherSpace ? `${spaceOf(o) === 'ai' ? '🤖' : '🪐'} ` : '') + typeLabel(t, tr),
          snippet: snippetAround(texts.get(o.id) ?? '', r.terms),
          section: tr('Objects'),
          run: go(exactObjectPath(o.id)),
        });
      }
      if (visible.length < matches) {
        out.push({
          key: 'show-more-results',
          icon: '⋯',
          label: tr('Show {more} more results ({shown} of {total})', { more: Math.min(SEARCH_PAGE, matches - visible.length), shown: visible.length, total: matches }),
          section: tr('Objects'),
          run: () => {
            setLimit(limit + SEARCH_PAGE);
            setIndex(visible.length);
            // The button is replaced by the next result; retain keyboard navigation.
            inputRef.current?.focus({ preventScroll: true });
          },
        });
      }
      if (elsewhere) {
        out.push({
          key: 'search-all',
          icon: space === 'ai' ? '🪐' : '🤖',
          label: tr('{count} more in {space}: search both spaces', { count: elsewhere, space: tr(space === 'ai' ? 'My space' : 'AI workspace') }),
          section: tr('Objects'),
          run: () => setScope('all'),
        });
      }
      const date = parseQuickDate(query);
      if (date) {
        out.push({
          key: 'date',
          icon: '◷',
          label: space === 'ai' ? aiLogTitle(date, tr) : dailyTitle(date, tr),
          hint: tr('Open day'),
          section: tr('Jump to'),
          run: async (keys) => {
            await prepareDiaryNavigation(date);
            go(`/calendar?mode=day&date=${date}`)(keys);
          },
        });
      }
      for (const t of spaceTypes) {
        const day = isDayType(t.id);
        out.push({
          key: 'new-' + t.id,
          icon: t.icon,
          label: day ? typeLabel(t, tr) : tr('New {type}: “{title}”', { type: typeLabel(t, tr), title: query }),
          hint: day ? tr(space === 'ai' ? 'Today’s AI log' : 'Today’s note') : undefined,
          section: tr('Create'),
          run: async (keys) => {
            const o = day ? await getOrCreateDayNote(todayISO(), space) : await createObject(t.id, { title: query, space });
            go(day && useUI.getState().calendarProjects[space] ? exactObjectPath(o.id) : objPath(o.id))(keys);
          },
        });
      }
    } else {
      const recent = objects
        .filter((o) => !o.deletedAt && spaceOf(o) === space)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 6);
      for (const o of recent) {
        const t = typeMap.get(o.typeId);
        out.push({ key: o.id, icon: o.icon || t?.icon, label: displayTitle(o, tr), hint: t && typeLabel(t, tr), section: tr('Recent'), run: go(exactObjectPath(o.id)) });
      }
    }
    const views: [string, string, string, string][] = [
      ['📅', tr(space === 'ai' ? 'Today’s AI log' : 'Today’s note'), 'today', space === 'ai' ? 'today ai log' : 'today daily note'],
      ['🗓️', tr('Diary'), '/calendar', 'diary calendar'],
      ['✓', tr('To-do'), '/todos', 'todo to-do'],
      ['🔁', tr('Routines'), '/routines', 'routine routines'],
      ['☑', tr('Tasks'), '/tasks', 'task tasks'],
      ['🕸', tr('Graph'), '/graph', 'graph'],
      ['#', tr('Tags'), '/tags', 'tag tags'],
      ['🧭', tr(space === 'ai' ? 'AI workspace home' : 'Explore'), '/home', space === 'ai' ? 'ai workspace home' : 'explore home'],
      ['🗑', tr('Trash'), '/trash', 'trash'],
      ['⚙', tr('Settings'), '/settings', 'settings'],
      ...spaceTypes.map((t): [string, string, string, string] => [
        t.icon,
        tr('All {type}', { type: typeLabel(t, tr) }),
        `/type/${t.id}`,
        `all ${t.name} ${t.id === 'page' ? 'note' : ''}`,
      ]),
      ...(space === 'ai' ? [] : collections).map((c) => {
        const t = typeMap.get(c.typeId);
        return [c.icon || '📁', `${t ? typeLabel(t, tr) + ' / ' : ''}${c.name}`, `/type/${c.typeId}?collection=${c.id}`, `${t?.name ?? ''} ${c.name}`] as [string, string, string, string];
      }),
    ];
    for (const [icon, label, path, en] of views) {
      if (query && !includesText(label, query) && !includesText(en, query)) continue;
      out.push({
        key: 'view-' + path,
        icon,
        label,
        section: tr('Go to'),
        run:
          path === 'today'
            ? async (keys) => {
                await prepareDiaryNavigation(todayISO());
                go(`/calendar?mode=day&date=${todayISO()}`)(keys);
              }
            : go(path),
      });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, ranked, texts, objectMap, objects, types, collections, tr, space, scope, limit, open]);

  useEffect(() => { setIndex(0); setLimit(SEARCH_PAGE); }, [q, scope, space]);
  useEffect(() => {
    listRef.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  let last = '';
  return (
    <Modal onClose={close} className="palette" label={tr('Search and commands')}>
      <div className="palette-input">
        <Search size={18} />
        <input
          ref={inputRef}
          autoFocus
          aria-label={tr('Search and commands')}
          placeholder={tr('Search everything, jump to a date (tomorrow, 2026-12-24), or create…')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (isComposing(e.nativeEvent)) return;
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setIndex((i) => Math.min(i + 1, Math.max(0, cmds.length - 1)));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setIndex((i) => Math.max(i - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              void cmds[index]?.run(e);
            }
          }}
        />
        <kbd>Esc</kbd>
      </div>
      <div className="palette-scope-bar">
        <span className="muted small">{tr('Where to search')}</span>
        <div className="palette-scope" role="group" aria-label={tr('Where to search')}>
          <button type="button" aria-pressed={scope === 'space'} onClick={() => setScope('space')} title={tr('Search only {space}', { space: tr(space === 'ai' ? 'AI workspace' : 'My space') })}>
            {space === 'ai' ? '🤖' : '🪐'} {tr('This space')}
          </button>
          <button type="button" aria-pressed={scope === 'all'} onClick={() => setScope('all')} title={tr('Search both spaces')}>
            {tr('All')}
          </button>
        </div>
      </div>
      <div className="palette-list" ref={listRef}>
        {cmds.map((c, i) => {
          const header = c.section !== last ? c.section : null;
          last = c.section;
          return (
            <div key={c.key}>
              {header && <div className="palette-section">{header}</div>}
              <button
                type="button"
                className={`palette-item${i === index ? ' is-active' : ''}`}
                onMouseMove={() => setIndex(i)}
                onClick={(e) => void c.run(e)}
              >
                <span className="palette-icon">{c.icon}</span>
                <span className="palette-main">
                  <span className="palette-label">{c.label}</span>
                  {c.snippet && <span className="palette-snippet">{c.snippet}</span>}
                </span>
                {c.hint && <span className="palette-hint">{c.hint}</span>}
              </button>
            </div>
          );
        })}
        {cmds.length === 0 && <div className="muted pad">{tr('No results.')}</div>}
      </div>
      <div className="palette-foot muted small">{tr('↑↓ to move · Enter to open · Alt+Enter opens in split view')}</div>
    </Modal>
  );
}
