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
  server.on('request', createApp({ db, auth: getAuth(firebase), serviceUrl: base, appUrl, redirectUris: [callback], local: true }));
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

test('Types, fields and collections: AI apps see projects and organise notes', { skip: !emulators }, async () => {
  const user = await account();
  const writer = (await manage(user.idToken, '/connections', { name: 'Claude', scope: 'write' }, 201)).token;
  const reader = (await manage(user.idToken, '/connections', { name: 'Reader', scope: 'read' }, 201)).token;
  const types = db.collection('users').doc(user.localId).collection('types');
  const now = Date.now();
  const project = {
    id: 'project', name: 'Project', icon: '🚀', color: '#6d5efc', order: 3, builtin: true, defaultTemplate: null,
    properties: [
      { key: 'status', name: 'Status', kind: 'select', options: ['Idea', 'Active', 'Paused', 'Done'] },
      { key: 'due', name: 'Due', kind: 'date' },
    ],
  };
  const meeting = {
    id: 'meeting', name: 'Meeting', icon: '🗓️', color: '#d9546e', order: 6, builtin: true, defaultTemplate: null,
    properties: [{ key: 'project', name: 'Project', kind: 'relation', targetTypeId: 'project', multi: false }],
  };
  await types.doc('project').set({ json: JSON.stringify(project), updatedAt: now, deleted: false });
  await types.doc('meeting').set({ json: JSON.stringify(meeting), updatedAt: now, deleted: false });

  const listed = await api(reader, 'list_types', {});
  const ids = listed.types.map((t: { id: string }) => t.id);
  assert.ok(ids.includes('page') && ids.includes('project') && ids.includes('meeting'));
  assert.deepEqual(listed.types.find((t: { id: string }) => t.id === 'project').fields[0], { key: 'status', name: 'Status', kind: 'select', options: ['Idea', 'Active', 'Paused', 'Done'] });

  // Turn a page into a project and fill in its fields.
  const page = await api(writer, 'create_note', { ...write(), title: '外送', space: 'me' });
  let note = await api(reader, 'get_note', { note_id: page.note_id });
  await api(writer, 'set_note_fields', { ...write(), note_id: page.note_id, version: note.version, type_id: 'project', fields: { status: 'someday' } }, 400);
  await api(writer, 'set_note_fields', { ...write(), note_id: page.note_id, version: note.version, type_id: 'project', fields: { colour: 'red' } }, 400);
  const typed = await api(writer, 'set_note_fields', { ...write(), note_id: page.note_id, version: note.version, type_id: 'project', fields: { status: 'active', due: '2026-12-31' } });
  note = await api(reader, 'get_note', { note_id: page.note_id });
  assert.equal(note.type_id, 'project');
  assert.deepEqual(note.fields, { status: 'Active', due: '2026-12-31' });

  // A meeting points at the project; search finds what belongs to it.
  const meet = await api(writer, 'create_note', { ...write(), title: 'Weekly review', type_id: 'meeting', space: 'me' });
  const meetNote = await api(reader, 'get_note', { note_id: meet.note_id });
  await api(writer, 'set_note_fields', { ...write(), note_id: meet.note_id, version: meetNote.version, fields: { project: meet.note_id } }, 400);
  await api(writer, 'set_note_fields', { ...write(), note_id: meet.note_id, version: meetNote.version, fields: { project: 'missing-note' } }, 404);
  await api(writer, 'set_note_fields', { ...write(), note_id: meet.note_id, version: meetNote.version, fields: { project: page.note_id } });
  const belongs = await api(reader, 'search_notes', { linked_to: page.note_id });
  assert.deepEqual(belongs.notes.map((n: { id: string }) => n.id), [meet.note_id]);

  // Collections: created by name, reused, searched and left again.
  const workbench = await api(writer, 'create_note', { ...write(), title: '外送工作台', space: 'me' });
  let bench = await api(reader, 'get_note', { note_id: workbench.note_id });
  await api(writer, 'set_note_fields', { ...write(), note_id: workbench.note_id, version: bench.version, add_to_collections: ['外送'] });
  const col = (await api(reader, 'list_types', {})).types.find((t: { id: string }) => t.id === 'page').collections;
  assert.equal(col.length, 1);
  assert.equal(col[0].name, '外送');
  bench = await api(reader, 'get_note', { note_id: workbench.note_id });
  assert.deepEqual(bench.collection_ids, [col[0].id]);
  const other = await api(writer, 'create_note', { ...write(), title: '外送筆記', space: 'me' });
  const otherNote = await api(reader, 'get_note', { note_id: other.note_id });
  await api(writer, 'set_note_fields', { ...write(), note_id: other.note_id, version: otherNote.version, add_to_collections: [col[0].id] });
  assert.equal((await api(reader, 'list_types', {})).types.find((t: { id: string }) => t.id === 'page').collections.length, 1);
  const inCollection = await api(reader, 'search_notes', { collection_id: col[0].id });
  assert.deepEqual(inCollection.notes.map((n: { id: string }) => n.id).sort(), [workbench.note_id, other.note_id].sort());
  await api(writer, 'set_note_fields', { ...write(), note_id: workbench.note_id, version: bench.version, remove_from_collections: ['外送'] });
  assert.deepEqual((await api(reader, 'get_note', { note_id: workbench.note_id })).collection_ids, []);

  // Undo puts the page back.
  await api(writer, 'undo_change', { ...write(), change_id: typed.id });
  assert.equal((await api(reader, 'get_note', { note_id: page.note_id })).type_id, 'page');
  await api(writer, 'set_note_fields', { ...write(), note_id: 'daily-2026-12-01', version: 'x', type_id: 'page' }, 404);
});

test('Private notes are hidden from AI apps but not from the owner', { skip: !emulators }, async () => {
  const user = await account();
  const writer = (await manage(user.idToken, '/connections', { name: 'Claude', scope: 'write' }, 201)).token;
  const objects = db.collection('users').doc(user.localId).collection('objects');
  const open = await api(writer, 'create_note', { ...write(), title: 'Shopping list', text: '- [ ] 買牛奶 secret-word', space: 'me' });
  const diary = await api(writer, 'create_note', { ...write(), title: 'Diary', text: '- [ ] 私人 secret-word', space: 'me' });
  const day = await api(writer, 'append_daily_note', { ...write(), date: '2026-12-01', text: 'today secret-word' });
  // The user marks the diary and the day private in Orbit.
  for (const id of [diary.note_id, day.note_id]) {
    const record = (await objects.doc(id).get()).data()!;
    const obj = JSON.parse(record.json);
    const updatedAt = obj.updatedAt + 1;
    await objects.doc(id).set({ json: JSON.stringify({ ...obj, aiHidden: true, updatedAt }), updatedAt, deleted: false });
  }

  const found = await api(writer, 'search_notes', { query: 'secret-word' });
  assert.deepEqual(found.notes.map((n: { id: string }) => n.id), [open.note_id]);
  const tasks = await api(writer, 'list_tasks', {});
  assert.deepEqual(tasks.tasks.map((t: { text: string }) => t.text), ['買牛奶 secret-word']);
  const refused = await api(writer, 'get_note', { note_id: diary.note_id }, 403);
  assert.match(refused.error, /private/);
  await api(writer, 'append_to_note', { ...write(), note_id: diary.note_id, text: 'more' }, 403);
  await api(writer, 'append_daily_note', { ...write(), date: '2026-12-01', text: 'more' }, 403);
  await api(writer, 'log_ai_work', { ...write(), date: '2026-12-01', time: '10:00', title: 'Work', done: 'Did it', notes: [diary.note_id] }, 403);

  // Changes made before the note became private are no longer shown to AI apps.
  const aiChanges = await api(writer, 'list_changes', { limit: 50 });
  assert.ok(!aiChanges.changes.some((c: { note_id: string }) => c.note_id === diary.note_id));
  await api(writer, 'get_change', { change_id: diary.id }, 403);
  await api(writer, 'undo_change', { ...write(), change_id: diary.id }, 403);
  // The owner's change history still lists them.
  const ownerChanges = await manage(user.idToken, '/changes');
  assert.ok(ownerChanges.changes.some((c: { note_id: string }) => c.note_id === diary.note_id));
});
