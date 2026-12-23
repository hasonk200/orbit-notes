import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app';

const emulators = Boolean(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST);
const server = createServer();
const callback = 'http://127.0.0.1:49312/return';
const chatgptCallback = 'https://chatgpt.com/connector_platform_oauth_redirect';
// Synthetic integration IDs only. No callbacks belonging to any real user or configuration.
const geminiCallbacksFor = (integration: string) => ['','-sandbox','-test'].flatMap(host => ['r','a'].map(kind =>
  `https://oauth-redirect${host}.googleusercontent.com/${kind}/user_bound_custom-mcp-${integration}`));
const geminiCallbacks = geminiCallbacksFor('fixture-integration-01');
const secondGeminiCallbacks = geminiCallbacksFor('fixture-integration-02');
const spoofCallback = geminiCallbacks[0].replace('.googleusercontent.com/', '.googleusercontent.com.example/');
const withQuery = geminiCallbacks[0] + '?fixture=1';
const withFragment = geminiCallbacks[0] + '#fixture';
const configuredCallbacks = [callback, chatgptCallback, ...geminiCallbacks, ...secondGeminiCallbacks.slice(0,5), spoofCallback, withQuery];
const appUrl = 'http://127.0.0.1:5175/orbit-notes/';
let firebase: App;
let base: string;
let db: ReturnType<typeof getFirestore>;

before(async () => {
  if (!emulators) return;
  const projectId = 'demo-orbit-ai';
  firebase = initializeApp({ projectId });
  db = getFirestore(firebase);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server not listening.');
  base = 'http://127.0.0.1:' + address.port;
  server.on('request', createApp({ db, auth: getAuth(firebase), serviceUrl: base, appUrl, redirectUris: configuredCallbacks, local: true }));
});

after(async () => {
  if (!emulators) return;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await db.terminate();
  await deleteApp(firebase);
});

async function account() {
  const result = await fetch('http://' + process.env.FIREBASE_AUTH_EMULATOR_HOST + '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-key', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true }),
  });
  assert.equal(result.status, 200);
  return await result.json() as { idToken: string; localId: string };
}

async function request(method: string, path: string, token?: string, body?: object, status = 200) {
  const response = await fetch(base + path, {
    method, redirect: 'manual',
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const raw = await response.text();
  assert.equal(response.status, status, raw);
  return { body: raw ? JSON.parse(raw) : null, headers: response.headers };
}

const manage = (token: string, path: string, body?: object, status = 200) =>
  request(body ? 'POST' : 'GET', '/manage' + path, token, body, status).then((r) => r.body);
const api = (token: string, name: string, input: object, status = 200) =>
  request('POST', '/api/v1/' + name, token, input, status).then((r) => r.body);
const write = () => ({ request_id: randomUUID() });

async function connectMcp(token: string) {
  const headers = { Authorization: 'Bearer ' + token };
  const client = new Client({ name: 'orbit-integration-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers } }));
  return client;
}

test('API isolates Firebase accounts and records recallable, versioned and retry-safe note changes', { skip: !emulators }, async () => {
  const alice = await account();
  const bob = await account();
  const writer = (await manage(alice.idToken, '/connections', { name: 'Test assistant', scope: 'write' }, 201)).token;
  const reader = (await manage(alice.idToken, '/connections', { name: 'Test reader', scope: 'read' }, 201)).token;
  const other = (await manage(bob.idToken, '/connections', { name: 'Other account', scope: 'write' }, 201)).token;
  await api(reader, 'create_note', { ...write(), title: 'blocked' }, 403);
  await api(alice.idToken, 'search_notes', {}, 401);

  const initial = { ...write(), title: '外賣備忘', text: '今晚上班前去跑步半小時 Toronto' };
  const created = await api(writer, 'create_note', initial);
  assert.equal((await api(writer, 'create_note', initial)).note_id, created.note_id);
  await api(writer, 'create_note', { ...initial, title: 'different' }, 409);
  const found = await api(reader, 'search_notes', { query: '跑步 toronto' });
  assert.deepEqual(found.notes.map((n: { id: string }) => n.id), [created.note_id]);
  await api(other, 'get_note', { note_id: created.note_id }, 404);
  assert.equal((await api(other, 'list_changes', {})).changes.length, 0);

  const task = await api(writer, 'add_task', { ...write(), note_id: created.note_id, text: '記錄里程', due: '2026-11-22', kind: 'task' });
  const view = await api(reader, 'get_note', { note_id: created.note_id });
  assert.equal(view.tasks[0].id, task.task_id);
  assert.equal(view.tasks[0].due, '2026-11-22');
  assert.equal(view.tasks[0].kind, 'task');
  assert.equal((await api(reader, 'list_tasks', { done: false, kind: 'task', due_from: '2026-11-22' })).tasks[0].id, task.task_id);
  assert.equal((await api(reader, 'list_tasks', { kind: 'todo' })).tasks.length, 0);
  assert.equal((await api(reader, 'list_tasks', { due_to: '2026-11-21' })).tasks.length, 0);
  const next = await api(writer, 'update_task', { ...write(), note_id: created.note_id, version: view.version, task_id: task.task_id, done: true, kind: 'todo' });
  assert.equal((await api(reader, 'list_tasks', { done: true, kind: 'todo' })).tasks[0].id, task.task_id);
  await api(writer, 'trash_note', { ...write(), note_id: created.note_id, version: view.version }, 409);
  const trash = await api(writer, 'trash_note', { ...write(), note_id: created.note_id, version: next.resulting_version });
  assert.equal((await api(reader, 'search_notes', { in_trash: true })).notes.length, 1);
  const restored = await api(writer, 'restore_note', { ...write(), note_id: created.note_id, version: trash.resulting_version });
  assert.equal(restored.note_id, created.note_id);
  await api(writer, 'undo_change', { ...write(), change_id: trash.id }, 409);
  const prior = await manage(alice.idToken, '/changes/' + trash.id);
  assert.match(prior.before.text, /跑步/);

  const append = await api(writer, 'append_to_note', { ...write(), note_id: created.note_id, text: '追加段落' });
  const undo = await manage(alice.idToken, '/changes/' + append.id + '/undo', write());
  assert.equal(undo.undone_change_id, append.id);
  assert.doesNotMatch((await api(reader, 'get_note', { note_id: created.note_id })).text, /追加段落/);
  const source = (await db.collection('users').doc(alice.localId).collection('objects').doc(created.note_id).get()).data();
  assert.equal(JSON.parse(source!.json).content.type, 'doc');
  const firestore = 'http://' + process.env.FIRESTORE_EMULATOR_HOST + '/v1/projects/demo-orbit-ai/databases/(default)/documents/';
  const headers = { Authorization: 'Bearer ' + alice.idToken };
  assert.equal((await fetch(firestore + 'users/' + alice.localId + '/objects/' + created.note_id, { headers })).status, 200);
  assert.equal((await fetch(firestore + 'orbitAiAccounts/' + alice.localId + '/changes/' + trash.id, { headers })).status, 403);

  const md = await api(writer, 'create_note', { ...write(), title: 'Markdown 筆記', text: '# 標題\n- 項目\n- [ ] 付帳單\n[網站](https://example.com)' });
  const mdView = await api(reader, 'get_note', { note_id: md.note_id });
  assert.equal(mdView.tasks.length, 1);
  assert.equal(mdView.tasks[0].text, '付帳單');
  const mdSaved = JSON.parse((await db.collection('users').doc(alice.localId).collection('objects').doc(md.note_id).get()).data()!.json);
  assert.deepEqual(mdSaved.content.content.map((b: { type: string }) => b.type), ['heading', 'bulletList', 'taskList', 'paragraph']);
  assert.equal(mdSaved.content.content[3].content[0].marks[0].attrs.href, 'https://example.com');
  await api(writer, 'update_note', { ...write(), note_id: md.note_id, version: mdView.version, replace_text: { from: '項目', to: 'x' }, replace_body: '新內容' }, 400);
  const rewritten = await api(writer, 'update_note', { ...write(), note_id: md.note_id, version: mdView.version, replace_body: '## 新的\n☑ 完成了' });
  const rewrittenView = await api(reader, 'get_note', { note_id: md.note_id });
  assert.equal(rewrittenView.text, '新的\n完成了');
  assert.equal(rewrittenView.tasks[0].done, true);
  await manage(alice.idToken, '/changes/' + rewritten.id + '/undo', write());
  assert.match((await api(reader, 'get_note', { note_id: md.note_id })).text, /付帳單/);
  const inserted = await api(writer, 'update_note', { ...write(), note_id: md.note_id, version: (await api(reader, 'get_note', { note_id: md.note_id })).version, insert_text: { anchor: '付帳單', text: '- [ ] 插入的待辦', position: 'before' } });
  const insertedView = await api(reader, 'get_note', { note_id: md.note_id });
  assert.deepEqual(insertedView.tasks.map((t: { text: string }) => t.text), ['插入的待辦', '付帳單']);
  await api(writer, 'update_note', { ...write(), note_id: md.note_id, version: inserted.resulting_version, insert_text: { anchor: '找不到', text: 'x' } }, 409);
  await api(writer, 'update_note', { ...write(), note_id: md.note_id, version: inserted.resulting_version, insert_text: { anchor: '標題', text: 'x' }, replace_body: 'y' }, 400);
  await manage(alice.idToken, '/changes/' + inserted.id + '/undo', write());

  // AI notes and the AI handbook
  assert.equal((await api(reader, 'get_ai_context', {})).handbook, null);
  await api(reader, 'add_ai_note', { ...write(), note_id: md.note_id, text: 'x' }, 403);
  const noted = await api(writer, 'add_ai_note', { ...write(), note_id: md.note_id, text: '把待辦改成插入的版本，等使用者確認。' });
  const mdWithNotes = await api(reader, 'get_note', { note_id: md.note_id });
  assert.deepEqual(mdWithNotes.ai_notes.map((n: { by: string; text: string }) => [n.by, n.text]), [['Test assistant', '把待辦改成插入的版本，等使用者確認。']]);
  assert.match(mdWithNotes.text, /付帳單/);
  assert.doesNotMatch(mdWithNotes.text, /等使用者確認/);
  await api(writer, 'add_ai_note', { ...write(), note_id: 'missing-note', text: 'x' }, 404);
  const handbookNote = await api(writer, 'add_ai_note', { ...write(), text: '使用者偏好說明書風格。' });
  assert.equal(handbookNote.note_id, 'ai-handbook');
  const context = await api(reader, 'get_ai_context', {});
  assert.equal(context.handbook.id, 'ai-handbook');
  assert.match(context.handbook.text, /關於我/);
  assert.deepEqual(context.handbook.ai_notes.map((n: { text: string }) => n.text), ['使用者偏好說明書風格。']);
  await api(writer, 'add_ai_note', { ...write(), text: '第二則' });
  assert.equal((await api(reader, 'get_ai_context', {})).handbook.ai_notes.length, 2);
  await manage(alice.idToken, '/changes/' + noted.id + '/undo', write());
  assert.equal((await api(reader, 'get_note', { note_id: md.note_id })).ai_notes.length, 0);

  // Exact edits: AI notes, task text, table cells, blocks, and what get_note shows
  const wrong = await api(writer, 'add_ai_note', { ...write(), note_id: md.note_id, text: '12-17 夜班' });
  const aiNoteId = (await api(reader, 'get_note', { note_id: md.note_id })).ai_notes[0].id;
  await api(reader, 'update_ai_note', { ...write(), note_id: md.note_id, ai_note_id: aiNoteId, text: 'x' }, 403);
  await api(writer, 'update_ai_note', { ...write(), note_id: md.note_id, ai_note_id: aiNoteId }, 400);
  await api(writer, 'update_ai_note', { ...write(), note_id: md.note_id, ai_note_id: 'nope', text: 'x' }, 404);
  await api(writer, 'update_ai_note', { ...write(), note_id: md.note_id, ai_note_id: aiNoteId, text: '12-18 夜班' });
  assert.deepEqual((await api(reader, 'get_note', { note_id: md.note_id })).ai_notes.map((n: { text: string }) => n.text), ['12-18 夜班']);
  const removedNote = await api(writer, 'update_ai_note', { ...write(), note_id: md.note_id, ai_note_id: aiNoteId, delete: true });
  assert.equal((await api(reader, 'get_note', { note_id: md.note_id })).ai_notes.length, 0);
  await manage(alice.idToken, '/changes/' + removedNote.id + '/undo', write());
  assert.equal((await api(reader, 'get_note', { note_id: md.note_id })).ai_notes.length, 1);
  await manage(alice.idToken, '/changes/' + wrong.id + '/undo', write(), 409);

  const sheet = await api(writer, 'create_note', { ...write(), title: '班表', text: '# 12 月\n| 日 | 單 |\n| --- | --- |\n| 17 | 17 |\n- [ ] 對帳 **銀行**' });
  let sheetView = await api(reader, 'get_note', { note_id: sheet.note_id });
  assert.deepEqual(sheetView.blocks.map((b: { kind: string }) => b.kind), ['heading', 'table', 'to-do list']);
  assert.equal(sheetView.blocks[1].table, 1);
  await api(writer, 'update_note', { ...write(), note_id: sheet.note_id, version: sheetView.version, replace_text: { from: '17', to: '20' } }, 409);
  let step = await api(writer, 'update_note', { ...write(), note_id: sheet.note_id, version: sheetView.version, set_table_cell: { table: 1, row: 2, column: 2, text: '20' } });
  assert.match((await api(reader, 'get_note', { note_id: sheet.note_id })).text, /17 \| 20/);
  step = await api(writer, 'update_note', { ...write(), note_id: sheet.note_id, version: step.resulting_version, replace_text: { from: '對帳 銀行', to: '對帳 信用卡' } });
  sheetView = await api(reader, 'get_note', { note_id: sheet.note_id });
  assert.equal(sheetView.tasks[0].text, '對帳 信用卡');
  step = await api(writer, 'update_task', { ...write(), note_id: sheet.note_id, version: sheetView.version, task_id: sheetView.tasks[0].id, text: '繳卡費' });
  sheetView = await api(reader, 'get_note', { note_id: sheet.note_id });
  assert.equal(sheetView.tasks[0].text, '繳卡費');
  assert.equal(sheetView.tasks[0].done, false);
  step = await api(writer, 'update_note', { ...write(), note_id: sheet.note_id, version: sheetView.version, delete_block: { index: 2 } });
  sheetView = await api(reader, 'get_note', { note_id: sheet.note_id });
  assert.deepEqual(sheetView.blocks.map((b: { kind: string }) => b.kind), ['heading', 'to-do list']);
  await api(writer, 'update_note', { ...write(), note_id: sheet.note_id, version: sheetView.version, delete_block: { index: 1, anchor: '12' } }, 400);

  await Promise.all(['第一段', '第二段'].map((text) => api(writer, 'append_daily_note', { ...write(), date: '2026-11-22', text })));
  const day = await api(reader, 'get_note', { note_id: 'daily-2026-11-22' });
  assert.match(day.text, /第一段/);
  assert.match(day.text, /第二段/);
  assert.match(day.url, /orbit-notes\/calendar/);
  assert.equal((await api(reader, 'list_changes', { limit: 1 })).changes.length, 1);
  const viaToken = await connectMcp(reader);
  const toolNames = (await viaToken.listTools()).tools.map((t) => t.name);
  assert.ok(toolNames.includes('search_notes'));
  assert.ok(!toolNames.includes('create_note'));
  await viaToken.close();
  const { grants } = await manage(alice.idToken, '/connections');
  const grant = grants.find((g: { name: string }) => g.name === 'Test assistant');
  await request('DELETE', '/manage/connections/' + grant.id, bob.idToken, undefined, 404);
  await request('DELETE', '/manage/connections/' + grant.id, alice.idToken, undefined, 204);
  await api(writer, 'search_notes', {}, 401);
});

test('MCP discovers OAuth, protects PKCE and callbacks, filters tool scopes and honours revocation', { skip: !emulators }, async () => {
  const alice = await account();
  const resource = base + '/mcp';
  const unauth = await request('POST', '/mcp', undefined, {}, 401);
  assert.match(unauth.headers.get('www-authenticate') ?? '', /oauth-protected-resource\/mcp/);
  const metadata = (await request('GET', '/.well-known/oauth-protected-resource/mcp')).body;
  assert.equal(metadata.resource, resource);
  assert.ok((await request('GET', '/.well-known/oauth-authorization-server')).body.code_challenge_methods_supported.includes('S256'));

  const reg = { client_name: 'MCP Test Client', token_endpoint_auth_method: 'none' };
  await request('POST', '/register', undefined, { ...reg, redirect_uris: ['https://untrusted.example/callback'] }, 400);
  const clientId = (await request('POST', '/register', undefined, { ...reg, redirect_uris: [callback] }, 201)).body.client_id;

  async function approval(choice: 'read' | 'write' | 'deny') {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: callback,
      code_challenge: challenge, code_challenge_method: 'S256', resource, state: 'client-state' });
    const result = await fetch(base + '/authorize?' + query, { redirect: 'manual' });
    assert.equal(result.status, 302);
    const consentUrl = new URL(result.headers.get('location')!);
    assert.equal(consentUrl.pathname, '/orbit-notes/');
    const id = new URLSearchParams(consentUrl.hash.slice(1)).get('ai_request')!;
    const info = await manage(alice.idToken, '/consent/' + id);
    assert.equal(info.name, 'MCP Test Client');
    assert.equal(info.canWrite, true);
    const response = await manage(alice.idToken, '/consent/' + id, { choice });
    const redirect = new URL(response.redirect);
    assert.equal(redirect.searchParams.get('state'), 'client-state');
    assert.equal(redirect.searchParams.get('iss'), base + '/');
    await manage(alice.idToken, '/consent/' + id, { choice }, 404);
    return { verifier, code: redirect.searchParams.get('code'), error: redirect.searchParams.get('error') };
  }

  async function token(body: Record<string, string>, status = 200) {
    const response = await fetch(base + '/token', {
      method: 'POST', body: new URLSearchParams({ ...body, client_id: clientId, resource }),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }

  assert.equal((await approval('deny')).error, 'access_denied');
  const read = await approval('read');
  assert.ok(read.code);
  const codeParams = { grant_type: 'authorization_code', code: read.code, code_verifier: read.verifier, redirect_uri: callback };
  await token({ ...codeParams, code_verifier: randomBytes(32).toString('base64url') }, 400);
  const readToken = await token(codeParams);
  assert.equal(readToken.scope, 'orbit:read');
  await token(codeParams, 400);
  await api(readToken.access_token, 'search_notes', {}, 401);

  const reader = await connectMcp(readToken.access_token);
  const tools = (await reader.listTools()).tools.map((t) => t.name);
  assert.ok(tools.includes('search_notes'));
  assert.ok(!tools.includes('create_note'));
  assert.equal((await reader.callTool({ name: 'search_notes', arguments: {} })).isError, undefined);
  await reader.close();

  const full = await approval('write');
  const original = await token({ grant_type: 'authorization_code', code: full.code!, code_verifier: full.verifier, redirect_uri: callback });
  const refreshed = await token({ grant_type: 'refresh_token', refresh_token: original.refresh_token });
  await token({ grant_type: 'refresh_token', refresh_token: original.refresh_token }, 400);
  const writer = await connectMcp(refreshed.access_token);
  const tool = await writer.callTool({ name: 'create_note', arguments: { ...write(), title: 'MCP 筆記' } });
  assert.equal(tool.isError, undefined);
  const changes = await manage(alice.idToken, '/changes');
  assert.equal(changes.changes[0].title, 'MCP 筆記');
  await writer.close();

  const connections = await manage(alice.idToken, '/connections');
  const writable = connections.grants.find((g: { scopes: string[] }) => g.scopes.includes('orbit:write'));
  await request('DELETE', '/manage/connections/' + writable.id, alice.idToken, undefined, 204);
  await token({ grant_type: 'refresh_token', refresh_token: refreshed.refresh_token }, 400);
  await request('POST', '/mcp', refreshed.access_token, {}, 401);
});

test('AI workspace: where notes go, the daily AI log, AI to-dos and AI documents', { skip: !emulators }, async () => {
  const user = await account();
  const writer = (await manage(user.idToken, '/connections', { name: 'Claude', scope: 'write' }, 201)).token;
  const reader = (await manage(user.idToken, '/connections', { name: 'Reader', scope: 'read' }, 201)).token;
  const saved = async (noteId: string) => JSON.parse((await db.collection('users').doc(user.localId).collection('objects').doc(noteId).get()).data()!.json);

  // Notes an AI creates go to the AI workspace; a note the user asked for can go to their own space.
  const aiNote = await api(writer, 'create_note', { ...write(), title: 'AI 草稿' });
  const mine = await api(writer, 'create_note', { ...write(), title: '💰 財務進度網站', space: 'me' });
  assert.equal((await api(reader, 'get_note', { note_id: aiNote.note_id })).space, 'ai');
  assert.equal((await api(reader, 'get_note', { note_id: mine.note_id })).space, 'me');
  assert.equal((await saved(aiNote.note_id)).space, 'ai');
  assert.equal('space' in (await saved(mine.note_id)), false);
  assert.deepEqual((await api(reader, 'search_notes', { space: 'me' })).notes.map((n: { id: string }) => n.id), [mine.note_id]);
  assert.deepEqual((await api(reader, 'search_notes', { space: 'ai' })).notes.map((n: { id: string }) => n.id), [aiNote.note_id]);
  assert.equal((await api(reader, 'search_notes', {})).notes.length, 2);

  // Changing the user's note leaves it in their space.
  await api(writer, 'append_to_note', { ...write(), note_id: mine.note_id, text: '11 月數字已更新' });
  assert.equal((await api(reader, 'get_note', { note_id: mine.note_id })).space, 'me');

  // One log per day, laid out by Orbit.
  const entry = { date: '2026-11-26', time: '9:05', title: '整理財務筆記', done: '把三個帳戶的數字對齊', notes: [mine.note_id], open: ['補上 10 月的帳單'], confirm: ['新版數字請核對'] };
  await api(writer, 'log_ai_work', { ...write(), ...entry, time: '25:00' }, 400);
  await api(writer, 'log_ai_work', { ...write(), ...entry, notes: ['missing-note'] }, 404);
  await api(reader, 'log_ai_work', { ...write(), ...entry }, 403);
  const first = await api(writer, 'log_ai_work', { ...write(), ...entry });
  assert.equal(first.note_id, 'ai-log-2026-11-26');
  const second = await api(writer, 'log_ai_work', { ...write(), ...entry, time: '16:40', title: '第二段', open: undefined, confirm: undefined, notes: [] });
  const log = await api(reader, 'get_note', { note_id: 'ai-log-2026-11-26' });
  assert.equal(log.title, 'AI 日誌 · 2026-11-26（四）');
  assert.equal(log.type_id, 'ai-log');
  assert.equal(log.space, 'ai');
  assert.equal(log.daily_date, '2026-11-26');
  assert.match(log.text, /^09:05 · Claude · 整理財務筆記\n做了什麼：把三個帳戶的數字對齊\n改了哪些筆記：\[\[/);
  assert.match(log.text, new RegExp('\\[\\[' + mine.note_id + '\\]\\]'));
  assert.match(log.text, /16:40 · Claude · 第二段/);
  assert.deepEqual(log.tasks.map((t: { text: string; aiTodo: { kind: string; at: string } }) => [t.text, t.aiTodo.kind, t.aiTodo.at]), [['補上 10 月的帳單', 'next', '2026-11-26'], ['新版數字請核對', 'confirm', '2026-11-26']]);
  assert.equal(log.tasks[0].kind, 'todo');

  // The next session sees what was left for it, and how much waits for the user.
  const context = await api(reader, 'get_ai_context', {});
  assert.equal(context.handbook, null);
  assert.equal(context.ai_workspace.waiting_for_user, 1);
  assert.deepEqual(context.ai_workspace.next_time.map((t: { text: string }) => t.text), ['補上 10 月的帳單']);
  assert.deepEqual(context.ai_workspace.next_time[0].related_notes, [mine.note_id]);
  assert.equal(context.ai_workspace.recent_logs[0].id, 'ai-log-2026-11-26');
  assert.match(context.usage, /log_ai_work/);
  assert.deepEqual((await api(reader, 'list_tasks', { ai_todo: 'confirm' })).tasks.map((t: { text: string }) => t.text), ['新版數字請核對']);
  assert.equal((await api(reader, 'list_tasks', { ai_todo: 'next', done: false })).tasks.length, 1);
  await api(writer, 'update_task', { ...write(), note_id: log.id, version: log.version, task_id: log.tasks[0].id, done: true });
  assert.equal((await api(reader, 'get_ai_context', {})).ai_workspace.next_time.length, 0);

  // An AI to-do can also be added to any note.
  const asked = await api(writer, 'add_task', { ...write(), note_id: mine.note_id, text: '確認帳單金額', ai_todo: 'confirm', date: '2026-11-26' });
  const mineView = await api(reader, 'get_note', { note_id: mine.note_id });
  assert.deepEqual(mineView.tasks.find((t: { id: string }) => t.id === asked.task_id).aiTodo, { kind: 'confirm', at: '2026-11-26' });

  // AI documents: dated title, source, status and related notes; they stay in the AI workspace.
  const report = await api(writer, 'create_note', { ...write(), type_id: 'ai-doc', title: 'Notion 全面掃描報告', date: '2026-11-25', status: 'review', related_notes: [mine.note_id], text: '## 結果\n- 找到 3 個重複頁面' });
  const doc = await saved(report.note_id);
  assert.equal(doc.title, 'Notion 全面掃描報告（2026-11-25）');
  assert.equal(doc.typeId, 'ai-doc');
  assert.equal(doc.space, 'ai');
  assert.deepEqual(doc.props, { source: 'Claude', date: '2026-11-25', status: 'To review', related: [mine.note_id] });
  assert.equal((await api(reader, 'search_notes', { type_id: 'ai-doc' })).notes.length, 1);
  await api(writer, 'create_note', { ...write(), type_id: 'ai-doc', title: 'x', space: 'me' }, 400);
  await api(writer, 'create_note', { ...write(), type_id: 'ai-log', title: 'x' }, 400);
  await api(writer, 'create_note', { ...write(), title: 'x', status: 'review' }, 400);
  await api(writer, 'create_note', { ...write(), type_id: 'ai-doc', title: 'x', related_notes: ['missing-note'] }, 404);

  // Undo removes one log entry and keeps the rest.
  await manage(user.idToken, '/changes/' + second.id + '/undo', write(), 409); // the log changed since (a task was completed)
  const firstUndoable = await api(writer, 'log_ai_work', { ...write(), ...entry, time: '18:00', title: '第三段', open: undefined, confirm: undefined, notes: [] });
  await manage(user.idToken, '/changes/' + firstUndoable.id + '/undo', write());
  const afterUndo = await api(reader, 'get_note', { note_id: 'ai-log-2026-11-26' });
  assert.doesNotMatch(afterUndo.text, /第三段/);
  assert.match(afterUndo.text, /第二段/);

  // Each MCP tool is offered to writers only.
  const viaToken = await connectMcp(writer);
  assert.ok((await viaToken.listTools()).tools.some((t) => t.name === 'log_ai_work'));
  await viaToken.close();
});

test('Routines: listed with their state for a day, checked off, retried and undone', { skip: !emulators }, async () => {
  const user = await account();
  const writer = (await manage(user.idToken, '/connections', { name: 'Claude', scope: 'write' }, 201)).token;
  const reader = (await manage(user.idToken, '/connections', { name: 'Reader', scope: 'read' }, 201)).token;
  const meta = db.collection('users').doc(user.localId).collection('meta');
  const created = Date.parse('2026-11-01T12:00:00Z');
  const routine = (id: string, extra: object) => ({
    id, completions: {}, order: 0, timeSlot: 'anytime', contextId: null, createdAt: created, updatedAt: created, ...extra,
  });
  const seed = async (rec: { id: string; updatedAt: number }) => meta.doc('routine-' + rec.id).set({ json: JSON.stringify(rec), updatedAt: rec.updatedAt, deleted: false });
  await seed(routine('pill', { title: '食鎂', cadence: 'daily', order: 0, completions: { '2026-12-03': created } }));
  await seed(routine('gym', { title: '健身', cadence: 'weekly', weekdays: [2, 4], order: 1 }));
  await seed(routine('tidy', { title: '整理 AI 筆記', cadence: 'weekends', order: 2, space: 'ai' }));
  await seed(routine('card', { title: '信用卡還款', cadence: 'monthly', monthDay: 7, remindDaysBefore: 3, order: 3 }));
  await seed(routine('stmt', { title: '信用卡出 statement', cadence: 'monthly', monthDay: 3, notice: true, order: 4 }));
  await meta.doc('routine-gone').set({ json: JSON.stringify(routine('gone', { title: 'Deleted', cadence: 'daily' })), updatedAt: created, deleted: true });
  await meta.doc('pinned').set({ json: '[]', updatedAt: created, deleted: false });

  // 2026-12-04 is a Friday.
  const day = '2026-12-04';
  const all = await api(reader, 'list_routines', { date: day });
  assert.deepEqual(all.routines.map((r: { id: string }) => r.id), ['pill', 'gym', 'tidy', 'card', 'stmt']);
  // A heads-up from yesterday that was never acknowledged has dropped off.
  assert.equal(all.routines[4].kind, 'heads_up');
  assert.equal(all.routines[4].due, false);
  assert.equal((await api(reader, 'list_routines', { date: '2026-12-03' })).routines[4].due, true);
  assert.equal(all.routines[0].kind, 'to_do');
  const pill = all.routines[0];
  assert.equal(pill.schedule, 'Every day');
  assert.equal(pill.due, true);
  assert.equal(pill.done, false);
  assert.equal(pill.streak, 1);
  assert.deepEqual(pill.last_7_days.slice(-2), [{ date: '2026-12-03', state: 'done' }, { date: day, state: 'today-open' }]);
  assert.equal(all.routines[1].schedule, 'Every Tue, Thu');
  assert.equal(all.routines[1].due, false);
  assert.equal(all.routines[2].space, 'ai');
  assert.deepEqual((await api(reader, 'list_routines', { date: day, due_only: true })).routines.map((r: { id: string }) => r.id), ['pill', 'card']);
  // A monthly routine with a reminder is due 3 days before its day, and a check-off counts for that day.
  const card = all.routines[3];
  assert.equal(card.schedule, 'Monthly on day 7, reminder 3 days before');
  assert.equal(card.remind_days_before, 3);
  assert.deepEqual(card.reminder, { due_date: '2026-12-07' });
  assert.equal(card.due, true);
  assert.equal(card.done, false);
  assert.equal((await api(reader, 'list_routines', { date: '2026-12-03' })).routines[3].due, false);
  const paid = await api(writer, 'complete_routine', { ...write(), routine_id: 'card', date: day });
  assert.equal(paid.routine.done, true);
  assert.deepEqual(Object.keys(JSON.parse((await meta.doc('routine-card').get()).data()!.json).completions), ['2026-12-07']);
  assert.equal((await api(reader, 'list_routines', { date: '2026-12-05' })).routines[3].due, false);
  assert.deepEqual((await api(reader, 'list_routines', { date: day, space: 'ai' })).routines.map((r: { id: string }) => r.id), ['tidy']);
  assert.match(all.url, /\/routines$/);

  // Checking off writes the record the app syncs, with a newer timestamp; repeats and retries change nothing.
  await api(reader, 'complete_routine', { ...write(), routine_id: 'pill', date: day }, 403);
  await api(writer, 'complete_routine', { ...write(), routine_id: 'missing', date: day }, 404);
  await api(writer, 'complete_routine', { ...write(), routine_id: 'gone', date: day }, 404);
  const retry = write();
  const done = await api(writer, 'complete_routine', { ...retry, routine_id: 'pill', date: day });
  assert.equal(done.changed, true);
  assert.equal(done.action, 'complete_routine');
  assert.equal(done.routine.done, true);
  assert.equal(done.routine.streak, 2);
  assert.equal('note_id' in done, false);
  const stored = (await meta.doc('routine-pill').get()).data()!;
  const rec = JSON.parse(stored.json);
  assert.ok(stored.updatedAt > created);
  assert.equal(rec.updatedAt, stored.updatedAt);
  assert.deepEqual(Object.keys(rec.completions).sort(), ['2026-12-03', day]);
  assert.equal((await api(writer, 'complete_routine', { ...retry, routine_id: 'pill', date: day })).id, done.id);
  await api(writer, 'complete_routine', { ...retry, routine_id: 'gym', date: day }, 409);
  assert.equal((await api(writer, 'complete_routine', { ...write(), routine_id: 'pill', date: day })).changed, false);

  // A weekend routine counts once per weekend.
  await api(writer, 'complete_routine', { ...write(), routine_id: 'tidy', date: '2026-12-05' });
  assert.equal((await api(reader, 'list_routines', { date: '2026-12-06', space: 'ai' })).routines[0].done, true);

  // History and undo.
  const history = (await api(reader, 'list_changes', {})).changes;
  assert.equal(history[1].id, done.id);
  assert.equal(history[1].has_previous_version, false);
  assert.match(history[1].url, /\/routines$/);
  assert.deepEqual((await api(reader, 'get_change', { change_id: done.id })).before, { title: '食鎂', done_dates: ['2026-12-03'] });
  const undo = await api(writer, 'undo_change', { ...write(), change_id: done.id });
  assert.equal(undo.undone_change_id, done.id);
  assert.equal((await api(reader, 'list_routines', { date: day })).routines[0].done, false);
  await api(writer, 'undo_change', { ...write(), change_id: done.id }, 409);
  await manage(user.idToken, '/changes/' + undo.id + '/undo', write());
  assert.equal((await api(reader, 'list_routines', { date: day })).routines[0].done, true);
  const cleared = await api(writer, 'complete_routine', { ...write(), routine_id: 'pill', date: day, done: false });
  assert.equal(cleared.routine.done, false);

  // Readers see the routine tools; complete_routine is for writers.
  const viaReader = await connectMcp(reader);
  const names = (await viaReader.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes('list_routines'));
  assert.ok(!names.includes('complete_routine'));
  await viaReader.close();
});

test('list_tasks looks past recent notes that have no tasks', { skip: !emulators }, async () => {
  const user = await account();
  const writer = (await manage(user.idToken, '/connections', { name: 'Claude', scope: 'write' }, 201)).token;
  const note = await api(writer, 'create_note', { ...write(), title: 'Older note', text: '- [ ] 交電費', space: 'me' });
  const objects = db.collection('users').doc(user.localId).collection('objects');
  const batch = db.batch();
  const start = Date.now() + 1000;
  for (let i = 0; i < 90; i++) {
    const id = 'plain-' + i;
    const updatedAt = start + i;
    const obj = { id, typeId: 'page', title: 'Plain ' + i, icon: null, cover: null, props: {}, content: { type: 'doc', content: [{ type: 'paragraph' }] }, tags: [], createdAt: updatedAt, updatedAt, dailyDate: null, deletedAt: null };
    batch.set(objects.doc(id), { json: JSON.stringify(obj), updatedAt, deleted: false });
  }
  await batch.commit();
  const page = await api(writer, 'list_tasks', {});
  assert.deepEqual(page.tasks.map((t: { text: string; note_id: string }) => [t.text, t.note_id]), [['交電費', note.note_id]]);
  assert.equal(page.next_cursor, null);
});

test('Projects and other typed notes: found past newer notes, with their types, fields and collections', { skip: !emulators }, async () => {
  const user = await account();
  const writer = (await manage(user.idToken, '/connections', { name: 'Claude', scope: 'write' }, 201)).token;
  const reader = (await manage(user.idToken, '/connections', { name: 'Reader', scope: 'read' }, 201)).token;
  const uid = db.collection('users').doc(user.localId);
  const saved = async (noteId: string) => JSON.parse((await uid.collection('objects').doc(noteId).get()).data()!.json);

  // A project made a while ago, then many newer notes: the first page of a type search still finds it.
  const project = await api(writer, 'create_note', { ...write(), title: '🛍️ Black Friday', type_id: 'project', space: 'me', props: { status: 'Active', due: '2026-11-27' } });
  assert.deepEqual((await saved(project.note_id)).props, { status: 'Active', due: '2026-11-27' });
  const batch = db.batch();
  const start = Date.now() + 1000;
  for (let i = 0; i < 90; i++) {
    const noteId = 'newer-' + i;
    const updatedAt = start + i;
    const obj = { id: noteId, typeId: 'page', title: 'Newer ' + i, icon: null, cover: null, props: {}, content: { type: 'doc', content: [{ type: 'paragraph' }] }, tags: [], createdAt: updatedAt, updatedAt, dailyDate: null, deletedAt: null };
    batch.set(uid.collection('objects').doc(noteId), { json: JSON.stringify(obj), updatedAt, deleted: false });
  }
  await batch.commit();
  const projects = await api(reader, 'search_notes', { type_id: 'project' });
  assert.deepEqual(projects.notes.map((n: { id: string }) => n.id), [project.note_id]);
  assert.equal(projects.next_cursor, null);
  assert.deepEqual(projects.notes[0].props, { status: 'Active', due: '2026-11-27' });
  const page = await api(reader, 'search_notes', { limit: 50 });
  assert.equal(page.notes.length, 50);
  const rest = await api(reader, 'search_notes', { limit: 50, cursor: page.next_cursor });
  assert.equal(rest.notes.length, 41);
  assert.equal(rest.next_cursor, null);

  // Types, their fields and their collections.
  await uid.collection('collections').doc('col-1').set({ json: JSON.stringify({ id: 'col-1', typeId: 'project', name: '購物', order: 0, createdAt: 1 }), updatedAt: 1, deleted: false });
  const { types } = await api(reader, 'list_types', {});
  const projectType = types.find((t: { id: string }) => t.id === 'project');
  assert.deepEqual(projectType.fields.map((f: { key: string }) => f.key), ['status', 'start', 'due', 'people']);
  assert.deepEqual(projectType.fields[0].options, ['Idea', 'Active', 'Paused', 'Done']);
  assert.deepEqual(projectType.collections, [{ id: 'col-1', name: '購物' }]);
  assert.ok(types.some((t: { id: string }) => t.id === 'ai-doc'));

  // Fields can be read and changed, checked against the type.
  const view = await api(reader, 'get_note', { note_id: project.note_id });
  assert.equal(view.type_id, 'project');
  assert.deepEqual(view.props, { status: 'Active', due: '2026-11-27' });
  const person = await api(writer, 'create_note', { ...write(), title: 'Amy', type_id: 'person', space: 'me' });
  await api(writer, 'update_note', { ...write(), note_id: project.note_id, version: view.version, props: { status: 'Busy' } }, 400);
  await api(writer, 'update_note', { ...write(), note_id: project.note_id, version: view.version, props: { colour: 'red' } }, 400);
  await api(writer, 'update_note', { ...write(), note_id: project.note_id, version: view.version, props: { due: 'tomorrow' } }, 400);
  await api(writer, 'update_note', { ...write(), note_id: project.note_id, version: view.version, props: { people: ['missing-note'] } }, 404);
  const changed = await api(writer, 'update_note', { ...write(), note_id: project.note_id, version: view.version, props: { status: 'Done', due: null, people: [person.note_id] } });
  assert.deepEqual((await saved(project.note_id)).props, { status: 'Done', people: [person.note_id] });
  await api(writer, 'undo_change', { ...write(), change_id: changed.id });
  assert.deepEqual((await saved(project.note_id)).props, { status: 'Active', due: '2026-11-27' });
});

test('Routines can be added and changed by AI apps, and undone', { skip: !emulators }, async () => {
  const user = await account();
  const writer = (await manage(user.idToken, '/connections', { name: 'Claude', scope: 'write' }, 201)).token;
  const reader = (await manage(user.idToken, '/connections', { name: 'Reader', scope: 'read' }, 201)).token;
  const meta = db.collection('users').doc(user.localId).collection('meta');
  const day = '2026-12-04';

  await api(reader, 'add_routine', { ...write(), title: '喝水', cadence: 'daily' }, 403);
  const retry = write();
  const added = await api(writer, 'add_routine', { ...retry, title: '交信用卡', cadence: 'monthly', month_day: 7, remind_days_before: 3, icon: '💳', date: day });
  assert.equal(added.routine.schedule, 'Monthly on day 7, reminder 3 days before');
  assert.equal(added.routine.due, true);
  assert.equal(added.routine.space, 'me');
  assert.equal((await api(writer, 'add_routine', { ...retry, title: '交信用卡', cadence: 'monthly', month_day: 7, remind_days_before: 3, icon: '💳', date: day })).id, added.id);
  const stored = JSON.parse((await meta.doc('routine-' + added.routine_id).get()).data()!.json);
  assert.equal(stored.monthDay, 7);
  assert.equal('weekdays' in stored, false);
  assert.equal('space' in stored, false);

  const listed = (await api(reader, 'list_routines', { date: day })).routines;
  assert.deepEqual(listed.map((r: { title: string }) => r.title), ['交信用卡']);
  await api(writer, 'update_routine', { ...write(), routine_id: added.routine_id, version: '1' }, 409);
  await api(writer, 'update_routine', { ...write(), routine_id: added.routine_id, version: listed[0].version }, 400);
  const updated = await api(writer, 'update_routine', { ...write(), routine_id: added.routine_id, version: listed[0].version, cadence: 'weekly', weekdays: [5, 1], title: '記帳', date: day });
  assert.equal(updated.routine.schedule, 'Every Mon, Fri');
  assert.equal(updated.routine.title, '記帳');
  const after = JSON.parse((await meta.doc('routine-' + added.routine_id).get()).data()!.json);
  assert.deepEqual(after.weekdays, [1, 5]);
  assert.equal('monthDay' in after, false);
  assert.equal('remindDaysBefore' in after, false);

  await api(writer, 'undo_change', { ...write(), change_id: updated.id });
  assert.equal((await api(reader, 'list_routines', { date: day })).routines[0].title, '交信用卡');
  // An added routine can be undone while nothing changed it since: that removes it and leaves a tombstone the app syncs.
  await api(writer, 'undo_change', { ...write(), change_id: added.id }, 409);
  const extra = await api(writer, 'add_routine', { ...write(), title: '多餘的', cadence: 'weekends', space: 'ai' });
  assert.equal(extra.routine.space, 'ai');
  await api(writer, 'undo_change', { ...write(), change_id: extra.id });
  assert.deepEqual((await api(reader, 'list_routines', { date: day })).routines.map((r: { title: string }) => r.title), ['交信用卡']);
  assert.equal((await meta.doc('routine-' + extra.routine_id).get()).data()!.deleted, true);
});

test('Private notes and routines never reach AI apps, through any tool', { skip: !emulators }, async () => {
  const user = await account();
  const writer = (await manage(user.idToken, '/connections', { name: 'Claude', scope: 'write' }, 201)).token;
  const reader = (await manage(user.idToken, '/connections', { name: 'Reader', scope: 'read' }, 201)).token;
  const objects = db.collection('users').doc(user.localId).collection('objects');
  const meta = db.collection('users').doc(user.localId).collection('meta');
  const SECRET = '秘密暗號XYZZY';
  const seen: unknown[] = [];
  const ai = async (token: string, name: string, input: object, status = 200) => {
    const body = await api(token, name, input, status);
    seen.push(body);
    return body;
  };
  const doc = (text: string) => ({ type: 'doc', content: [
    { type: 'paragraph', content: [{ type: 'text', text }] },
    { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false, taskId: 'secret-task', due: '2026-12-05' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: SECRET + ' 待辦' }] }] }] },
  ] });
  const put = async (obj: Record<string, unknown>) => {
    const now = Date.now();
    const note = { typeId: 'page', icon: null, cover: null, props: {}, tags: [], createdAt: now, updatedAt: now, dailyDate: null, deletedAt: null, ...obj };
    await objects.doc(String(note.id)).set({ json: JSON.stringify(note), updatedAt: note.updatedAt, deleted: false });
    return note;
  };
  const lock = async (noteId: string) => {
    const stored = JSON.parse((await objects.doc(noteId).get()).data()!.json);
    const now = Date.now() + 5;
    await objects.doc(noteId).set({ json: JSON.stringify({ ...stored, private: true, updatedAt: now }), updatedAt: now, deleted: false });
  };
  const saved = async (noteId: string) => JSON.parse((await objects.doc(noteId).get()).data()!.json);

  // The user's private things: a project, a trashed note, a day, a routine, and a public note for contrast.
  await put({ id: 'secret', typeId: 'project', title: SECRET + ' 計畫', props: { status: 'Active' }, content: doc(SECRET + ' 內容'), private: true });
  await put({ id: 'secret-trash', title: SECRET + ' 垃圾', content: doc(SECRET), private: true, deletedAt: Date.now() });
  await put({ id: 'daily-2026-12-01', typeId: 'daily', title: '12/1', dailyDate: '2026-12-01', content: doc(SECRET + ' 日記'), private: true });
  await put({ id: 'open', typeId: 'project', title: 'Open project', content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'nothing private here' }] }] } });
  const routine = { id: 'diary', title: SECRET + ' 習慣', cadence: 'daily', completions: {}, order: 0, timeSlot: 'anytime', contextId: null, createdAt: 1, updatedAt: 1, private: true };
  await meta.doc('routine-diary').set({ json: JSON.stringify(routine), updatedAt: 1, deleted: false });
  await meta.doc('routine-walk').set({ json: JSON.stringify({ ...routine, id: 'walk', title: 'Walk', private: undefined }), updatedAt: 1, deleted: false });

  // Reading: search, listing, tasks, routines and direct reads all act as if it were not there.
  assert.deepEqual((await ai(reader, 'search_notes', { query: SECRET })).notes, []);
  assert.deepEqual((await ai(reader, 'search_notes', { type_id: 'project' })).notes.map((n: { id: string }) => n.id), ['open']);
  assert.deepEqual((await ai(reader, 'search_notes', {})).notes.map((n: { id: string }) => n.id), ['open']);
  assert.deepEqual((await ai(reader, 'search_notes', { in_trash: true })).notes, []);
  assert.deepEqual((await ai(reader, 'search_notes', { from_date: '2026-12-01', to_date: '2026-12-01' })).notes, []);
  const missing = await api(reader, 'get_note', { note_id: 'no-such-note' }, 404);
  assert.deepEqual(await ai(reader, 'get_note', { note_id: 'secret' }, 404), missing);
  await ai(reader, 'get_note', { note_id: 'daily-2026-12-01' }, 404);
  assert.deepEqual((await ai(reader, 'list_tasks', {})).tasks, []);
  assert.deepEqual((await ai(reader, 'list_tasks', { due_from: '2026-12-05' })).tasks, []);
  assert.deepEqual((await ai(reader, 'list_routines', { date: '2026-12-04' })).routines.map((r: { id: string }) => r.id), ['walk']);
  assert.deepEqual((await ai(reader, 'list_routines', { date: '2026-12-04', due_only: true })).routines.map((r: { id: string }) => r.id), ['walk']);

  // Writing: every tool that takes a note or routine refuses it, and nothing is written over it.
  const fake = '1:x';
  for (const [name, input] of [
    ['append_to_note', { note_id: 'secret', text: 'x' }],
    ['update_note', { note_id: 'secret', version: fake, title: 'x' }],
    ['update_note', { note_id: 'secret', version: fake, props: { status: 'Done' } }],
    ['add_task', { note_id: 'secret', text: 'x' }],
    ['update_task', { note_id: 'secret', version: fake, task_id: 'secret-task', done: true }],
    ['trash_note', { note_id: 'secret', version: fake }],
    ['restore_note', { note_id: 'secret-trash', version: fake }],
    ['add_ai_note', { note_id: 'secret', text: 'x' }],
    ['update_ai_note', { note_id: 'secret', ai_note_id: 'x', text: 'x' }],
    ['log_ai_work', { date: '2026-12-04', time: '10:00', title: 'x', done: 'x', notes: ['secret'] }],
    ['create_note', { title: 'x', type_id: 'ai-doc', related_notes: ['secret'] }],
    ['create_note', { title: 'x', type_id: 'meeting', space: 'me', props: { project: 'secret' } }],
    ['update_note', { note_id: 'open', version: (await api(reader, 'get_note', { note_id: 'open' })).version, props: { people: ['secret'] } }],
    ['complete_routine', { routine_id: 'diary', date: '2026-12-04' }],
    ['update_routine', { routine_id: 'diary', version: '1', title: 'x' }],
  ] as const) await ai(writer, name, { ...write(), ...input }, 404);
  assert.match((await ai(writer, 'append_daily_note', { ...write(), date: '2026-12-01', text: 'x' }, 403)).error, /private/);
  assert.equal((await saved('daily-2026-12-01')).content.content.length, 2);
  assert.equal((await saved('secret')).title, SECRET + ' 計畫');
  assert.equal((await saved('secret')).props.status, 'Active');
  assert.equal(JSON.parse((await meta.doc('routine-diary').get()).data()!.json).completions['2026-12-04'], undefined);

  // AI apps cannot lock or unlock anything: there is no such field, and extra arguments are dropped.
  await ai(writer, 'update_note', { ...write(), note_id: 'open', version: (await api(reader, 'get_note', { note_id: 'open' })).version, props: { private: false } }, 400);
  const made = await ai(writer, 'create_note', { ...write(), title: 'AI note', private: true });
  assert.equal('private' in (await saved(made.note_id)), false);

  // History: once the user locks a note or routine, its AI changes drop out of list_changes and cannot be read or undone.
  const edit = await ai(writer, 'append_to_note', { ...write(), note_id: 'open', text: SECRET + ' 後來才加的' });
  const tick = await ai(writer, 'complete_routine', { ...write(), routine_id: 'walk', date: '2026-12-04' });
  await lock('open');
  const walk = JSON.parse((await meta.doc('routine-walk').get()).data()!.json);
  await meta.doc('routine-walk').set({ json: JSON.stringify({ ...walk, private: true }), updatedAt: walk.updatedAt, deleted: false });
  const history = (await ai(reader, 'list_changes', {})).changes.map((c: { id: string }) => c.id);
  assert.ok(!history.includes(edit.id));
  assert.ok(!history.includes(tick.id));
  assert.deepEqual(history, [made.id]);
  await ai(reader, 'get_change', { change_id: edit.id }, 404);
  await ai(reader, 'get_change', { change_id: tick.id }, 404);
  await ai(writer, 'undo_change', { ...write(), change_id: edit.id }, 404);
  await ai(writer, 'undo_change', { ...write(), change_id: tick.id }, 404);
  assert.deepEqual((await ai(reader, 'list_routines', { date: '2026-12-04' })).routines, []);
  assert.deepEqual((await ai(reader, 'search_notes', { query: '後來才加的' })).notes, []);
  // The owner still sees it in Orbit's own history. Locking counts as a change, so undo there is refused like after any edit.
  const ownerHistory = (await manage(user.idToken, '/changes')).changes.map((c: { id: string }) => c.id);
  assert.ok(ownerHistory.includes(edit.id) && ownerHistory.includes(tick.id));
  assert.match((await manage(user.idToken, '/changes/' + edit.id)).before.text, /nothing private here/);
  await manage(user.idToken, '/changes/' + edit.id + '/undo', write(), 409);
  assert.equal((await saved('open')).private, true);

  // get_ai_context: a private handbook and a private AI log are left out.
  await ai(writer, 'add_ai_note', { ...write(), text: '使用者偏好' });
  await ai(writer, 'log_ai_work', { ...write(), date: '2026-12-04', time: '10:00', title: 'x', done: 'x', open: [SECRET + ' 下次做'] });
  assert.equal((await ai(reader, 'get_ai_context', {})).ai_workspace.next_time.length, 1);
  seen.pop();
  await lock('ai-handbook');
  await lock('ai-log-2026-12-04');
  const context = await ai(reader, 'get_ai_context', {});
  assert.equal(context.handbook, null);
  assert.deepEqual(context.ai_workspace, { next_time: [], waiting_for_user: 0, recent_logs: [] });
  assert.match((await ai(writer, 'add_ai_note', { ...write(), text: 'x' }, 403)).error, /private/);
  assert.match((await ai(writer, 'log_ai_work', { ...write(), date: '2026-12-04', time: '11:00', title: 'x', done: 'x' }, 403)).error, /private/);

  // The same holds over MCP.
  const client = await connectMcp(writer);
  for (const [name, args] of [
    ['search_notes', { query: SECRET }], ['search_notes', {}], ['list_tasks', {}], ['list_routines', { date: '2026-12-04' }],
    ['list_changes', {}], ['get_ai_context', {}], ['get_note', { note_id: 'secret' }],
  ] as const) seen.push(await client.callTool({ name, arguments: args }));
  assert.equal((await client.callTool({ name: 'get_note', arguments: { note_id: 'secret' } })).isError, true);
  await client.close();

  // Nothing any tool returned to the AI carries the private text.
  const everything = JSON.stringify(seen);
  assert.ok(!everything.includes(SECRET), 'private text reached an AI app');
  assert.ok(!everything.includes('secret-task'));
});

test('MCP refuses the idle SSE stream so a connected AI app cannot keep the server billed', { skip: !emulators }, async () => {
  const alice = await account();
  const token = (await manage(alice.idToken, '/connections', { name: 'Idle client', scope: 'read' }, 201)).token;
  // Unauthenticated clients still get the OAuth challenge first.
  await request('GET', '/mcp', undefined, undefined, 401);
  const started = Date.now();
  const response = await fetch(base + '/mcp', {
    headers: { Authorization: 'Bearer ' + token, Accept: 'text/event-stream', 'MCP-Protocol-Version': '2025-06-18' },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'POST, DELETE');
  assert.notEqual(response.headers.get('content-type'), 'text/event-stream');
  await response.text();
  assert.ok(Date.now() - started < 2000, 'GET /mcp must answer at once, not hold the connection open');

  // A real MCP client still connects and calls tools over POST.
  const client = await connectMcp(token);
  const tools = await client.listTools();
  assert.ok(tools.tools.some((tool) => tool.name === 'search_notes'));
  await client.close();
});

test('ChatGPT connects through its stable callback, and its connection never sees private notes or routines', { skip: !emulators }, async () => {
  const user = await account();
  const resource = base + '/mcp';

  // RFC 9207: ChatGPT uses its one stable callback only when the protected resource and the
  // OAuth metadata name the same issuer (exact string match) and the server returns `iss`.
  const protectedResource = (await request('GET', '/.well-known/oauth-protected-resource/mcp')).body;
  const metadata = (await request('GET', '/.well-known/oauth-authorization-server')).body;
  assert.deepEqual(protectedResource.authorization_servers, [metadata.issuer]);
  assert.equal(metadata.issuer, base + '/');
  assert.equal(metadata.authorization_response_iss_parameter_supported, true);
  assert.ok(metadata.registration_endpoint);

  const clientId = (await request('POST', '/register', undefined, {
    client_name: 'ChatGPT', token_endpoint_auth_method: 'none', redirect_uris: [chatgptCallback],
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
  }, 201)).body.client_id;

  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const authorize = (extra: Record<string, string> = {}) => fetch(base + '/authorize?' + new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: chatgptCallback, code_challenge: challenge,
    code_challenge_method: 'S256', resource, state: 'chatgpt-state', ...extra,
  }), { redirect: 'manual' });

  // Errors the SDK sends straight back to ChatGPT carry `iss` too.
  const refused = await authorize({ scope: 'orbit:everything' });
  assert.equal(refused.status, 302);
  const refusedUrl = new URL(refused.headers.get('location')!);
  assert.equal(refusedUrl.origin + refusedUrl.pathname, chatgptCallback);
  assert.equal(refusedUrl.searchParams.get('error'), 'invalid_scope');
  assert.equal(refusedUrl.searchParams.get('iss'), metadata.issuer);
  assert.equal(refusedUrl.searchParams.get('state'), 'chatgpt-state');

  // The person approves in Orbit, signed in with their own account.
  const started = await authorize({ scope: 'orbit:read orbit:write' });
  assert.equal(started.status, 302);
  const id = new URLSearchParams(new URL(started.headers.get('location')!).hash.slice(1)).get('ai_request')!;
  const pending = await manage(user.idToken, '/consent/' + id);
  assert.equal(pending.name, 'ChatGPT');
  assert.equal(pending.destination, 'chatgpt.com');
  const approved = new URL((await manage(user.idToken, '/consent/' + id, { choice: 'write' })).redirect);
  assert.equal(approved.origin + approved.pathname, chatgptCallback);
  assert.equal(approved.searchParams.get('iss'), metadata.issuer);
  assert.equal(approved.searchParams.get('state'), 'chatgpt-state');

  const response = await fetch(base + '/token', { method: 'POST', body: new URLSearchParams({
    grant_type: 'authorization_code', code: approved.searchParams.get('code')!, code_verifier: verifier,
    redirect_uri: chatgptCallback, client_id: clientId, resource,
  }) });
  const tokens = await response.json();
  assert.equal(response.status, 200, JSON.stringify(tokens));
  assert.equal(tokens.scope, 'orbit:read orbit:write');
  assert.ok(tokens.refresh_token);

  // The person's private project and routine, next to a public note for contrast.
  const SECRET = 'ChatGPT看不到的秘密QZX';
  const objects = db.collection('users').doc(user.localId).collection('objects');
  const meta = db.collection('users').doc(user.localId).collection('meta');
  const now = Date.now();
  const note = (id: string, title: string, extra: object = {}) => objects.doc(id).set({ json: JSON.stringify({
    id, typeId: 'project', title, icon: null, cover: null, props: {}, tags: [], createdAt: now, updatedAt: now, dailyDate: null, deletedAt: null,
    content: { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: title + ' 內容' }] },
      { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false, taskId: id + '-task' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: title + ' 待辦' }] }] }] },
    ] }, ...extra,
  }), updatedAt: now, deleted: false });
  await note('chatgpt-secret', SECRET + ' 計畫', { private: true });
  await note('chatgpt-open', 'Shared plan');
  const routine = { id: 'chatgpt-diary', title: SECRET + ' 習慣', cadence: 'daily', completions: {}, order: 0, timeSlot: 'anytime', contextId: null, createdAt: 1, updatedAt: 1, private: true };
  await meta.doc('routine-chatgpt-diary').set({ json: JSON.stringify(routine), updatedAt: 1, deleted: false });

  // ChatGPT calls tools over MCP with the OAuth token it just got.
  const client = new Client({ name: 'openai-mcp', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(resource), {
    requestInit: { headers: { Authorization: 'Bearer ' + tokens.access_token, Origin: 'https://chatgpt.com' } },
  }));
  const tools = (await client.listTools()).tools.map((tool) => tool.name);
  assert.ok(tools.includes('create_note') && tools.includes('search_notes'));

  const seen: unknown[] = [];
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    seen.push(result);
    return result;
  };
  const found = await call('search_notes', { type_id: 'project' });
  assert.match(JSON.stringify(found), /chatgpt-open/);
  await call('search_notes', { query: SECRET });
  await call('search_notes', {});
  await call('list_tasks', {});
  await call('list_routines', { date: '2026-12-16' });
  await call('get_ai_context', {});
  assert.equal((await call('get_note', { note_id: 'chatgpt-secret' })).isError, true);
  assert.equal((await call('update_note', { request_id: randomUUID(), note_id: 'chatgpt-secret', version: '1:x', title: 'x' })).isError, true);
  assert.equal((await call('append_to_note', { request_id: randomUUID(), note_id: 'chatgpt-secret', text: 'x' })).isError, true);
  assert.equal((await call('complete_routine', { request_id: randomUUID(), routine_id: 'chatgpt-diary', date: '2026-12-16' })).isError, true);
  await client.close();

  const everything = JSON.stringify(seen);
  assert.ok(!everything.includes(SECRET), 'private text reached ChatGPT');
  assert.ok(!everything.includes('chatgpt-secret-task'));
  assert.ok(!everything.includes('chatgpt-diary'));
  // Nothing was written over the private note.
  assert.equal(JSON.parse((await objects.doc('chatgpt-secret').get()).data()!.json).title, SECRET + ' 計畫');
});

test('AI settings work from the Orbit desktop and phone apps, and other websites stay blocked', { skip: !emulators }, async () => {
  const alice = await account();
  const call = (origin: string, method = 'GET') => fetch(base + '/manage/connections', {
    method, headers: { Origin: origin, Authorization: 'Bearer ' + alice.idToken, 'Access-Control-Request-Method': 'GET' },
  });
  for (const origin of [new URL(appUrl).origin, 'http://tauri.localhost', 'https://tauri.localhost', 'tauri://localhost', 'https://localhost', 'capacitor://localhost']) {
    const preflight = await call(origin, 'OPTIONS');
    assert.equal(preflight.status, 204, origin);
    assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
    const listed = await call(origin);
    assert.equal(listed.status, 200, origin);
    assert.ok(Array.isArray((await listed.json()).grants));
  }
  for (const origin of ['https://evil.example', 'http://localhost', 'https://tauri.localhost.evil.example', 'null']) {
    const blocked = await call(origin);
    assert.equal(blocked.status, 403, origin);
    assert.equal(blocked.headers.get('access-control-allow-origin'), null);
  }
  // The local origins still need the account's own sign-in.
  const anonymous = await fetch(base + '/manage/connections', { headers: { Origin: 'http://tauri.localhost' } });
  assert.equal(anonymous.status, 401);
});

test('HTTP and MCP write native Orbit chips, indexed tags and read-back references; fixtures stay account-scoped', { skip: !emulators }, async () => {
  const alice = await account(), bob = await account();
  const writer = (await manage(alice.idToken, '/connections', { name: 'References fixture', scope: 'write' }, 201)).token;
  const other = (await manage(bob.idToken, '/connections', { name: 'Other fixture', scope: 'write' }, 201)).token;
  const get = (id: string) => api(writer, 'get_note', { note_id: id });
  const objects = db.collection('users').doc(alice.localId).collection('objects');
  const raw = async (id: string) => JSON.parse((await objects.doc(id).get()).data()!.json);
  const target = (await api(writer,'create_note',{...write(),title:'✨ 現名'})).note_id;
  const foreign = (await api(other,'create_note',{...write(),title:'Other account'})).note_id;
  const priv = (await api(writer,'create_note',{...write(),title:'Private fixture'})).note_id;
  const tomb = (await api(writer,'create_note',{...write(),title:'Trash fixture'})).note_id;
  await objects.doc(priv).update({ json: JSON.stringify({...await raw(priv),private:true}) });
  await api(writer, 'trash_note', { ...write(), note_id: tomb, version:(await get(tomb)).version });
  const line = '[[' + target + '|🛵 舊名]] #支出 @2028-02-29';
  const reserved = [priv, foreign, tomb, 'does-not-exist'];
  const client = await connectMcp(writer);
  let daily: string;
  try {
    const result = await client.callTool({ name:'append_daily_note', arguments:{ ...write(), date:'2026-12-23', text:line } });
    assert.ok(!result.isError);
    daily = 'daily-2026-12-23';
    const viaMcp = await get(daily);
    assert.match(viaMcp.text, new RegExp('\\[\\[' + target + '\\]\\] #支出 @2028-02-29'));
    assert.deepEqual(viaMcp.tags,['支出']);
    assert.deepEqual(viaMcp.links,[target]);
  } finally { await client.close(); }
  const created = await api(writer,'create_note',{...write(),title:'Isolated source',text:line + '\nAnchor\n' + reserved.map(id => '[['+id+'|原文]]').join(' ')});
  const id = created.note_id;
  const walk = (node: any): any[] => [node, ...(node.content ?? []).flatMap(walk)];
  async function verify(nid: string, n: number) {
    const doc = await raw(nid);
    const nodes = walk(doc.content);
    assert.deepEqual(nodes.filter(x=>x.type==='objectLink').map(x=>x.attrs),Array.from({length:n},()=>({id:target,display:'inline'})));
    assert.equal(nodes.filter(x=>x.type==='tag' && x.attrs.name==='支出').length,n);
    assert.equal(nodes.filter(x=>x.type==='dateRef' && x.attrs.date==='2028-02-29').length,n);
    assert.deepEqual(doc.tags,['支出']);
  }
  await verify(daily!,1); await verify(id,1);
  for (const key of reserved) assert.ok((await get(id)).text.includes('[['+key+'|原文]]'));
  assert.equal((await objects.doc('does-not-exist').get()).exists,false);
  await api(writer, 'append_to_note', {...write(),note_id:id,text:line}); await verify(id,2);
  const update = async (arg: object) => api(writer,'update_note',{...write(),note_id:id,version:(await get(id)).version,...arg});
  await update({insert_text:{anchor:'Anchor',text:line}}); await verify(id,3);
  await update({replace_body:line+'\nReplace me\nReplace literal'}); await verify(id,1);
  await update({replace_text:{from:'Replace literal',to:line,format:'plain'}}); await verify(id,1);
  await update({replace_text:{from:'Replace me',to:line,format:'orbit'}}); await verify(id,2);
  const task = await api(writer,'add_task',{...write(),note_id:id,text:'Take '+line,due:'2028-03-02',priority:'high'}); await verify(id,3);
  await api(writer,'update_task',{...write(),note_id:id,version:(await get(id)).version,task_id:task.task_id,text:'Return '+line});
  await verify(id,3);
  const updated = (await get(id)).tasks.find((t:any) => t.id===task.task_id);
  assert.equal(updated.due,'2028-03-02');
  assert.equal(updated.priority,'high');
});

test('reference review: canonical date anchors, literal escapes, and native private links never reveal targets to AI', { skip: !emulators }, async () => {
  const user = await account();
  const writer = (await manage(user.idToken, '/connections', { name: 'Review fixture', scope: 'write' }, 201)).token;
  const get = (id: string) => api(writer, 'get_note', { note_id: id });
  const objects = db.collection('users').doc(user.localId).collection('objects');
  const raw = async (id: string) => JSON.parse((await objects.doc(id).get()).data()!.json);
  const privateId = (await api(writer,'create_note',{...write(),title:'SENSITIVE title',text:'SENSITIVE body'})).note_id;
  await objects.doc(privateId).update({json:JSON.stringify({...await raw(privateId),private:true})});
  const note = (await api(writer,'create_note',{...write(),title:'Review source',text:'交租 @2028-02-29 #{fee}\nReplace\nLiteral\n\n| 日期 | 項目 |\n| --- | --- |\n| empty | other |'})).note_id;
  const update = async (arg: object) => api(writer,'update_note',{...write(),note_id:note,version:(await get(note)).version,...arg});
  let view = await get(note);
  const anchor = view.text.split('\n')[0];
  assert.equal(anchor,'交租 @2028-02-29 #{fee}');
  assert.equal(view.blocks[0].text,anchor);
  const rpc = await connectMcp(writer);
  try {
    const inserted = await rpc.callTool({name:'update_note',arguments:{...write(),note_id:note,version:view.version,insert_text:{anchor,text:'Receipt'}}});
    assert.ok(!inserted.isError,JSON.stringify(inserted));
  } finally { await rpc.close(); }
  assert.match((await get(note)).text,/交租 @2028-02-29 #\{fee\}\nReceipt/);
  await update({delete_block:{anchor}});
  assert.doesNotMatch((await get(note)).text,/交租/);
  const escaped = String.raw`\#支出 \@2028-02-29 \[[`+privateId+']]';
  const literal = '#支出 @2028-02-29 [['+privateId+']]';
  await update({replace_text:{from:'Replace',to:escaped,format:'orbit'}});
  await update({replace_text:{from:'Literal',to:escaped,format:'plain'}});
  await update({set_table_cell:{table:1,row:2,column:1,text:escaped,format:'orbit'}});
  const task = await api(writer,'add_task',{...write(),note_id:note,text:escaped,due:'2028-03-02',priority:'high'});
  let taskView=(await get(note)).tasks.find((t:any)=>t.id===task.task_id);
  assert.equal(taskView.text,literal);
  await api(writer,'update_task',{...write(),note_id:note,version:(await get(note)).version,task_id:task.task_id,text:escaped});
  taskView=(await get(note)).tasks.find((t:any)=>t.id===task.task_id);
  assert.equal(taskView.text,literal);
  const walk = (n:any): any[] => [n,...(n.content??[]).flatMap(walk)];
  let nodes=walk((await raw(note)).content);
  const paragraphs = nodes.filter(n=>n.type==='paragraph').map(n=>(n.content??[]).map((c:any)=>c.text??'').join(''));
  assert.equal(paragraphs.filter(t=>t===literal).length,3);
  assert.ok(nodes.some(n=>n.text===escaped));
  assert.equal(nodes.filter(n=>['tag','dateRef','objectLink'].includes(n.type)).length,0);
  // Simulate the signed-in owner's existing native link capability, not AI writes or actual notes.
  const ownerSource = (await api(writer,'create_note',{...write(),title:'Owner link fixture',text:'- [ ] Owner task'})).note_id;
  const stored=await raw(ownerSource);
  stored.content.content[0].content[0].content[0].content.push({type:'text',text:' '},{type:'objectLink',attrs:{id:privateId,display:'inline'}});
  await objects.doc(ownerSource).update({json:JSON.stringify(stored)});
  const read=await get(ownerSource);
  assert.match(read.text,/\[Unavailable note\]/);
  assert.deepEqual(read.links,[]);
  assert.ok(!JSON.stringify(read).includes(privateId));
  assert.ok(!JSON.stringify(read).includes('SENSITIVE'));
  const tasks = (await api(writer,'list_tasks',{})).tasks.filter((t:any)=>t.note_id===ownerSource);
  assert.ok(tasks.length);
  assert.ok(!JSON.stringify(tasks).includes(privateId));
  assert.ok(JSON.stringify(await raw(ownerSource)).includes(privateId),'owner stored native link is intact');
});


test('Gemini DCR permits only the exact configured six official callbacks for the same integration', { skip: !emulators }, async () => {
  const reg = { client_name: 'Untrusted display name', token_endpoint_auth_method: 'none' };
  const register = (urls: string[], status: number) => request('POST', '/register', undefined, {...reg, redirect_uris: urls}, status);
  // All six in arbitrary order are persisted as exact URLs, not wildcards.
  const exact = [...geminiCallbacks].reverse();
  const accepted = (await register(exact, 201)).body;
  assert.deepEqual(accepted.redirect_uris, exact);
  assert.deepEqual((await db.collection('orbitAiClients').doc(accepted.client_id).get()).data()!.redirect_uris, exact);
  // <=5 remains unchanged: a single existing callback, arbitrary registered mix, five Gemini callbacks.
  await register([callback], 201);
  await register([chatgptCallback],201);
  await register([withQuery],201);
  await register(geminiCallbacks.slice(0,5),201);
  await register([callback,chatgptCallback,...geminiCallbacks.slice(0,3)],201);
  const n = (await db.collection('orbitAiClients').count().get()).data().count;
  // In addition to malformed/unlisted callbacks, the mixed, duplicate and spoof-host examples
  // are individually configured, testing the six-callback shape restriction beyond allowlisting.
  // Exact query callbacks still work for ordinary clients, but not the six-element exception.
  // The application configuration itself prohibits fragments.
  for (const urls of [
    secondGeminiCallbacks, // correct shape but sixth value not configured
    geminiCallbacks.map((url,i)=>i===0?secondGeminiCallbacks[0]:url),
    geminiCallbacks.map((url,i)=>i===0?geminiCallbacks[1]:url),
    geminiCallbacks.map((url,i)=>i===0?chatgptCallback:url),
    geminiCallbacks.map((url,i)=>i===0?spoofCallback:url),
    geminiCallbacks.map((url,i)=>i===0?withQuery:url),
    geminiCallbacks.map((url,i)=>i===0?withFragment:url),
    [...geminiCallbacks,chatgptCallback],
    [],
    ['https://not-authorized.example/callback'],
  ]) {
    const fail = await register(urls,400);
    assert.equal(fail.body.error,'invalid_client_metadata');
  }
  assert.equal((await db.collection('orbitAiClients').count().get()).data().count,n,'invalid requests create no client records');
  // Registration does not grant authorization, widen scopes or make unregistered callbacks valid.
  const bad = await request('GET','/authorize?' + new URLSearchParams({
    response_type:'code', client_id:accepted.client_id, redirect_uri:chatgptCallback,
    code_challenge:randomBytes(32).toString('base64url'),code_challenge_method:'S256',
    resource:base+'/mcp',scope:'orbit:read'
  }),undefined,undefined,400);
  assert.ok(bad.body.error);
});

test('legacy replace_text payload without format creates native chips, preserves marks and refuses private targets', { skip: !emulators }, async () => {
  const user=await account();
  const token=(await manage(user.idToken,'/connections',{name:'Legacy replace',scope:'write'},201)).token;
  const reader=(await manage(user.idToken,'/connections',{name:'Legacy read-only',scope:'read'},201)).token;
  const objects=db.collection('users').doc(user.localId).collection('objects');
  const stored=async(id:string)=>JSON.parse((await objects.doc(id).get()).data()!.json);
  const create=async(title:string,text?:string)=>(await api(token,'create_note',{...write(),title,...(text?{text}:{})})).note_id;
  const target=await create('Current project title');
  const priv=await create('Hidden target');
  await objects.doc(priv).update({json:JSON.stringify({...await stored(priv),private:true})});
  const trash=await create('Deleted target');
  await api(token,'trash_note',{...write(),note_id:trash,version:(await api(token,'get_note',{note_id:trash})).version});
  const line='[['+target+'|Old alias]] #支出 @2028-02-29';
  const note=await create('Source','**Replace this**\nLeave literal\nOrdinary\nInvalid\nEscaped\n```txt\nCode placeholder\n```\n[Linked placeholder](https://example.org)');
  const get=()=>api(token,'get_note',{note_id:note});
  const update=async(from:string,to:string,format?:string)=>api(token,'update_note',{...write(),note_id:note,version:(await get()).version,replace_text:{from,to,...(format?{format}:{})}});
  await api(reader,'update_note',{...write(),note_id:note,version:(await get()).version,replace_text:{from:'Replace this',to:line}},403);
  await update('Replace this',line); // exact older connector payload, no format key
  const first=(await stored(note)).content.content[0].content;
  assert.deepEqual(first.filter((n:any)=>n.type!=='text').map((n:any)=>n.type),['objectLink','tag','dateRef']);
  assert.equal(first[0].attrs.id,target);
  assert.ok(first.every((n:any)=>n.marks?.some((m:any)=>m.type==='bold')),'native and text nodes keep the source marks');
  assert.deepEqual((await get()).tags,['支出']);
  await update('Leave literal',line,'plain');
  await update('Ordinary','literal **bold** _italic_');
  const invalid='[['+priv+']] [['+trash+']] [[missing]] #fff #123 @2028-02-30 https://host.example/#anchor';
  await update('Invalid',invalid);
  await update('Escaped',String.raw`\#支出 \@2028-02-29 \[[`+target+']]');
  await update('Code placeholder',line);
  await update('Linked placeholder',line);
  const doc=(await stored(note)).content;
  const plain=(node:any)=>(node.content??[]).map((n:any)=>n.text??'').join('');
  assert.equal(plain(doc.content[1]),line);
  assert.equal(plain(doc.content[2]),'literal **bold** _italic_');
  assert.equal(plain(doc.content[3]),invalid);
  assert.equal(plain(doc.content[4]),'#支出 @2028-02-29 [['+target+']]');
  assert.equal(plain(doc.content[5]),line);
  assert.equal(plain(doc.content[6]),line);
  assert.equal(doc.content[6].content[0].marks[0].attrs.href,'https://example.org');
  await api(token,'update_note',{...write(),note_id:note,version:(await get()).version,replace_text:{from:'[['+target+']] #支出 @2028-02-29',to:'x'}},409);
  assert.equal((await objects.doc('missing').get()).exists,false);
  // The exact Muse-style MCP legacy replace call is also exercised, not inferred from HTTP.
  await api(token,'append_to_note',{...write(),note_id:note,text:'MCP legacy line'});
  const rpc=await connectMcp(token);
  try {
    const call=await rpc.callTool({name:'update_note',arguments:{...write(),note_id:note,version:(await get()).version,replace_text:{from:'MCP legacy line',to:line}}});
    assert.ok(!call.isError,JSON.stringify(call));
    const saved=(await stored(note)).content.content.at(-1).content;
    assert.deepEqual(saved.filter((n:any)=>n.type!=='text').map((n:any)=>n.type),['objectLink','tag','dateRef']);
  } finally {await rpc.close();}
});

test('legacy MCP set_table_cell payload without format creates native chips only in the targeted cell', { skip: !emulators }, async () => {
  const user=await account();
  const token=(await manage(user.idToken,'/connections',{name:'Legacy table',scope:'write'},201)).token;
  const objects=db.collection('users').doc(user.localId).collection('objects');
  const target=(await api(token,'create_note',{...write(),title:'Table target'})).note_id;
  const note=(await api(token,'create_note',{...write(),title:'Table source',text:'| A | B | C | D |\n| --- | --- | --- | --- |\n| first | second | third | fourth |'})).note_id;
  const line='[['+target+']] #支出 @2028-02-29';
  const c=await connectMcp(token);
  const cell=async(column:number,text:string,format?:string)=>{
    const result=await c.callTool({name:'update_note',arguments:{...write(),note_id:note,version:(await api(token,'get_note',{note_id:note})).version,set_table_cell:{table:1,row:2,column,text,...(format?{format}:{})}}});
    assert.ok(!result.isError,JSON.stringify(result));
  };
  try {
    await cell(1,line); // old schema sends only row, column and text
    const raw=()=>objects.doc(note).get().then(s=>JSON.parse(s.data()!.json));
    const nodes=(await raw()).content.content[0].content[1].content[0].content[0].content;
    assert.deepEqual(nodes.filter((n:any)=>n.type!=='text').map((n:any)=>n.type),['objectLink','tag','dateRef']);
    assert.equal(nodes[0].attrs.id,target);
    await cell(2,line,'plain');
    await cell(3,'`'+line+'` #fff [[missing]]');
    await cell(4,'literal **bold**');
    const row=(await raw()).content.content[0].content[1].content;
    const plain=(node:any)=>(node.content[0].content??[]).map((n:any)=>n.text??'').join('');
    assert.equal(plain(row[1]),line);
    assert.equal(plain(row[2]),'`'+line+'` #fff [[missing]]');
    assert.equal(plain(row[3]),'literal **bold**');
    assert.deepEqual((await api(token,'get_note',{note_id:note})).tags,['支出']);
  } finally {await c.close();}
});


test('legacy receipts survive the default change without replay and new mode changes are rejected for the same ID', { skip: !emulators }, async () => {
  const user = await account();
  const token = (await manage(user.idToken, '/connections', { name:'Retry fixture',scope:'write' },201)).token;
  const {grants} = await manage(user.idToken,'/connections');
  const grantId = grants.find((g:any)=>g.name==='Retry fixture').id;
  const note = (await api(token, 'create_note', {...write(),title:'Old receipts',text:'Old line\nNext line\n| A |\n| --- |\n| old cell |'})).note_id;
  const get=()=>api(token,'get_note',{note_id:note});
  const changes=db.collection('orbitAiAccounts').doc(user.localId).collection('changes');
  const make=async(operation:any)=>({...write(),note_id:note,version:(await get()).version,...operation});
  // Seed the exact historical receipt hashes as v0.5.16 stored them (including implicit plain).
  for (const op of [{replace_text:{from:'Old line',to:'#支出'}},{set_table_cell:{table:1,row:2,column:1,text:'#支出'}}]) {
    const key = 'replace_text' in op?'replace_text':'set_table_cell';
    const legacy = await make(op);
    const wrapped = {...legacy,[key]:{...legacy[key],format:'plain'}};
    const receipt=await api(token,'update_note',wrapped);
    // Zod serialized objects in its own schema order, not caller insertion order.
    const normalized = {request_id:legacy.request_id,note_id:legacy.note_id,version:legacy.version,[key]:{...legacy[key],format:'plain'}};
    const oldHash=createHash('sha256').update(JSON.stringify(['update_note',normalized,grantId])).digest('hex');
    await changes.doc(legacy.request_id).update({request_hash:oldHash});
    const after=(await get()).version;
    const retry=await api(token,'update_note',legacy);
    assert.equal(retry.id,receipt.id);
    assert.equal((await get()).version,after,'no second write under the new reference default');
    assert.deepEqual((await get()).tags,[]);
  }
  const plain = await make({replace_text:{from:'Next line',to:'#支出',format:'plain'}});
  await api(token,'update_note',plain);
  const changedMode={...plain,replace_text:{from:'Next line',to:'#支出'}};
  await api(token,'update_note',changedMode,409);
  const reset=await make({replace_text:{from:'#支出',to:'Another line',occurrence:1,format:'plain'}});
  await api(token,'update_note',reset);
  const native=await make({replace_text:{from:'Another line',to:'#支出'}});
  const result=await api(token,'update_note',native);
  const sameMode={...native,replace_text:{...native.replace_text,format:'orbit'}};
  assert.equal((await api(token,'update_note',sameMode)).id,result.id);
  const mismatch={...native,replace_text:{...native.replace_text,format:'plain'}};
  await api(token,'update_note',mismatch,409);
});


test('read-back distinguishes literal wiki text from persisted native references and redacts inaccessible targets', { skip: !emulators }, async () => {
  const user=await account(), other=await account();
  const token=(await manage(user.idToken,'/connections',{name:'Verification fixture',scope:'write'},201)).token;
  const reader=(await manage(user.idToken,'/connections',{name:'Verification reader',scope:'read'},201)).token;
  const foreignToken=(await manage(other.idToken,'/connections',{name:'Foreign account',scope:'write'},201)).token;
  const objects=db.collection('users').doc(user.localId).collection('objects');
  const create=async(title:string)=>(await api(token,'create_note',{...write(),title})).note_id;
  const target=await create('Visible target'), hidden=await create('Private target'), trash=await create('Trashed target');
  const foreign=(await api(foreignToken,'create_note',{...write(),title:'Other account target'})).note_id;
  const raw=async(id:string)=>JSON.parse((await objects.doc(id).get()).data()!.json);
  await objects.doc(hidden).update({json:JSON.stringify({...await raw(hidden),private:true})});
  await api(token,'trash_note',{...write(),note_id:trash,version:(await api(token,'get_note',{note_id:trash})).version});
  const note=(await api(token,'create_note',{...write(),title:'Literal and native',text:'Replace only this\nLiteral duplicate'})).note_id;
  const get=()=>api(reader,'get_note',{note_id:note});
  const wiki='[['+target+']] #支出';
  const replace=async(from:string,to:string,format?:string,occurrence?:number)=>api(token,'update_note',{...write(),note_id:note,version:(await get()).version,replace_text:{from,to,...(format?{format}:{}),...(occurrence?{occurrence}:{})}});
  await replace('Replace only this',wiki,'plain');
  await replace('Literal duplicate',wiki,'plain');
  const before=await get();
  assert.deepEqual(before.links,[]);
  assert.deepEqual(before.tags,[]);
  assert.deepEqual(before.blocks.map((b:any)=>[b.links,b.tags]),[[[],[]],[[],[]]]);
  // Same visible text, but only one of the two identical literal occurrences is upgraded.
  await replace(wiki,wiki,undefined,1);
  const after=await get();
  assert.equal(after.text,before.text);
  assert.deepEqual(after.links,[target]);
  assert.deepEqual(after.tags,['支出']);
  assert.deepEqual(after.blocks.map((b:any)=>[b.links,b.tags]),[[[target],['支出']],[[],[]]]);
  // Duplicate native links deduplicate. A different spelling in text does not create a link.
  await api(token,'append_to_note',{...write(),note_id:note,text:wiki});
  assert.deepEqual((await get()).links,[target]);
  // Native stale/unavailable links can have originated in the signed-in owner's editor.
  // Construct these directly in the isolated fixture; never use real content.
  const saved=await raw(note);
  saved.content.content.push({type:'paragraph',content:[hidden,trash,foreign,'removed-missing-target'].flatMap(id=>[
    {type:'text',text:' '},{type:'objectLink',attrs:{id,display:'inline'}}
  ])});
  await objects.doc(note).update({json:JSON.stringify(saved)});
  const redacted=await get();
  assert.deepEqual(redacted.links,[target]);
  assert.deepEqual(redacted.blocks.at(-1).links,[]);
  assert.match(redacted.blocks.at(-1).text,/\[Unavailable note\]/);
  for(const id of [hidden,trash,foreign,'removed-missing-target']) assert.ok(!JSON.stringify(redacted).includes(id));
  const later=await api(reader,'get_note',{note_id:note,offset:1});
  assert.deepEqual(later.links,[target],'pagination still reports the actual note-level links');
});
