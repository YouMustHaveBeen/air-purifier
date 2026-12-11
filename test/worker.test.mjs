// Checks the sign-in gate in front of the app (worker/index.js) without Cloudflare or Telegram.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import w from '../worker/index.js';
import { STATS_JS } from '../worker/stats-page.js';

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
  // Not the owner: no sending of Statistics.
  assert.equal((await w.fetch(new Request(O + '/api/stats-push', { method: 'POST', headers: { origin: O, cookie }, body: JSON.stringify({ data: statsFile }) }), env)).status, 401);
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
  // A link code or a Statistics session of the owner is not an app session; an app session is not a link code.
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

// ---------- Statistics page ----------

function kv() {
  const m = new Map();
  return { get: async (k, t) => (m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); }, m };
}
const statsFile = { v: 1, to: '2026-12-05', members: { 111: 'A', 222: 'B' }, days: { '2026-12-05': { t: 3, m: { 111: [2, 0], 222: [1, 1] } } }, alias: { 333: '444' } };
const statsMsg = (hook, id, text = '/stats') => new Request(O + '/tg-hook', {
  method: 'POST',
  headers: { 'x-telegram-bot-api-secret-token': hook },
  body: JSON.stringify({ message: { chat: { id, type: 'private' }, from: { id }, text } }),
});

test('/stats link works once, only for people in the file, and opens only the Statistics page', async () => {
  const { env, sent } = setup();
  env.STATS = kv();
  env.STATS.m.set('stats', JSON.stringify({ ...statsFile, hiddenBy: { 111: ['222'], 333: ['111'] } }));
  await w.fetch(new Request(O + '/setup'), env);
  const hook = sent.find(([u]) => u.endsWith('/setWebhook'))[1].secret_token;
  const cmds = sent.filter(([u]) => u.endsWith('/setMyCommands'));
  assert.equal(cmds[0][1].commands.length, 1);
  // A stranger gets nothing.
  const before = sent.length;
  await w.fetch(statsMsg(hook, 999), env);
  assert.equal(sent.length, before);
  // A member gets a link.
  await w.fetch(statsMsg(hook, 111), env);
  const code = sent.at(-1)[1].text.split('#')[1];
  const login = () => w.fetch(new Request(O + '/api/stats-login', { method: 'POST', headers: { origin: O }, body: JSON.stringify({ code }) }), env);
  const ok = await login();
  assert.equal(ok.status, 200);
  assert.equal((await login()).status, 401); // one time
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  const page = await w.fetch(new Request(O + '/stats', { headers: { cookie } }), env);
  assert.equal(page.status, 200);
  const data = await (await w.fetch(new Request(O + '/api/stats-data', { headers: { cookie } }), env)).json();
  assert.equal(data.me, '111');
  assert.deepEqual(data.hidden, ['222']); // everyone gets only his own hidden people
  assert.equal(data.rx, null); // no reactions sent yet
  // Reactions: each person is given his own cut (put on his messages per reactor, put by him per author).
  env.STATS.m.set('reactions', JSON.stringify({ lm: { 111: { 222: 2 }, 222: { 111: 4 }, 444: { 111: 3 } }, ml: { 111: { 222: 4 }, 222: { 111: 2 }, 444: { 111: 7 } }, co: { 111: { 222: 5 }, 444: { 222: 1 } }, liked: { 111: 9, 222: 8 } }));
  env.STATS.m.set('rposts', JSON.stringify({ chat: '555', posts: { 222: [[9, '2026-12-05', 4, 'x']] } }));
  const rx = (await (await w.fetch(new Request(O + '/api/stats-data', { headers: { cookie } }), env)).json()).rx;
  assert.deepEqual(rx.lm, { 222: 2 });
  assert.deepEqual(rx.ml, { 222: 4 });
  assert.deepEqual(rx.co, { 222: 5 }); // the people who liked the same messages as him
  assert.deepEqual(rx.liked, { 111: 9, 222: 8 }); // how many messages each person liked, the base of the shares
  assert.equal(rx.w, null); // tops 7-9 only once the weighted reactions are sent
  env.STATS.m.set('reactionsW', JSON.stringify({ lm: { 111: { 222: 0.5 } }, ml: { 111: { 222: 1.5 } }, co: { 111: { 222: 0.6 } }, liked: { 111: 3.2 }, auth: { 222: 2.1 }, authN: { 222: 4 } }));
  const rxw = (await (await w.fetch(new Request(O + '/api/stats-data', { headers: { cookie } }), env)).json()).rx.w;
  assert.deepEqual(rxw, { lm: { 222: 0.5 }, ml: { 222: 1.5 }, co: { 222: 0.6 }, liked: { 111: 3.2 }, auth: { 222: 2.1 }, authN: { 222: 4 } });
  // The admin posts and reacts as the chat: he sees all three tops of the chat's author id.
  await w.fetch(statsMsg(hook, 333), env);
  const codeA = sent.at(-1)[1].text.split('#')[1];
  const okA = await w.fetch(new Request(O + '/api/stats-login', { method: 'POST', headers: { origin: O }, body: JSON.stringify({ code: codeA }) }), env);
  const cookieA = okA.headers.get('set-cookie').split(';')[0];
  const rx2 = (await (await w.fetch(new Request(O + '/api/stats-data', { headers: { cookie: cookieA } }), env)).json()).rx;
  assert.deepEqual([rx2.lm, rx2.ml, rx2.co], [{ 111: 3 }, { 111: 7 }, { 222: 1 }]);
  // The most liked posts of a person, with the link to the chat.
  const posts = await (await w.fetch(new Request(O + '/api/stats-posts?a=222', { headers: { cookie } }), env)).json();
  assert.deepEqual(posts, { link: 'https://t.me/c/555/', posts: [[9, '2026-12-05', 4, 'x']], plain: [[9, '2026-12-05', 4, 'x']] });
  // Without plain (an older file) the posts with a photo or a video are left out by their kind.
  env.STATS.m.set('rposts', JSON.stringify({ chat: '555', posts: { 222: [[9, '2026-12-05', 4, '(фото)', 'photo'], [8, '2026-12-04', 3, 'y', '']] } }));
  assert.deepEqual((await (await w.fetch(new Request(O + '/api/stats-posts?a=222', { headers: { cookie } }), env)).json()).plain, [[8, '2026-12-04', 3, 'y', '']]);
  env.STATS.m.set('rposts', JSON.stringify({ chat: '555', posts: { 222: [[9, '2026-12-05', 4, 'x']] } }));
  assert.equal((await w.fetch(new Request(O + '/api/stats-posts?a=222'), env)).status, 401);
  // The page script sits in a template string, where a backslash would be lost: the post links check digits without one.
  assert.ok(STATS_JS.includes("/^[0-9]+$/.test(String(p[0]))") && !/\\[dws]/.test(STATS_JS));
  // Sad posts are shown only for a person who allowed it, himself too; the checkbox sets it only for the viewer.
  env.STATS.m.set('rposts', JSON.stringify({ chat: '555', posts: { 111: [[9, '2026-12-05', 4, 'x'], [7, '2026-12-03', 3, 'sad']] }, happy: { 111: [[9, '2026-12-05', 4, 'x']] } }));
  const mine = async () => (await (await w.fetch(new Request(O + '/api/stats-posts?a=111', { headers: { cookie } }), env)).json()).posts.map((p) => p[0]);
  assert.deepEqual(await mine(), [9]);
  assert.equal((await w.fetch(new Request(O + '/api/stats-sad-share', { method: 'POST', headers: { cookie }, body: '{"on":true}' }), env)).status, 401); // not from the page
  assert.deepEqual(await (await w.fetch(new Request(O + '/api/stats-sad-share', { method: 'POST', headers: { cookie, origin: O }, body: '{"on":true}' }), env)).json(), { on: true });
  assert.deepEqual(await mine(), [9, 7]);
  assert.equal((await (await w.fetch(new Request(O + '/api/stats-data', { headers: { cookie } }), env)).json()).sadShare, true);
  await w.fetch(new Request(O + '/api/stats-sad-share', { method: 'POST', headers: { cookie, origin: O }, body: '{"on":false}' }), env);
  assert.deepEqual(await mine(), [9]);
  env.STATS.m.set('rposts', JSON.stringify({ chat: '555', posts: { 222: [[9, '2026-12-05', 4, 'x']] } }));
  // A name of an object property is not a person.
  assert.deepEqual((await (await w.fetch(new Request(O + '/api/stats-posts?a=__proto__', { headers: { cookie } }), env)).json()).posts, []);
  // The Statistics session does not open the app.
  const app = await w.fetch(new Request(O + '/', { headers: { cookie } }), env);
  assert.equal(app.status, 401);
  // An alias sees the posts of the chat as his own.
  await w.fetch(statsMsg(hook, 333), env);
  const code2 = sent.at(-1)[1].text.split('#')[1];
  const ok2 = await w.fetch(new Request(O + '/api/stats-login', { method: 'POST', headers: { origin: O }, body: JSON.stringify({ code: code2 }) }), env);
  const d2 = await (await w.fetch(new Request(O + '/api/stats-data', { headers: { cookie: ok2.headers.get('set-cookie').split(';')[0] } }), env)).json();
  assert.equal(d2.me, '444');
});

test('only the owner session can send the counted days', async () => {
  const { env, sent } = setup();
  env.STATS = kv();
  const { code } = await linkCode(env, sent);
  const ok = await w.fetch(new Request(O + '/api/login', { method: 'POST', headers: { origin: O }, body: JSON.stringify({ code }) }), env);
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  const push = (c) => w.fetch(new Request(O + '/api/stats-push', { method: 'POST', headers: { origin: O, cookie: c }, body: JSON.stringify({ data: { ...statsFile, hidden: [222, '555'], channels: [999], usernames: { 111: 'ann_k', 222: 'bad name', x: 'nope' }, inChat: [111, '2159', 'x'] } }) }), env);
  assert.equal((await push('')).status, 401);
  assert.equal((await push(cookie)).status, 200);
  assert.equal(JSON.parse(env.STATS.m.get('stats')).members[111], 'A');
  // The hidden people are the owner's own list: it is kept under the owner and given only to him.
  assert.deepEqual(JSON.parse(env.STATS.m.get('stats')).hiddenBy[OWNER], ['222', '555']);
  // The channels that posted are kept (and joined with the earlier ones) for the page, which keeps them out of the tops.
  assert.deepEqual(JSON.parse(env.STATS.m.get('stats')).channels, ['999']);
  // The usernames for the links on the page: only well-formed ones are kept.
  assert.deepEqual(JSON.parse(env.STATS.m.get('stats')).usernames, { 111: 'ann_k' });
  // The people in the chat now: only numeric ids are kept.
  assert.deepEqual(JSON.parse(env.STATS.m.get('stats')).inChat, ['111', '2159']);
  // The author picker of the app: all-time messages per author, for any signed-in person, not for strangers.
  const ac = await (await w.fetch(new Request(O + '/api/author-counts', { headers: { cookie } }), env)).json();
  assert.deepEqual(ac.counts, { 111: 2, 222: 1 });
  assert.deepEqual(ac.inChat, ['111', '2159']);
  assert.equal((await w.fetch(new Request(O + '/api/author-counts'), env)).status, 401);
  // The reactions: only the owner sends them.
  const rpush = (c) => w.fetch(new Request(O + '/api/stats-reactions-push', { method: 'POST', headers: { origin: O, cookie: c }, body: JSON.stringify({ data: { chat: '555', lm: { 111: { 222: 2 } }, ml: { 222: { 111: 2 } }, co: {}, names: { 777: 'Ex Member', x: 'bad', 778: 5 }, posts: { 111: [[9, '2026-12-05', 2, 'x']] } } }) }), env);
  assert.equal((await rpush('')).status, 401);
  assert.equal((await rpush(cookie)).status, 200);
  assert.deepEqual(JSON.parse(env.STATS.m.get('reactions')).lm[111], { 222: 2 });
  // Names of people who reacted (also of those who have left): only numeric ids and strings are kept.
  assert.deepEqual(JSON.parse(env.STATS.m.get('reactions')).names, { 777: 'Ex Member' });
  assert.deepEqual(JSON.parse(env.STATS.m.get('rposts')), { chat: '555', posts: { 111: [[9, '2026-12-05', 2, 'x']] }, plain: null, happy: null, happyPlain: null });
  // The weighted reactions (tops 7-9): only the owner sends them, all six parts are needed.
  const wpush = (c, data) => w.fetch(new Request(O + '/api/stats-reactions-push-w', { method: 'POST', headers: { origin: O, cookie: c }, body: JSON.stringify({ data }) }), env);
  const wd = { lm: { 111: { 222: 0.5 } }, ml: {}, co: {}, liked: {}, auth: {}, authN: {} };
  assert.equal((await wpush('', wd)).status, 401);
  assert.equal((await wpush(cookie, { lm: {} })).status, 400);
  assert.equal((await wpush(cookie, wd)).status, 200);
  assert.deepEqual(JSON.parse(env.STATS.m.get('reactionsW')), wd);
});

test('recommendations: Gemini and the push are the owner\'s only, a viewer gets the lists only for people of his own top', async () => {
  const { env, sent } = setup();
  env.STATS = kv();
  env.STATS.m.set('stats', JSON.stringify(statsFile));
  env.STATS.m.set('reactions', JSON.stringify({ lm: { 111: { 222: 2 } }, ml: { 111: { 222: 4, 444: 1 } }, co: {}, liked: {} }));
  const { code, hook } = await linkCode(env, sent);
  const ok = await w.fetch(new Request(O + '/api/login', { method: 'POST', headers: { origin: O }, body: JSON.stringify({ code }) }), env);
  const owner = ok.headers.get('set-cookie').split(';')[0];
  const push = (cookie, data) => w.fetch(new Request(O + '/api/stats-recs-push', { method: 'POST', headers: { cookie, origin: O }, body: JSON.stringify({ data }) }), env);
  // The viewer's page.
  await w.fetch(statsMsg(hook, 111), env);
  const scode = sent.at(-1)[1].text.split('#')[1];
  const sok = await w.fetch(new Request(O + '/api/stats-login', { method: 'POST', headers: { origin: O }, body: JSON.stringify({ code: scode }) }), env);
  const viewer = sok.headers.get('set-cookie').split(';')[0];
  const ask = async (body, cookie = viewer) => w.fetch(new Request(O + '/api/stats-recs', { method: 'POST', headers: { cookie, origin: O }, body: JSON.stringify(body) }), env);
  assert.deepEqual(await (await ask({ kind: 'mine', ids: ['222'] })).json(), { done: false });
  assert.equal((await push(viewer, { done: true, people: {} })).status, 401);
  assert.equal((await push(owner, { done: true, people: { 222: [['book', 'A'], ['podcast', 'P'], ['book', 'x'.repeat(200)]], 444: [['music', 'M']], 555: [['film', 'F']], abc: [['book', 'Z']] } })).status, 200);
  assert.deepEqual(JSON.parse(env.STATS.m.get('recs')).people, { 222: [['book', 'A']], 444: [['music', 'M']], 555: [['film', 'F']] });
  // 555 is not in the viewer's top «Ваши реакции»: not counted.
  assert.deepEqual(await (await ask({ kind: 'mine', ids: ['222', '444', '555'] })).json(), { done: true, lists: { read: [['A', 1]], watch: [], listen: [['M', 1]] } });
  assert.deepEqual((await (await ask({ kind: 'onme', ids: ['444'] })).json()).lists.listen, []);
  assert.equal((await ask({ kind: 'all', ids: [] })).status, 400);
  assert.equal((await ask({ kind: 'mine', ids: Array(11).fill('222') })).status, 400);
  assert.equal((await w.fetch(new Request(O + '/api/stats-recs', { method: 'POST', headers: { cookie: viewer }, body: '{"kind":"mine","ids":[]}' }), env)).status, 401);
  // Gemini: only the owner; only ids of the sent lines and known kinds come back.
  const lines = [{ id: 5, who: 'p1', reply: 0, text: 'читайте 1984' }, { id: 6, who: 'p2', reply: 5, text: 'да' }];
  const ai = (cookie, body) => w.fetch(new Request(O + '/api/stats-recs-ai', { method: 'POST', headers: { cookie, origin: O }, body: JSON.stringify(body) }), env);
  env.GEMINI_KEY = 'k';
  assert.equal((await ai(viewer, { lines })).status, 401);
  assert.equal((await ai(owner, { lines: [{ id: 5, who: 'Name', reply: 0, text: 'x' }] })).status, 400);
  const found = [{ id: 5, kind: 'book', title: ' 1984 (Оруэлл) ' }, { id: 7, kind: 'book', title: 'B' }, { id: 6, kind: 'game', title: 'G' }];
  globalThis.fetch = async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ found }) }] } }] }));
  assert.deepEqual(await (await ai(owner, { lines })).json(), { found: [[5, 'book', '1984 (Оруэлл)']] });
});

test('recommendations: context lines go to Gemini marked, but their finds are not returned', async () => {
  const { env, sent } = setup();
  env.STATS = kv();
  env.GEMINI_KEY = 'k';
  const { code } = await linkCode(env, sent);
  const ok = await w.fetch(new Request(O + '/api/login', { method: 'POST', headers: { origin: O }, body: JSON.stringify({ code }) }), env);
  const owner = ok.headers.get('set-cookie').split(';')[0];
  const ai = (body) => w.fetch(new Request(O + '/api/stats-recs-ai', { method: 'POST', headers: { cookie: owner, origin: O }, body: JSON.stringify(body) }), env);
  const ctx = (id) => ({ id, who: 'p1', reply: 0, text: 'c', ctx: true });
  const asked = { id: 9, who: 'p2', reply: 3, text: 'смотрите Шерлок' };
  let prompt = '';
  globalThis.fetch = async (u, o) => { prompt = JSON.parse(o.body).contents[0].parts[0].text; return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ found: [{ id: 3, kind: 'book', title: 'C' }, { id: 9, kind: 'series', title: 'Шерлок' }] }) }] } }] })); };
  assert.deepEqual(await (await ai({ lines: [ctx(3), asked] })).json(), { found: [[9, 'series', 'Шерлок']] });
  assert.match(prompt, /\[3\] p1 \(context\): c/);
  // Only context, more than 15 context lines, or a wrong mark: refused.
  assert.equal((await ai({ lines: [ctx(3)] })).status, 400);
  assert.equal((await ai({ lines: [...Array.from({ length: 16 }, (_, i) => ctx(i + 1)), asked] })).status, 400);
  assert.equal((await ai({ lines: [{ ...asked, ctx: 'yes' }] })).status, 400);
});
