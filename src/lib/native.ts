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

/** Custom URL scheme the phone app registers, so the website can hand a sign-in back to it. */
export const MOBILE_AUTH_SCHEME = 'io.github.hasonk200.orbit';

/** Validate the anti-forgery state parameter for /mobile-auth. */
export function parseMobileAuthParams(search: string): { state: string } | null {
  const state = new URLSearchParams(search).get('state') ?? '';
  return /^[a-f0-9]{16,128}$/i.test(state) ? { state } : null;
}

/** The link that opens the phone app with a Google access token (kept in the fragment, out of logs). */
export function mobileAuthCallbackUrl(state: string, accessToken: string): string {
  return `${MOBILE_AUTH_SCHEME}://auth#state=${encodeURIComponent(state)}&access_token=${encodeURIComponent(accessToken)}`;
}

/** Read the access token from the link the website opened, if it belongs to this sign-in attempt. */
export function parseMobileAuthCallback(url: string, expectedState: string): string | null {
  if (!url.toLowerCase().startsWith(`${MOBILE_AUTH_SCHEME}://auth`)) return null;
  const i = url.search(/[#?]/);
  if (i < 0) return null;
  const params = new URLSearchParams(url.slice(i + 1));
  const token = params.get('access_token') ?? '';
  if (!expectedState || params.get('state') !== expectedState || !token) return null;
  return token;
}

/**
 * Phone sign-in: Google won't sign in inside the app's web view, so open the Orbit website in the
 * system browser, let it sign in with Google, and wait for it to open the app again with the token.
 */
export async function mobileGoogleSignIn(webAppUrl: string): Promise<string> {
  if (!isCapacitor()) throw new Error('Phone sign-in is only available in the phone app.');
  const [{ App }, { Browser }] = await Promise.all([import('@capacitor/app'), import('@capacitor/browser')]);
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const state = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return new Promise<string>((resolve, reject) => {
    let done = false;
    const handles: { remove: () => Promise<void> }[] = [];
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      window.clearTimeout(timeout);
      handles.forEach((h) => void h.remove());
      fn();
    };
    const timeout = window.setTimeout(
      () => finish(() => reject(Object.assign(new Error('Sign-in timed out. Try again.'), { code: 'auth/timeout' }))),
      10 * 60 * 1000,
    );
    void App.addListener('appUrlOpen', ({ url }) => {
      const token = parseMobileAuthCallback(url, state);
      if (!token) return;
      void Browser.close().catch(() => undefined);
      finish(() => resolve(token));
    }).then((h) => handles.push(h));
    void Browser.addListener('browserFinished', () => {
      // The browser also closes when it hands the sign-in back, so give that a moment to arrive.
      window.setTimeout(
        () => finish(() => reject(Object.assign(new Error('Sign-in window was closed.'), { code: 'auth/popup-closed-by-user' }))),
        2500,
      );
    }).then((h) => handles.push(h));
    void Browser.open({ url: `${webAppUrl}/mobile-auth?state=${state}` }).catch((err) => finish(() => reject(err)));
  });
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

let initialized = false;

/** Wire native shell hooks (Android back button, external link opening in Tauri). */
export function initNative(): void {
  if (initialized || typeof window === 'undefined' || typeof document === 'undefined') return;
  initialized = true;

  if (isCapacitor()) {
    void import('@capacitor/app')
      .then(({ App }) =>
        App.addListener('backButton', ({ canGoBack }) => {
          if (canGoBack && window.history.length > 1) window.history.back();
          else void App.minimizeApp();
        }),
      )
      .catch(() => undefined);
  }

  if (isTauri()) {
    document.addEventListener(
      'click',
      (event) => {
        if (event.defaultPrevented || event.button !== 0) return;
        const a = (event.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
        if (!a) return;
        const href = a.getAttribute('href') ?? '';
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
}
