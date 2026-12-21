import { useEffect, useState } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import { isTauri } from '../lib/native';
import { useT } from '../store/uiStore';

/** Lets an empty spot of a top bar move the desktop window (double-click maximizes). Nothing on the web. */
export const dragRegion: Record<string, string> = isTauri() ? { 'data-tauri-drag-region': '' } : {};

type AppWindow = Awaited<ReturnType<typeof loadWindow>>;
const loadWindow = () => import('@tauri-apps/api/window').then((m) => m.getCurrentWindow());

/**
 * The desktop app's slim title strip: a grey band above the page cards that drags the window and
 * holds minimize, maximize/restore and close at the top-right corner (the window has no system
 * title bar). Renders nothing outside the Tauri desktop app.
 */
export function WindowTitleBar() {
  if (!isTauri()) return null;
  return (
    <div className="win-titlebar" {...dragRegion}>
      <WindowControls />
    </div>
  );
}

function WindowControls() {
  const tr = useT();
  const [win, setWin] = useState<AppWindow | null>(null);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    let unlisten: (() => void) | undefined;
    void loadWindow()
      .then(async (w) => {
        if (!alive) return;
        setWin(w);
        const sync = () => void w.isMaximized().then((m) => alive && setMaximized(m)).catch(() => undefined);
        sync();
        const off = await w.onResized(sync);
        if (alive) unlisten = off;
        else off();
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  if (!isTauri()) return null;
  return (
    <div className="win-controls">
      <button type="button" className="win-btn" onClick={() => void win?.minimize()} title={tr('Minimize')} aria-label={tr('Minimize')}>
        <Minus size={16} strokeWidth={1.5} />
      </button>
      <button
        type="button"
        className="win-btn"
        onClick={() => void win?.toggleMaximize()}
        title={tr(maximized ? 'Restore window' : 'Maximize')}
        aria-label={tr(maximized ? 'Restore window' : 'Maximize')}
      >
        {maximized ? <Copy size={14} strokeWidth={1.5} style={{ transform: 'scaleX(-1)' }} /> : <Square size={14} strokeWidth={1.5} />}
      </button>
      <button type="button" className="win-btn win-close" onClick={() => void win?.close()} title={tr('Close window')} aria-label={tr('Close window')}>
        <X size={16} strokeWidth={1.5} />
      </button>
    </div>
  );
}
