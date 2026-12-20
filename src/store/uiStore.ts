import { create } from 'zustand';
import { resolveLanguage, translators, type Language } from '../lib/i18n';
import type { Space } from '../db/schema';
import { getDayStartHour, setDayStartHour } from '../lib/dates';

/** In-memory only; never collides with an imported type ID. */
export const MANAGE_TYPES = Symbol('manage object types');
type TypeEditorTarget = string | typeof MANAGE_TYPES | null;

export type Theme = 'light' | 'dark' | 'system';

function readTheme(): Theme {
  try {
    const t = typeof window === 'undefined' ? null : window.localStorage.getItem('orbit-theme');
    if (t === 'light' || t === 'dark' || t === 'system') return t;
  } catch {
    /* ignore */
  }
  return 'system';
}

function readLanguage(): Language {
  const preferred = typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language];
  try {
    const saved = typeof window === 'undefined' ? null : window.localStorage.getItem('orbit-language');
    return resolveLanguage(saved, preferred);
  } catch {
    return resolveLanguage(null, preferred);
  }
}

/** The space you are in is remembered on this device only. */
function readSpace(): Space {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem('orbit-space') === 'ai' ? 'ai' : 'me';
  } catch {
    return 'me';
  }
}

// Each workspace remembers its own main-calendar choice on this device, independently of note blocks.
function readCalendarProject(space: Space): string {
  try { return typeof localStorage !== 'undefined' ? localStorage.getItem('orbit-diary-project-' + space) || '' : ''; }
  catch { return ''; }
}

/** The AI workspace has its own accent colour, so you can tell at a glance where you are. */
export function applySpace(space: Space) {
  const root = document.documentElement;
  if (space === 'ai') root.setAttribute('data-space', 'ai');
  else root.removeAttribute('data-space');
}

const darkQuery = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
let currentTheme: Theme = 'system';

/**
 * Always sets data-theme to "light" or "dark" (System follows the OS and updates live), so every
 * `:root[data-theme='dark']` rule also applies when the theme is System and the OS is dark.
 */
export function applyTheme(t: Theme) {
  currentTheme = t;
  const resolved = t === 'system' ? (darkQuery?.matches ? 'dark' : 'light') : t;
  const root = document.documentElement;
  root.setAttribute('data-theme', resolved);
  root.setAttribute('data-theme-pref', t);
}

const followSystem = () => {
  if (currentTheme === 'system') applyTheme('system');
};
darkQuery?.addEventListener?.('change', followSystem);
// backup for browsers/webviews that don't fire 'change': re-check when the window comes back
if (typeof window !== 'undefined') {
  window.addEventListener('focus', followSystem);
  document.addEventListener('visibilitychange', followSystem);
}

interface SplitState {
  stack: string[];
  idx: number;
}

interface UIState {
  sidebarOpen: boolean;
  paletteOpen: boolean;
  theme: Theme;
  language: Language;
  /** Hours after midnight that still count as the day before (0–6, this device only). */
  dayStartHour: number;
  space: Space;
  calendarProjects: Record<Space, string>;
  setCalendarProject: (space: Space, id: string) => void;
  split: SplitState | null;
  typeEditor: TypeEditorTarget; // type id, 'new', or the management picker
  newMenuOpen: boolean;
  mainPath: string;
  mainGo: ((path: string) => void) | null;
  toggleSidebar: () => void;
  setSidebar: (v: boolean) => void;
  setPalette: (v: boolean) => void;
  setTheme: (t: Theme) => void;
  setLanguage: (language: Language) => void;
  setDayStartHour: (hour: number) => void;
  setSpace: (space: Space) => void;
  openSplit: (path: string) => void;
  splitGo: (path: string) => void;
  splitReplace: (path: string) => void;
  splitBack: () => void;
  splitForward: () => void;
  closeSplit: () => void;
  setTypeEditor: (id: TypeEditorTarget) => void;
  setNewMenu: (v: boolean) => void;
}

const narrow = () => typeof window !== 'undefined' && window.innerWidth < 820;

export const useUI = create<UIState>((set, get) => ({
  sidebarOpen: !narrow(),
  paletteOpen: false,
  theme: readTheme(),
  language: readLanguage(),
  dayStartHour: getDayStartHour(),
  space: readSpace(),
  calendarProjects: { me: readCalendarProject('me'), ai: readCalendarProject('ai') },
  setCalendarProject: (space, id) => {
    try {
      const key = 'orbit-diary-project-' + space;
      if (id) localStorage.setItem(key, id); else localStorage.removeItem(key);
    } catch { /* usable for this session even if storage is unavailable */ }
    set((s) => ({ calendarProjects: { ...s.calendarProjects, [space]: id } }));
  },
  split: null,
  typeEditor: null,
  newMenuOpen: false,
  mainPath: '/',
  mainGo: null,
  toggleSidebar: () => set({ sidebarOpen: !get().sidebarOpen }),
  setSidebar: (v) => set({ sidebarOpen: v }),
  setPalette: (v) => set({ paletteOpen: v }),
  setTheme: (t) => {
    try {
      localStorage.setItem('orbit-theme', t);
    } catch {
      /* ignore */
    }
    applyTheme(t);
    set({ theme: t });
  },
  setLanguage: (language) => {
    try {
      localStorage.setItem('orbit-language', language);
    } catch {
      /* ignore */
    }
    document.documentElement.lang = language;
    set({ language });
  },
  setDayStartHour: (hour) => {
    setDayStartHour(hour);
    set({ dayStartHour: getDayStartHour() });
  },
  setSpace: (space) => {
    try {
      if (space === 'ai') localStorage.setItem('orbit-space', 'ai');
      else localStorage.removeItem('orbit-space');
    } catch {
      /* ignore */
    }
    applySpace(space);
    set({ space });
  },
  openSplit: (path) => {
    const s = get().split;
    if (!s) set({ split: { stack: [path], idx: 0 } });
    else get().splitGo(path);
  },
  splitGo: (path) => {
    const s = get().split ?? { stack: [], idx: -1 };
    const stack = [...s.stack.slice(0, s.idx + 1), path];
    set({ split: { stack, idx: stack.length - 1 } });
  },
  splitReplace: (path) => {
    const s = get().split;
    if (!s) return;
    const stack = [...s.stack];
    stack[s.idx] = path;
    set({ split: { ...s, stack } });
  },
  splitBack: () => {
    const s = get().split;
    if (s && s.idx > 0) set({ split: { ...s, idx: s.idx - 1 } });
  },
  splitForward: () => {
    const s = get().split;
    if (s && s.idx < s.stack.length - 1) set({ split: { ...s, idx: s.idx + 1 } });
  },
  closeSplit: () => set({ split: null }),
  setTypeEditor: (id) => set({ typeEditor: id }),
  setNewMenu: (v) => set({ newMenuOpen: v }),
}));

export const useT = () => useUI((state) => translators[state.language]);
export const useCurrentSpace = () => useUI((state) => state.space);
export const getT = () => translators[useUI.getState().language];
