import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  appType: 'custom',
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
after(() => vite.close());

const { registerOverlayBack, dismissTopOverlay, overlayCount } = await vite.ssrLoadModule('/src/lib/overlayBack.ts');

test('dismissTopOverlay closes overlays in LIFO order and returns false when empty', () => {
  assert.equal(overlayCount(), 0);
  assert.equal(dismissTopOverlay(), false);

  const closed = [];
  let unreg1 = () => false;
  let unreg2 = () => false;
  unreg1 = registerOverlayBack(() => {
    closed.push('first');
    unreg1();
  });
  unreg2 = registerOverlayBack(() => {
    closed.push('second');
    unreg2();
  });

  assert.equal(overlayCount(), 2);
  assert.equal(dismissTopOverlay(), true);
  assert.deepEqual(closed, ['second']);
  assert.equal(overlayCount(), 1);

  assert.equal(dismissTopOverlay(), true);
  assert.deepEqual(closed, ['second', 'first']);
  assert.equal(overlayCount(), 0);
  assert.equal(dismissTopOverlay(), false);
});

test('StrictMode remount keeps browser history guard intact and programmatic close cleans up after tick', async () => {
  const listeners = new Map();
  let state = { idx: 2 };
  let backs = 0;
  let pushes = 0;
  const prevWindow = globalThis.window;

  globalThis.window = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    location: { href: 'http://localhost/home' },
    history: {
      get state() {
        return state;
      },
      pushState(next) {
        pushes++;
        state = next;
      },
      back() {
        backs++;
        state = { idx: 2 };
        for (const fn of listeners.get('popstate') ?? []) fn();
      },
    },
    addEventListener(type, fn) {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
  };

  try {
    // 1. Simulated StrictMode mount -> unmount -> remount in same tick.
    let calls = 0;
    const unregMount1 = registerOverlayBack(() => calls++, { useBrowserHistory: true });
    unregMount1();
    let unregMount2 = () => false;
    unregMount2 = registerOverlayBack(
      () => {
        calls++;
        unregMount2();
      },
      { useBrowserHistory: true },
    );

    await new Promise((r) => setTimeout(r, 15));
    assert.equal(backs, 0, 'StrictMode remount must not trigger history.back()');
    assert.equal(pushes, 1, 'shared history guard pushes once');
    assert.equal(state.__orbitOverlay, true);
    assert.equal(overlayCount(), 1);

    // 2. Hardware/browser back popstate closes the overlay without extra history.back().
    for (const fn of listeners.get('popstate') ?? []) fn();
    assert.equal(calls, 1);
    assert.equal(overlayCount(), 0);
    assert.equal(backs, 0);

    // 3. Programmatic close schedules cleanup history.back() on next tick without re-closing.
    let calls2 = 0;
    const unreg3 = registerOverlayBack(() => calls2++, { useBrowserHistory: true });
    assert.equal(unreg3(), true);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(backs, 1);
    assert.equal(calls2, 0);
    assert.equal(overlayCount(), 0);
  } finally {
    globalThis.window = prevWindow;
  }
});
