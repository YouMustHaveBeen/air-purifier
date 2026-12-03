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

test('the bot answers only the owner, and only with the right webhook secret', async () => {
  const { env, sent } = setup();
  const { hook } = await linkCode(env, sent);
  const before = sent.length;
  await w.fetch(update(hook, 1), env);
  assert.equal(sent.length, before);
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
