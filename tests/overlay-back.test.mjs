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
  let unreg1 = () => {};
  let unreg2 = () => {};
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

test('unregister is idempotent and browser history popstate closes top overlay once', () => {
  const listeners = new Map();
  let state = { idx: 2 };
  let backs = 0;
  const prevWindow = globalThis.window;

  globalThis.window = {
    location: { href: 'http://localhost/home' },
    history: {
      get state() {
        return state;
      },
      pushState(next) {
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
    let calls = 0;
    let unreg = () => {};
    unreg = registerOverlayBack(
      () => {
        calls++;
        unreg();
      },
      { useBrowserHistory: true },
    );
    assert.ok(state.__orbitOverlay);
    assert.equal(overlayCount(), 1);

    // Simulated hardware/browser back popstate closes the overlay without calling history.back() again.
    for (const fn of listeners.get('popstate') ?? []) fn();
    assert.equal(calls, 1);
    assert.equal(overlayCount(), 0);
    assert.equal(backs, 0);
    unreg();
    assert.equal(backs, 0);

    // Programmatic close cleans up the dummy history entry without triggering another close.
    let calls2 = 0;
    const unreg2 = registerOverlayBack(() => {
      calls2++;
    }, { useBrowserHistory: true });
    assert.equal(overlayCount(), 1);
    unreg2();
    assert.equal(backs, 1);
    assert.equal(calls2, 0);
    assert.equal(overlayCount(), 0);
  } finally {
    globalThis.window = prevWindow;
  }
});
