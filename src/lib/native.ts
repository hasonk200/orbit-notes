/** Runtime helpers for native Tauri (desktop) and Capacitor (mobile) shells. */

/** The public Orbit website. The apps run from an internal address, so links meant for people use this. */
export const WEB_APP_URL = 'https://hasonk200.github.io/orbit-notes';

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function isCapacitor(): boolean {
  return typeof window !== 'undefined' && !!(window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();
}

export function isNativeApp(): boolean {
  return isTauri() || isCapacitor();
}

/** Reveal the hidden Tauri desktop window after the initial themed splash frame paints. */
export async function showDesktopWindow(): Promise<void> {
  if (!isTauri()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('show_main_window');
  } catch {
    /* ignore if already shown or running outside Tauri */
  }
}

/** Complete Google sign-in via the user's real browser + 1-shot localhost loopback callback. */
export async function desktopGoogleSignIn(webAppUrl: string): Promise<string> {
  if (!isTauri()) throw new Error('Desktop sign-in is only available in the desktop app.');
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<string>('desktop_google_sign_in', { webAppUrl });
}

/** Drain any local Markdown file paths passed on cold start before UI listeners mounted. */
export async function takePendingLocalFiles(): Promise<string[]> {
  if (!isTauri()) return [];
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<string[]>('take_pending_files');
  } catch {
    return [];
  }
}

/** Listen for local Markdown file open events forwarded from Windows "Open with" while running. */
export async function onOpenLocalFile(cb: (path: string) => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen<string>('orbit://open-file', (event) => {
    if (event.payload) cb(event.payload);
  });
}

/** Read a local Markdown file from disk inside Tauri Desktop. */
export async function readLocalMarkdown(path: string): Promise<string> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<string>('read_local_markdown', { path });
}

/** Write updated Markdown text back to a local file on disk inside Tauri Desktop. */
export async function writeLocalMarkdown(path: string, content: string): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('write_local_markdown', { path, content });
}

/** Open the native Save As dialog for Markdown files when running inside Tauri Desktop. */
export async function pickMarkdownSavePath(defaultPath: string): Promise<string | null> {
  if (!isTauri()) return null;
  const { save } = await import('@tauri-apps/plugin-dialog');
  const picked = await save({
    defaultPath,
    filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }],
  });
  return typeof picked === 'string' && picked.trim() ? picked : null;
}

/** Extract file basename across Windows and Unix path separators. */
export function fileNameFromPath(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

/** Suggest a default copy filename such as `notes.md` -> `notes-copy.md`. */
export function suggestCopyPath(filePath: string): string {
  if (!filePath) return 'note-copy.md';
  const match = filePath.match(/^(.*?)(\.(?:md|markdown))$/i);
  return match ? `${match[1]}-copy${match[2]}` : `${filePath}-copy.md`;
}

/** Ensure a target path ends with `.md` or `.markdown`. */
export function ensureMarkdownExt(filePath: string): string {
  const trimmed = filePath.trim();
  if (!trimmed) return '';
  return /\.(?:md|markdown)$/i.test(trimmed) ? trimmed : `${trimmed}.md`;
}

/** Validate loopback port + CSRF state parameters for /desktop-auth. */
export function parseDesktopAuthParams(search: string): { port: number; state: string } | null {
  const params = new URLSearchParams(search);
  const rawPort = params.get('port') ?? '';
  const state = params.get('state') ?? '';
  if (!/^\d{4,5}$/.test(rawPort)) return null;
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  if (!/^[a-f0-9]{16,128}$/i.test(state)) return null;
  return { port, state };
}

/** The Android app's own link scheme: the sign-in page sends Google's token back to the app through it. */
export const ANDROID_AUTH_SCHEME = 'io.github.hasonk200.orbit';
const ANDROID_PACKAGE = 'io.github.hasonk200.orbit';
const ANDROID_AUTH_STATE_KEY = 'orbit.androidAuthState';

/** Validate the CSRF state parameter for /desktop-auth?app=android. */
export function parseAndroidAuthParams(search: string): { state: string } | null {
  const params = new URLSearchParams(search);
  if (params.get('app') !== 'android') return null;
  const state = params.get('state') ?? '';
  if (!/^[a-f0-9]{16,128}$/i.test(state)) return null;
  return { state };
}

/**
 * Link that hands the Google token back to the Android app. The intent:// form names the app's package,
 * so Chrome delivers it only to Orbit, never to another app that claims the same scheme.
 */
export function androidAuthReturnUrl(state: string, accessToken: string): string {
  const query = `state=${encodeURIComponent(state)}&access_token=${encodeURIComponent(accessToken)}`;
  return `intent://auth?${query}#Intent;scheme=${ANDROID_AUTH_SCHEME};package=${ANDROID_PACKAGE};end`;
}

/** Read the app link the sign-in page opened (io.github.hasonk200.orbit://auth?state=…&access_token=…). */
export function parseAndroidAuthCallback(url: string): { state: string; accessToken: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${ANDROID_AUTH_SCHEME}:`) return null;
  // Depending on the URL parser, "auth" is the host or the start of the path.
  if (parsed.host !== 'auth' && parsed.pathname.replace(/^[/]+/, '') !== 'auth') return null;
  const state = parsed.searchParams.get('state') ?? '';
  const accessToken = parsed.searchParams.get('access_token') ?? '';
  if (!/^[a-f0-9]{16,128}$/i.test(state) || !accessToken) return null;
  return { state, accessToken };
}

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Android app sign-in, step 1: open Orbit's sign-in page in the phone's browser (Google refuses to sign in
 * inside an app's WebView). The page sends the token back through androidAuthReturnUrl.
 */
export function startAndroidGoogleSignIn(webAppUrl: string): void {
  const state = randomHex(16);
  // Kept in localStorage: Android may close the app while the browser is open.
  localStorage.setItem(ANDROID_AUTH_STATE_KEY, JSON.stringify({ state, at: Date.now() }));
  // Capacitor hands any address outside the app to the phone's default browser.
  window.location.assign(`${webAppUrl}/desktop-auth?app=android&state=${state}`);
}

/** Android app sign-in, step 2: accept the returned token only for the sign-in this app started (30 min). */
export function takeAndroidAuthToken(url: string): string | null {
  const callback = parseAndroidAuthCallback(url);
  if (!callback) return null;
  let saved: { state?: string; at?: number } | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(ANDROID_AUTH_STATE_KEY) ?? 'null');
  } catch {
    saved = null;
  }
  if (!saved?.state || saved.state !== callback.state || Date.now() - (saved.at ?? 0) > 30 * 60_000) return null;
  localStorage.removeItem(ANDROID_AUTH_STATE_KEY);
  return callback.accessToken;
}

/** Open a local file:// URI using the host OS when running inside the Tauri desktop app. */
export async function openLocalFile(url: string): Promise<boolean> {
  if (!isTauri() || !/^file:/i.test(url)) return false;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('open_local_path', { url });
    return true;
  } catch (err) {
    console.warn('Orbit: could not open local file natively', err);
    return false;
  }
}

/** Open an external http(s)/mailto link in the system browser when inside Tauri or Capacitor. */
export async function openExternalUrl(url: string): Promise<boolean> {
  if (!/^(?:https?|mailto):/i.test(url)) return false;
  if (isTauri()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('open_external_url', { url });
      return true;
    } catch (err) {
      console.warn('Orbit: could not open external URL natively', err);
      return false;
    }
  }
  if (isCapacitor()) {
    try {
      const { Browser } = await import('@capacitor/browser');
      await Browser.open({ url });
      return true;
    } catch (err) {
      console.warn('Orbit: could not open browser natively', err);
      return false;
    }
  }
  return false;
}

/** Hand an app link to the sign-in code, loading Firebase only when the link is a sign-in callback. */
const handledAuthLinks = new Set<string>();
function finishAndroidSignIn(url: string): void {
  // A cold start can report the same link twice (launch URL and app-link event).
  if (!parseAndroidAuthCallback(url) || handledAuthLinks.has(url)) return;
  handledAuthLinks.add(url);
  void import('../sync/firebase').then((m) => m.finishAndroidSignIn(url));
}

/** Top-level routes that belong inside the Orbit app (excludes standalone auth pages /connect, /desktop-auth). */
const ORBIT_APP_ROUTES = new Set([
  'o',
  'calendar',
  'daily',
  'type',
  'todos',
  'routines',
  'tasks',
  'graph',
  'tags',
  'trash',
  'settings',
  'home',
]);

/**
 * If `href` points to an Orbit page (on the public website or the current app origin),
 * return its in-app route (pathname + search). Returns null for external sites, standalone
 * auth/bridge pages (/connect, /desktop-auth), #ai_request links, and non-app schemes.
 */
export function resolveOrbitRoute(
  href: string,
  currentHref = typeof window !== 'undefined' ? window.location.href : `${WEB_APP_URL}/`,
  basePath = '/',
): string | null {
  const raw = href.trim();
  if (!raw || raw.startsWith('#')) return null;
  let url: URL;
  let current: URL;
  let webBase: URL;
  try {
    webBase = new URL(WEB_APP_URL);
    current = new URL(currentHref);
    url = new URL(raw, current);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== current.protocol) {
    return null;
  }
  if (url.hash && new URLSearchParams(url.hash.slice(1)).has('ai_request')) {
    return null;
  }
  const stripPrefix = (pathname: string, prefix: string): string | null => {
    const normPrefix = prefix.replace(/\/+$/, '');
    if (!normPrefix) return pathname.startsWith('/') ? pathname : `/${pathname}`;
    if (pathname === normPrefix) return '/';
    if (pathname.startsWith(`${normPrefix}/`)) return pathname.slice(normPrefix.length);
    return null;
  };
  let appPath: string | null = null;
  if (url.origin === webBase.origin) appPath = stripPrefix(url.pathname, webBase.pathname);
  if (appPath === null && url.origin === current.origin) appPath = stripPrefix(url.pathname, basePath);
  if (appPath === null) return null;

  const normalized = appPath.replace(/\/+$/, '') || '/';
  const first = normalized.split('/').filter(Boolean)[0] ?? '';
  return first === '' || ORBIT_APP_ROUTES.has(first) ? normalized + url.search : null;
}

type OrbitLinkHandler = (route: string, event: MouseEvent) => void;
let orbitLinkHandler: OrbitLinkHandler | null = null;
let orbitBasePath = '/';

/** Register the in-app navigator used when the user clicks an Orbit link anywhere in the app. */
export function setOrbitLinkHandler(handler: OrbitLinkHandler | null, basePath = '/'): () => void {
  orbitLinkHandler = handler;
  orbitBasePath = basePath;
  return () => {
    if (orbitLinkHandler === handler) orbitLinkHandler = null;
  };
}

let initialized = false;

/** Wire native shell hooks (Android back button, in-app Orbit link interception, external link opening in Tauri). */
export function initNative(): void {
  if (initialized || typeof window === 'undefined' || typeof document === 'undefined') return;
  initialized = true;

  // The desktop window has no system title bar: the tabs sit on the window background like a
  // browser's, with the page card below them (see `.tauri-app` in app.css and WindowControls).
  if (isTauri()) document.documentElement.classList.add('tauri-app');

  if (isCapacitor()) {
    // The Android WebView draws edge to edge, under the status bar: app.css pads for it (see .capacitor-app).
    document.documentElement.classList.add('capacitor-app');
    void Promise.all([import('@capacitor/app'), import('./overlayBack')])
      .then(([{ App }, { dismissTopOverlay }]) => {
        const ignore = () => undefined;
        App.addListener('backButton', ({ canGoBack }) => {
          if (dismissTopOverlay()) return;
          if (canGoBack && window.history.length > 1) window.history.back();
          else void App.minimizeApp();
        }).catch(ignore);
        // Google sign-in finished in the browser and came back with a token (see startAndroidGoogleSignIn).
        App.addListener('appUrlOpen', ({ url }) => finishAndroidSignIn(url)).catch(ignore);
        App.getLaunchUrl().then((launch) => launch?.url && finishAndroidSignIn(launch.url)).catch(ignore);
      })
      .catch(() => undefined);
  }

  document.addEventListener(
    'click',
    (event) => {
      if (event.defaultPrevented || event.button !== 0) return;
      const a = (event.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a) return;
      const href = a.getAttribute('href') ?? '';
      if (orbitLinkHandler && !event.shiftKey && !a.hasAttribute('download')) {
        const route = resolveOrbitRoute(href, window.location.href, orbitBasePath);
        if (route !== null) {
          event.preventDefault();
          // TipTap's openOnClick handler ignores defaultPrevented and calls window.open directly.
          event.stopPropagation();
          orbitLinkHandler(route, event);
          return;
        }
      }
      if (!isTauri()) return;
      if (!/^(?:https?|mailto):/i.test(href)) return;
      const isMailto = /^mailto:/i.test(href);
      let external = isMailto || a.target === '_blank';
      if (!external) {
        try {
          external = new URL(href, window.location.href).origin !== window.location.origin;
        } catch {
          external = false;
        }
      }
      if (!external) return;
      event.preventDefault();
      void openExternalUrl(href);
    },
    true,
  );
}
