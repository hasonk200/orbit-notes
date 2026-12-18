import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ensureMarkdownExt,
  fileNameFromPath,
  isCapacitor,
  isNativeApp,
  isTauri,
  openExternalUrl,
  openLocalFile,
  androidAuthReturnUrl,
  parseAndroidAuthCallback,
  parseAndroidAuthParams,
  parseDesktopAuthParams,
  resolveOrbitRoute,
  suggestCopyPath,
} from '../src/lib/native.ts';

test('native detection returns false outside Tauri and Capacitor shells', () => {
  assert.equal(isTauri(), false);
  assert.equal(isCapacitor(), false);
  assert.equal(isNativeApp(), false);
});

test('openLocalFile and openExternalUrl safely return false in non-native environments', async () => {
  assert.equal(await openLocalFile('file:///C:/Users/Dicky/Documents/notes.txt'), false);
  assert.equal(await openExternalUrl('https://github.com/hasonk200/orbit-notes'), false);
});

test('parseDesktopAuthParams validates loopback port and hex state token', () => {
  assert.deepEqual(
    parseDesktopAuthParams('?port=54321&state=0123456789abcdef0123456789abcdef'),
    { port: 54321, state: '0123456789abcdef0123456789abcdef' },
  );
  assert.equal(parseDesktopAuthParams('?port=80&state=0123456789abcdef0123456789abcdef'), null);
  assert.equal(parseDesktopAuthParams('?port=70000&state=0123456789abcdef0123456789abcdef'), null);
  assert.equal(parseDesktopAuthParams('?port=54321&state=short'), null);
  assert.equal(parseDesktopAuthParams('?port=54321&state=zzzzzzzzzzzzzzzz'), null);
});

test('fileNameFromPath, suggestCopyPath, and ensureMarkdownExt handle Windows/Unix paths', () => {
  assert.equal(fileNameFromPath('C:\\Users\\Dicky\\Docs\\notes.md'), 'notes.md');
  assert.equal(fileNameFromPath('/home/dicky/readme.markdown'), 'readme.markdown');
  assert.equal(suggestCopyPath('C:\\Docs\\notes.md'), 'C:\\Docs\\notes-copy.md');
  assert.equal(suggestCopyPath('C:\\Docs\\notes.markdown'), 'C:\\Docs\\notes-copy.markdown');
  assert.equal(ensureMarkdownExt('C:\\Docs\\draft'), 'C:\\Docs\\draft.md');
  assert.equal(ensureMarkdownExt('C:\\Docs\\draft.md'), 'C:\\Docs\\draft.md');
});

test('Android sign-in: page params, return link and callback parsing round-trip', () => {
  const state = '0123456789abcdef0123456789abcdef';
  assert.deepEqual(parseAndroidAuthParams(`?app=android&state=${state}`), { state });
  assert.equal(parseAndroidAuthParams(`?state=${state}`), null);
  assert.equal(parseAndroidAuthParams('?app=android&state=nothex!'), null);
  // A desktop link is not an Android link and vice versa.
  assert.equal(parseDesktopAuthParams(`?app=android&state=${state}`), null);

  const token = 'ya29.a0Af_b-c/d+e=';
  const link = androidAuthReturnUrl(state, token);
  assert.match(link, /^intent:\/\/auth\?/);
  assert.match(link, /#Intent;scheme=io\.github\.hasonk200\.orbit;package=io\.github\.hasonk200\.orbit;end$/);

  // What the app receives once Android turns the intent link into an app link.
  const received = `io.github.hasonk200.orbit://auth?${link.slice('intent://auth?'.length, link.indexOf('#Intent'))}`;
  assert.deepEqual(parseAndroidAuthCallback(received), { state, accessToken: token });
  assert.equal(parseAndroidAuthCallback(`https://evil.example/auth?state=${state}&access_token=x`), null);
  assert.equal(parseAndroidAuthCallback(`io.github.hasonk200.orbit://other?state=${state}&access_token=x`), null);
  assert.equal(parseAndroidAuthCallback(`io.github.hasonk200.orbit://auth?state=${state}`), null);
});

test('resolveOrbitRoute intercepts Orbit URLs across web, Tauri, and Capacitor', () => {
  const noteUrl = 'https://hasonk200.github.io/orbit-notes/o/abc123';
  assert.equal(resolveOrbitRoute(noteUrl, 'tauri://localhost/', '/'), '/o/abc123');
  assert.equal(resolveOrbitRoute(noteUrl, 'https://localhost/', '/'), '/o/abc123');
  assert.equal(resolveOrbitRoute(noteUrl, 'https://hasonk200.github.io/orbit-notes/home', '/orbit-notes/'), '/o/abc123');
  assert.equal(resolveOrbitRoute('https://hasonk200.github.io/orbit-notes/o/abc123/', 'https://localhost/', '/'), '/o/abc123');
  assert.equal(resolveOrbitRoute('https://hasonk200.github.io/orbit-notes/o/note%201?new=1', 'https://localhost/', '/'), '/o/note%201?new=1');
  assert.equal(resolveOrbitRoute('https://hasonk200.github.io/orbit-notes/calendar?mode=day&date=2026-12-18', 'tauri://localhost/', '/'), '/calendar?mode=day&date=2026-12-18');
  assert.equal(resolveOrbitRoute('https://hasonk200.github.io/orbit-notes/routines', 'https://localhost/', '/'), '/routines');
  assert.equal(resolveOrbitRoute('https://hasonk200.github.io/orbit-notes/', 'https://localhost/', '/'), '/');
  assert.equal(resolveOrbitRoute('https://hasonk200.github.io/orbit-notes', 'https://localhost/', '/'), '/');
  assert.equal(resolveOrbitRoute('/o/local-dev', 'http://localhost:5175/home', '/'), '/o/local-dev');
  assert.equal(resolveOrbitRoute('/orbit-notes/tags/work', 'https://hasonk200.github.io/orbit-notes/home', '/orbit-notes/'), '/tags/work');

  // External links, lookalike hosts, standalone auth bridges, and non-app schemes stay untouched.
  assert.equal(resolveOrbitRoute('https://google.com', 'https://localhost/', '/'), null);
  assert.equal(resolveOrbitRoute('https://evil.example/orbit-notes/o/abc123', 'https://localhost/', '/'), null);
  assert.equal(resolveOrbitRoute('https://hasonk200.github.io/other-app/o/abc123', 'https://localhost/', '/'), null);
  assert.equal(resolveOrbitRoute('https://hasonk200.github.io/orbit-notes/desktop-auth?app=android&state=0123456789abcdef', 'https://localhost/', '/'), null);
  assert.equal(resolveOrbitRoute('https://hasonk200.github.io/orbit-notes/connect#ai_request=abc', 'https://localhost/', '/'), null);
  assert.equal(resolveOrbitRoute('https://hasonk200.github.io/orbit-notes/#ai_request=abc', 'https://localhost/', '/'), null);
  assert.equal(resolveOrbitRoute('https://hasonk200.github.io/orbit-notes/download', 'https://localhost/', '/'), null);
  assert.equal(resolveOrbitRoute('mailto:hi@example.com', 'https://localhost/', '/'), null);
  assert.equal(resolveOrbitRoute('file:///C:/notes.md', 'https://localhost/', '/'), null);
  assert.equal(resolveOrbitRoute('#section', 'https://hasonk200.github.io/orbit-notes/settings', '/orbit-notes/'), null);
});
