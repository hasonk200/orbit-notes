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
  parseDesktopAuthParams,
  parseMobileAuthParams,
  mobileAuthCallbackUrl,
  parseMobileAuthCallback,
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

test('phone sign-in hand-off: state check and token round trip', async () => {
  const state = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  assert.deepEqual(parseMobileAuthParams(`?state=${state}`), { state });
  assert.equal(parseMobileAuthParams('?state=nope'), null);
  assert.equal(parseMobileAuthParams(''), null);
  const url = mobileAuthCallbackUrl(state, 'ya29.token/with+chars');
  assert.ok(url.startsWith('io.github.hasonk200.orbit://auth#'));
  assert.equal(parseMobileAuthCallback(url, state), 'ya29.token/with+chars');
  assert.equal(parseMobileAuthCallback(url, 'ffffffffffffffffffffffffffffffff'), null);
  assert.equal(parseMobileAuthCallback('https://evil.example/auth#state=' + state + '&access_token=x', state), null);
  assert.equal(parseMobileAuthCallback(`io.github.hasonk200.orbit://auth?state=${state}`, state), null);
});
