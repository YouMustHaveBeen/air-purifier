// Checks the sign-in gate in front of the app (worker/index.js) without Cloudflare or Telegram.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import w from '../worker/index.js';

const O = 'https://bc.example.dev';
const OWNER = '123456789';

function setup() {
  const sent = [];
  globalThis.fetch = async (u, o) => { sent.push([u, JSON.parse(o.body)]); return new Response('{"ok":true}'); };
  const env = { SIGN_SECRET: 's3cr3t', BOT_TOKEN: 'x', OWNER_ID: OWNER, BOT_USERNAME: 'b_bot', ASSETS: { fetch: async () => new Response('APP') } };
  return { sent, env };
}

const update = (hook, id) => new Request(O + '/tg-hook', {
  method: 'POST',
  headers: { 'x-telegram-bot-api-secret-token': hook },
  body: JSON.stringify({ message: { chat: { id, type: 'private' }, from: { id }, text: '/web' } }),
});

async function linkCode(env, sent) {
  await w.fetch(new Request(O + '/setup'), env);
  const hook = sent.find(([u]) => u.endsWith('/setWebhook'))[1].secret_token;
  await w.fetch(update(hook, Number(OWNER)), env);
  return { hook, code: sent.at(-1)[1].text.split('#')[1] };
}

test('without a session only the gate page is served', async () => {
  const { env } = setup();
  const r = await w.fetch(new Request(O + '/'), env);
  assert.equal(r.status, 401);
  assert.doesNotMatch(await r.text(), /APP/);
});

test('the bot gives a link only to the owner, and answers only with the right webhook secret', async () => {
  const { env, sent } = setup();
  const { hook } = await linkCode(env, sent);
  const before = sent.length;
  await w.fetch(update(hook, 1), env);
  assert.equal(sent.length, before + 1);
  assert.doesNotMatch(sent.at(-1)[1].text, /#/);
  assert.match(sent.at(-1)[1].text, /don't have access/);
  const bad = await w.fetch(new Request(O + '/tg-hook', { method: 'POST', body: '{}' }), env);
  assert.equal(bad.status, 403);
});

test('a link logs in from the same site only, and the session opens the app', async () => {
  const { env, sent } = setup();
  const { code } = await linkCode(env, sent);
  const body = JSON.stringify({ code });
  const cross = await w.fetch(new Request(O + '/api/login', { method: 'POST', headers: { origin: 'https://evil.example' }, body }), env);
  assert.equal(cross.status, 403);
  const ok = await w.fetch(new Request(O + '/api/login', { method: 'POST', headers: { origin: O }, body }), env);
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  const app = await w.fetch(new Request(O + '/', { headers: { cookie } }), env);
  assert.equal(await app.text(), 'APP');
  // A link code is not a session, and a session is not a link code.
  const asSession = await w.fetch(new Request(O + '/', { headers: { cookie: '__Host-bc_session=' + code } }), env);
  assert.equal(asSession.status, 401);
  const asLink = await w.fetch(new Request(O + '/api/login', { method: 'POST', headers: { origin: O }, body: JSON.stringify({ code: cookie.split('=')[1] }) }), env);
  assert.equal(asLink.status, 401);
});

test('nothing works until the secrets are set', async () => {
  const { env } = setup();
  delete env.SIGN_SECRET;
  assert.equal((await w.fetch(new Request(O + '/setup'), env)).status, 503);
  assert.equal((await w.fetch(new Request(O + '/'), env)).status, 401);
});

test('the AI endpoint needs a session, keeps the key in the worker and only returns an id that was sent', async () => {
  const { env, sent } = setup();
  const { code } = await linkCode(env, sent);
  const login = await w.fetch(new Request(O + '/api/login', { method: 'POST', headers: { origin: O }, body: JSON.stringify({ code }) }), env);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const lines = [{ id: 1, name: 'A', text: 'hello', reply: 0 }, { id: 2, name: 'B', text: 'hi', reply: 0 }];
  const ask = (headers, payload = { target: 2, lines }) => w.fetch(new Request(O + '/api/ai', { method: 'POST', headers, body: JSON.stringify(payload) }), env);
  assert.equal((await ask({ origin: O })).status, 401);
  assert.equal((await ask({ origin: O, cookie })).status, 503);
  env.GEMINI_KEY = 'k';
  assert.equal((await ask({ origin: 'https://evil.example', cookie })).status, 403);
  assert.equal((await ask({ origin: O, cookie }, { target: 1, lines })).status, 400);
  let seen;
  globalThis.fetch = async (u, o) => { seen = [u, o]; return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"answers_to":1}' }] } }] })); };
  const good = await ask({ origin: O, cookie });
  assert.deepEqual(await good.json(), { answer: 1 });
  assert.match(seen[0], /generativelanguage\.googleapis\.com/);
  assert.equal(seen[1].headers['x-goog-api-key'], 'k');
  globalThis.fetch = async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"answers_to":99}' }] } }] }));
  assert.deepEqual(await (await ask({ origin: O, cookie })).json(), { answer: null });
});

// ---------- Access list ----------

const msg = (hook, from, text) => new Request(O + '/tg-hook', {
  method: 'POST',
  headers: { 'x-telegram-bot-api-secret-token': hook },
  body: JSON.stringify({ message: { chat: { id: from.id, type: 'private' }, from, text } }),
});

test('the owner adds a username, the person gets the guide and a link on the first /web, removal closes the app at once', async () => {
  const { env, sent } = setup();
  env.STATS = kv();
  const { hook } = await linkCode(env, sent);
  const owner = { id: Number(OWNER), first_name: 'O' };
  const guest = { id: 555, first_name: 'Ann', last_name: 'B', username: 'Ann_B' };
  const last = () => sent.at(-1)[1].text;
  // Only the owner's commands change the list.
  await w.fetch(msg(hook, guest, '/allow @Ann_B'), env);
  assert.equal(env.STATS.m.get('access'), undefined);
  await w.fetch(msg(hook, owner, '/users'), env);
  assert.equal(last(), 'No one else has access.');
  await w.fetch(msg(hook, owner, '/allow @Ann_B'), env);
  assert.equal(last(), 'Added: @ann_b');
  await w.fetch(msg(hook, owner, '/users'), env);
  assert.equal(last(), 'People with access:\n@ann_b');
  // Someone else with no username in the list gets no link.
  await w.fetch(msg(hook, { id: 777, first_name: 'X', username: 'other' }, '/web'), env);
  assert.match(last(), /don't have access/);
  // First /web: the guide, then the link; the id is tied to the username.
  const n = sent.length;
  await w.fetch(msg(hook, guest, '/web'), env);
  const texts = sent.slice(n).map(([u, b]) => [u.split('/').pop(), b.text]);
  assert.equal(texts.filter(([m]) => m === 'sendMessage').length, 2);
  assert.match(texts.find(([m]) => m === 'sendMessage')[1], /как войти/);
  assert.ok(sent.slice(n).some(([u, b]) => u.endsWith('/setMyCommands') && b.scope.chat_id === 555));
  const code = last().split('#')[1];
  const login = await w.fetch(new Request(O + '/api/login', { method: 'POST', headers: { origin: O }, body: JSON.stringify({ code }) }), env);
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal(await (await w.fetch(new Request(O + '/', { headers: { cookie } }), env)).text(), 'APP');
  assert.deepEqual(await (await w.fetch(new Request(O + '/api/me', { headers: { cookie } }), env)).json(), { owner: false });
  // A second /web: only the link; a changed username still works, because the id is tied.
  const n2 = sent.length;
  await w.fetch(msg(hook, { ...guest, username: 'ann_new' }, '/web'), env);
  assert.equal(sent.slice(n2).filter(([u]) => u.endsWith('/sendMessage')).length, 1);
  assert.match(last(), /#/);
  await w.fetch(msg(hook, owner, '/users'), env);
  assert.equal(last(), 'People with access:\nAnn B (@ann_new)');
  // Removal: the session stops working at once, and a link made before does not sign in.
  const code2 = sent.findLast(([, b]) => /#/.test(b.text || ''))[1].text.split('#')[1];
  await w.fetch(msg(hook, owner, '/remove @nobody'), env);
  assert.equal(last(), 'Not in the list.');
  await w.fetch(msg(hook, owner, '/remove @ann_new'), env);
  assert.equal(last(), 'Removed: Ann B (@ann_new)');
  assert.ok(sent.some(([u, b]) => u.endsWith('/deleteMyCommands') && b.scope.chat_id === 555));
  assert.equal(env.STATS.m.get('access:555'), undefined);
  assert.equal((await w.fetch(new Request(O + '/', { headers: { cookie } }), env)).status, 401);
  assert.equal((await w.fetch(new Request(O + '/api/login', { method: 'POST', headers: { origin: O }, body: JSON.stringify({ code: code2 }) }), env)).status, 401);
});

test('strangers: /start gets no answer, /web gets the no-access text; a malformed /allow changes nothing and gets no answer', async () => {
  const { env, sent } = setup();
  env.STATS = kv();
  const { hook } = await linkCode(env, sent);
  const n = sent.length;
  await w.fetch(msg(hook, { id: 777, first_name: 'X', username: 'xx_x' }, '/start'), env);
  assert.equal(sent.length, n);
  await w.fetch(msg(hook, { id: Number(OWNER), first_name: 'O' }, '/allow @a-b!'), env);
  assert.equal(sent.length, n);
  assert.equal(env.STATS.m.get('access'), undefined);
});

test('a new username of a person who already signed in, added again, leaves one entry after their next /web', async () => {
  const { env, sent } = setup();
  env.STATS = kv();
  const { hook } = await linkCode(env, sent);
  const owner = { id: Number(OWNER), first_name: 'O' };
  await w.fetch(msg(hook, owner, '/allow @old_name'), env);
  await w.fetch(msg(hook, { id: 555, first_name: 'Ann', username: 'old_name' }, '/web'), env);
  await w.fetch(msg(hook, owner, '/allow @new_name'), env);
  assert.equal(JSON.parse(env.STATS.m.get('access')).users.length, 2);
  await w.fetch(msg(hook, { id: 555, first_name: 'Ann', username: 'new_name' }, '/web'), env);
  assert.deepEqual(JSON.parse(env.STATS.m.get('access')).users, [{ u: 'new_name', id: '555', name: 'Ann' }]);
  // A /web with nothing new does not write the list.
  const before = env.STATS.m.get('access');
  env.STATS.m.set('access', JSON.stringify({ users: [] }));
  await w.fetch(msg(hook, { id: 555, first_name: 'Ann', username: 'new_name' }, '/web'), env);
  assert.equal(env.STATS.m.get('access'), JSON.stringify({ users: [] }));
  env.STATS.m.set('access', before);
  await w.fetch(msg(hook, owner, '/remove @new_name'), env);
  assert.equal(sent.at(-1)[1].text, 'Removed: Ann (@new_name)');
  assert.equal(env.STATS.m.get('access:555'), undefined);
});

test('a listed person may start with /start; sign-in checks the person key; a username given up by one person can be given to another', async () => {
  const { env, sent } = setup();
  env.STATS = kv();
  const { hook } = await linkCode(env, sent);
  const owner = { id: Number(OWNER), first_name: 'O' };
  await w.fetch(msg(hook, owner, '/allow @bob_x'), env);
  const n = sent.length;
  await w.fetch(msg(hook, { id: 501, first_name: 'Bob', username: 'bob_x' }, '/start'), env);
  assert.match(sent[n + 1][1].text, /как войти/);
  assert.match(sent.at(-1)[1].text, /#/);
  // Sign-in checks the person key: in the list without it, no way in, and a later /web does not write it.
  const code = sent.at(-1)[1].text.split('#')[1];
  const login = () => w.fetch(new Request(O + '/api/login', { method: 'POST', headers: { origin: O }, body: JSON.stringify({ code }) }), env);
  assert.equal((await login()).status, 200);
  const key = env.STATS.m.get('access:501');
  env.STATS.m.delete('access:501');
  assert.equal((await login()).status, 401);
  await w.fetch(msg(hook, { id: 501, first_name: 'Bob', username: 'bob_x' }, '/web'), env);
  assert.equal(env.STATS.m.get('access:501'), undefined);
  env.STATS.m.set('access:501', key);
  // Bob moves to another username without telling the bot; the owner gives bob_x to someone else, who gets in.
  await w.fetch(msg(hook, owner, '/allow @bob_x'), env);
  await w.fetch(msg(hook, { id: 502, first_name: 'Rob', username: 'bob_x' }, '/web'), env);
  assert.ok(env.STATS.m.get('access:502'));
  // Both entries now say bob_x: /remove takes both and names both.
  await w.fetch(msg(hook, owner, '/remove @bob_x'), env);
  assert.equal(sent.at(-1)[1].text, 'Removed: Bob (@bob_x), Rob (@bob_x)');
  assert.equal(env.STATS.m.get('access:501'), undefined);
  assert.equal(env.STATS.m.get('access:502'), undefined);
});

test('a /web that reads the list from before a /remove does not let the removed person back in; a person without a username does not drop invites', async () => {
  const { env, sent } = setup();
  env.STATS = kv();
  const { hook } = await linkCode(env, sent);
  const owner = { id: Number(OWNER), first_name: 'O' };
  await w.fetch(msg(hook, owner, '/allow @alice'), env);
  await w.fetch(msg(hook, { id: 601, first_name: 'A', username: 'alice' }, '/web'), env);
  const stale = env.STATS.m.get('access');
  await w.fetch(msg(hook, owner, '/remove @alice'), env);
  env.STATS.m.set('access', stale); // the read copy from before the removal
  await w.fetch(msg(hook, { id: 601, first_name: 'A', username: 'alice' }, '/web'), env);
  assert.equal(env.STATS.m.get('access:601'), undefined);
  // Locked out that way, the person gets back in when the owner adds the username again.
  await w.fetch(msg(hook, owner, '/allow @alice'), env);
  await w.fetch(msg(hook, { id: 601, first_name: 'A', username: 'alice' }, '/web'), env);
  assert.ok(env.STATS.m.get('access:601'));
  assert.equal(JSON.parse(env.STATS.m.get('access')).users.length, 1);
  // A first /web that read the list from before a /remove ties the person again, but they are in /users and /remove takes the key.
  await w.fetch(msg(hook, owner, '/remove @alice'), env);
  await w.fetch(msg(hook, owner, '/allow @dave'), env);
  const staleInvite = env.STATS.m.get('access');
  await w.fetch(msg(hook, owner, '/remove @dave'), env);
  env.STATS.m.set('access', staleInvite);
  await w.fetch(msg(hook, { id: 603, first_name: 'D', username: 'dave' }, '/web'), env);
  await w.fetch(msg(hook, owner, '/users'), env);
  assert.match(sent.at(-1)[1].text, /D \(@dave\)/);
  await w.fetch(msg(hook, owner, '/remove @dave'), env);
  assert.equal(env.STATS.m.get('access:603'), undefined);
  // A leaves the username, Bob takes it and is invited; A's /web without a username keeps Bob's invite.
  await w.fetch(msg(hook, owner, '/remove @alice'), env);
  await w.fetch(msg(hook, owner, '/allow @carol'), env);
  await w.fetch(msg(hook, { id: 602, first_name: 'C', username: 'carol' }, '/web'), env);
  await w.fetch(msg(hook, owner, '/allow @carol'), env);
  await w.fetch(msg(hook, { id: 602, first_name: 'C' }, '/web'), env);
  assert.equal(JSON.parse(env.STATS.m.get('access')).users.filter((y) => !y.id && y.u === 'carol').length, 1);
});

test('a bare /allow or /remove from the menu asks for the username; the answer is a reply to that question', async () => {
  const { env, sent } = setup();
  env.STATS = kv();
  const { hook } = await linkCode(env, sent);
  let nextId = 100;
  globalThis.fetch = async (u, o) => { const b = JSON.parse(o.body); sent.push([u, b]); return new Response(JSON.stringify({ ok: true, result: { message_id: ++nextId } })); };
  const owner = { id: Number(OWNER), first_name: 'O' };
  const reply = (text, to) => new Request(O + '/tg-hook', {
    method: 'POST',
    headers: { 'x-telegram-bot-api-secret-token': hook },
    body: JSON.stringify({ message: { chat: { id: owner.id, type: 'private' }, from: owner, text, reply_to_message: { message_id: to } } }),
  });
  await w.fetch(msg(hook, owner, '/allow'), env);
  assert.equal(sent.at(-1)[1].text, 'Send the username, for example @username');
  assert.deepEqual(sent.at(-1)[1].reply_markup, { force_reply: true });
  const q = nextId;
  // Not a username: no answer, and the question is used up.
  const n = sent.length;
  await w.fetch(reply('who knows', q), env);
  assert.equal(sent.length, n);
  assert.equal(env.STATS.m.has(`ask:${q}`), false);
  await w.fetch(reply('@Ann_B', q), env);
  assert.equal(sent.length, n);
  assert.equal(env.STATS.m.get('access'), undefined);
  // A fresh question, answered: added.
  await w.fetch(msg(hook, owner, '/allow'), env);
  await w.fetch(reply('@Ann_B', nextId), env);
  assert.equal(sent.at(-1)[1].text, 'Added: @ann_b');
  // /remove the same way; a reply to an unknown message is not taken.
  await w.fetch(msg(hook, owner, '/remove'), env);
  const r = nextId;
  const m2 = sent.length;
  await w.fetch(reply('ann_b', 5), env);
  assert.equal(sent.length, m2);
  await w.fetch(reply('ann_b', r), env);
  assert.equal(sent.at(-1)[1].text, 'Removed: @ann_b');
  // Another command sent as a reply to the question ends the wait.
  await w.fetch(msg(hook, owner, '/allow'), env);
  const q2 = nextId;
  await w.fetch(reply('/users', q2), env);
  assert.equal(env.STATS.m.has(`ask:${q2}`), false);
  // Someone else cannot answer the owner's question.
  await w.fetch(msg(hook, owner, '/allow'), env);
  const q3 = nextId;
  await w.fetch(new Request(O + '/tg-hook', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': hook }, body: JSON.stringify({ message: { chat: { id: 9, type: 'private' }, from: { id: 9 }, text: 'eve_x', reply_to_message: { message_id: q3 } } }) }), env);
  assert.equal(env.STATS.m.get('access'), JSON.stringify({ users: [] }));
});

test('the old owner cookie still opens the app; tokens of other kinds do not', async () => {
  const { env } = setup();
  env.STATS = kv();
  const { createHmac } = await import('node:crypto');
  const sign = (body) => createHmac('sha256', env.SIGN_SECRET).update(body).digest('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const old = `__Host-bc_session=session.${exp}.${sign(`session.${exp}`)}`;
  assert.equal(await (await w.fetch(new Request(O + '/', { headers: { cookie: old } }), env)).text(), 'APP');
  assert.deepEqual(await (await w.fetch(new Request(O + '/api/me', { headers: { cookie: old } }), env)).json(), { owner: true });
  // A link code or a token of another kind of the owner is not an app session; an app session is not a link code.
  const user = (kind) => { const b = `${kind}.${OWNER}.0.${exp}`; return `${b}.${sign(b)}`; };
  for (const kind of ['ulink', 'ssess', 'slink']) {
    assert.equal((await w.fetch(new Request(O + '/', { headers: { cookie: `__Host-bc_session=${user(kind)}` } }), env)).status, 401);
  }
  assert.equal((await w.fetch(new Request(O + '/api/login', { method: 'POST', headers: { origin: O }, body: JSON.stringify({ code: user('usess') }) }), env)).status, 401);
  assert.equal((await w.fetch(new Request(O + '/', { headers: { cookie: `__Host-bc_session=${user('usess')}` } }), env)).status, 200);
});

test('the sign-in page takes a pasted link; the owner is the owner in /api/me', async () => {
  const { env, sent } = setup();
  const gatePage = await (await w.fetch(new Request(O + '/'), env)).text();
  assert.match(gatePage, /paste the link/);
  assert.match(gatePage, /src="\/gate\.js"/);
  assert.equal((await w.fetch(new Request(O + '/gate.js'), env)).status, 200);
  const { code } = await linkCode(env, sent);
  const ok = await w.fetch(new Request(O + '/api/login', { method: 'POST', headers: { origin: O }, body: JSON.stringify({ code }) }), env);
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.deepEqual(await (await w.fetch(new Request(O + '/api/me', { headers: { cookie } }), env)).json(), { owner: true });
  assert.equal((await w.fetch(new Request(O + '/api/me'), env)).status, 401);
});

function kv() {
  const m = new Map();
  return { get: async (k, t) => (m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); }, m };
}
