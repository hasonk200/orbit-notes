import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, RefreshCw } from 'lucide-react';
import type { Space } from '../db/schema';
import { spaceOf } from '../lib/spaces';
import { openAndRefreshHome } from '../lib/spaceHome';
import { usePane } from '../store/pane';
import { useTabs } from '../store/tabs';
import { useData, useObjMap } from '../store/dataStore';
import { useT, useUI } from '../store/uiStore';
import { useRefresh } from '../mobile/refresh';
import { useIsMobile } from '../mobile/useIsMobile';
import { BottomSheet, SheetGroup, SheetItem, useBottomSheetClose } from '../mobile/BottomSheet';
import { dismissToast, showToast } from './Toast';
import { OrbitLogo } from './OrbitLogo';
import { Popover } from './Popover';

/** Open AI to-dos: how many wait for the user, and how many the AI left for itself. */
export function useAiTodoCounts() {
  const tasks = useData((s) => s.tasks);
  const objMap = useObjMap();
  return useMemo(() => {
    let confirm = 0;
    let next = 0;
    for (const t of tasks) {
      if (!t.aiTodo || t.done || !t.text.trim()) continue;
      const src = objMap.get(t.objectId);
      if (!src || src.deletedAt) continue;
      if (t.aiTodo.kind === 'confirm') confirm++;
      else next++;
    }
    return { confirm, next };
  }, [tasks, objMap]);
}

function useSpaceCounts() {
  const objects = useData((s) => s.objects);
  return useMemo(() => {
    const c = { me: 0, ai: 0 };
    for (const o of objects) if (!o.deletedAt && !o.syncConflictOf) c[spaceOf(o)]++;
    return c;
  }, [objects]);
}

/** Change space and land on its home screen. */
export function switchSpace(space: Space, mobile: boolean) {
  const ui = useUI.getState();
  if (ui.space !== space) ui.setSpace(space);
  // My space opens where the Orbit button always went; the AI workspace opens its own home.
  const home = space === 'ai' || mobile ? '/home' : '/';
  ui.mainGo?.(home);
}

export function SpaceIcon({ space, size = 20 }: { space: Space; size?: number }) {
  return space === 'ai' ? (
    <span className="space-emoji" style={{ fontSize: Math.round(size * 0.85) }} aria-hidden>
      🤖
    </span>
  ) : (
    <OrbitLogo size={size} />
  );
}

export const spaceName = (space: Space) => (space === 'ai' ? 'AI workspace' : 'My space');

function SpaceChoices({ onPick, mobile }: { onPick: (s: Space) => void; mobile: boolean }) {
  const tr = useT();
  const current = useUI((s) => s.space);
  const counts = useSpaceCounts();
  const { confirm } = useAiTodoCounts();
  const rows: { space: Space; hint: string }[] = [
    { space: 'me', hint: tr('Your own notes · {count}', { count: counts.me }) },
    { space: 'ai', hint: tr('AI logs, to-dos and documents · {count}', { count: counts.ai }) },
  ];
  if (mobile) {
    return (
      <SheetGroup>
        {rows.map((r) => (
          <SheetItem
            key={r.space}
            icon={<SpaceIcon space={r.space} size={22} />}
            label={
              <span className="space-choice-text">
                <strong>{tr(spaceName(r.space))}</strong>
                <span>{r.hint}</span>
              </span>
            }
            right={
              <span className="space-choice-right">
                {r.space === 'ai' && confirm > 0 && <span className="space-badge" title={tr('Waiting for you')}>{confirm}</span>}
                {current === r.space && <Check size={20} className="space-check" />}
              </span>
            }
            onClick={() => onPick(r.space)}
          />
        ))}
      </SheetGroup>
    );
  }
  return (
    <>
      <div className="menu-label">{tr('Switch space')}</div>
      {rows.map((r) => (
        <button key={r.space} type="button" className={`menu-item space-choice${current === r.space ? ' is-current' : ''}`} aria-pressed={current === r.space} onClick={() => onPick(r.space)}>
          <span className="space-choice-icon">
            <SpaceIcon space={r.space} size={20} />
          </span>
          <span className="space-choice-text">
            <strong>{tr(spaceName(r.space))}</strong>
            <span>{r.hint}</span>
          </span>
          {r.space === 'ai' && confirm > 0 && <span className="space-badge" title={tr('Waiting for you')}>{confirm}</span>}
          {current === r.space && <Check size={16} className="space-check" />}
        </button>
      ))}
    </>
  );
}

function MobileSpaceSheet({ onPick }: { onPick: (s: Space) => void }) {
  const close = useBottomSheetClose();
  return <SpaceChoices onPick={(s) => close(() => onPick(s))} mobile />;
}

/** The logo is a Home shortcut; only the name and chevron open the space picker. */
export function SpaceSwitcher() {
  const tr = useT();
  const mobile = useIsMobile();
  const space = useUI((s) => s.space);
  const { confirm } = useAiTodoCounts();
  const { path, go } = usePane();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const refreshingFromTab = useRefresh((s) => s.busy);
  const refreshing = busy || refreshingFromTab;
  const working = useRef(false);
  const lastFeedback = useRef<number | undefined>(undefined);
  const currentPath = useRef(path);
  currentPath.current = path;
  const picker = useRef<HTMLButtonElement>(null);
  const choices = useRef<HTMLDivElement>(null);
  const choicesId = useId();

  const closePicker = useCallback(() => {
    if (choices.current?.contains(document.activeElement)) picker.current?.focus({ preventScroll: true });
    setOpen(false);
  }, []);
  useEffect(() => {
    if (open && !mobile) choices.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
  }, [mobile, open]);
  const pick = (s: Space) => {
    closePicker();
    switchSpace(s, mobile);
  };
  const notify = (message: string) => {
    if (lastFeedback.current !== undefined) dismissToast(lastFeedback.current);
    lastFeedback.current = showToast({ message }, 3000);
  };
  const goHome = async () => {
    if (working.current || useRefresh.getState().busy) return;
    if (document.querySelector('.pane-main [data-unsaved-local-file]')) {
      notify(tr('Save your local Markdown file before going home.'));
      return;
    }
    const activeTab = useTabs.getState().active;
    closePicker();
    working.current = true;
    setBusy(true);
    try {
      const result = await openAndRefreshHome(() => {
        // Saving may take a moment. Never pull the user away from a new tab or space.
        if (currentPath.current !== path || useUI.getState().space !== space || (!mobile && useTabs.getState().active !== activeTab)) return false;
        // The file could become dirty while another pane's draft is being saved.
        if (document.querySelector('.pane-main [data-unsaved-local-file]')) {
          notify(tr('Save your local Markdown file before going home.'));
          return false;
        }
        if (path.split('?')[0] !== '/home') go('/home');
        else document.querySelector('.pane-main .pane-body')?.scrollTo({ top: 0 });
        return true;
      });
      if (result === 'refreshed') notify(tr('Home refreshed'));
      else if (result === 'unsaved') notify(tr('Couldn’t save your edits. Try again before leaving.'));
      else if (result === 'refresh-error') notify(tr('Couldn’t refresh Home.'));
      else if (result === 'sync-error') notify(tr('Home refreshed, but sync didn’t finish.'));
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  // The indicator is deliberately outside both hit areas.
  const waiting = space === 'me' && confirm > 0;
  const label = tr('Switch space (current: {name})', { name: tr(spaceName(space)) });
  const homeLabel = tr('Go to Home and refresh');

  return (
    <div className={mobile ? 'm-pill space-pill' : 'space-brand'}>
      <button type="button" className="space-home-button" onClick={() => void goHome()} aria-label={homeLabel} title={homeLabel} aria-busy={refreshing}>
        <span className={mobile ? 'm-brand-mark' : 'space-home-mark'}>
          {refreshing ? <RefreshCw size={mobile ? 18 : 16} className="space-home-spinner" aria-hidden="true" /> : <SpaceIcon space={space} size={mobile ? 22 : 20} />}
        </span>
      </button>
      <button
        ref={picker}
        type="button"
        className="space-picker-button"
        onClick={() => setOpen((v) => !v)}
        aria-label={label}
        title={label}
        aria-haspopup={mobile ? 'dialog' : undefined}
        aria-expanded={open}
        aria-controls={open && !mobile ? choicesId : undefined}
      >
        <span className={mobile ? 'm-brand' : 'space-brand-name'}>{tr(spaceName(space))}</span>
        <ChevronDown size={mobile ? 16 : 14} className="space-chevron" aria-hidden="true" />
      </button>
      {waiting && (
        <span
          className="space-dot"
          role="img"
          aria-label={tr('{count} waiting for you', { count: confirm })}
          title={tr('{count} waiting for you', { count: confirm })}
          // A touch near the dot must land here, not snap to the adjacent picker button.
          onClick={(event) => event.stopPropagation()}
        />
      )}
      {open && (mobile ? (
        <BottomSheet onClose={closePicker} title={tr('Switch space')} label={tr('Switch space')}>
          <MobileSpaceSheet onPick={pick} />
        </BottomSheet>
      ) : (
        <Popover anchor={picker.current} onClose={closePicker} className="menu space-menu">
          <div ref={choices} id={choicesId} role="group" aria-label={tr('Switch space')} onKeyDown={(event) => {
            const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
            if (!keys.includes(event.key)) return;
            const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'));
            if (!buttons.length) return;
            event.preventDefault();
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            const next = event.key === 'Home' ? 0
              : event.key === 'End' ? buttons.length - 1
                : (buttons.length + index + (event.key === 'ArrowDown' ? 1 : -1)) % buttons.length;
            buttons[next]?.focus({ preventScroll: true });
          }}>
            <SpaceChoices onPick={pick} mobile={false} />
          </div>
        </Popover>
      ))}
    </div>
  );
}
