// Gate for Air purifier: the built app (with the API ID/hash inside) is served only to the owner.
// Login: send /web to the bot, open the 5-minute link, the device is remembered for 90 days.
// No database: the link code and the session cookie are signed with SIGN_SECRET.

const LINK_TTL = 5 * 60; // seconds
const SESSION_TTL = 90 * 24 * 60 * 60; // seconds
const COOKIE = '__Host-bc_session';

const T = {
  link: 'Ссылка для входа в Air purifier, действует 5 минут:',
  gate: 'Чтобы открыть Air purifier, напиши боту /web',
};

const enc = new TextEncoder();
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

// Constant-time comparison of two strings.
function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const now = () => Math.floor(Date.now() / 1000);

// Token: "<kind>.<expires>.<signature>"; kind keeps a link code from working as a session and back.
async function makeToken(env, kind, ttl) {
  const exp = now() + ttl;
  return `${kind}.${exp}.${await hmac(env.SIGN_SECRET, `${kind}.${exp}`)}`;
}

async function checkToken(env, token, kind) {
  if (!token || !env.SIGN_SECRET) return false;
  const [k, exp, sig] = token.split('.');
  if (k !== kind || !/^\d+$/.test(exp || '') || Number(exp) < now()) return false;
  return same(sig || '', await hmac(env.SIGN_SECRET, `${k}.${exp}`));
}

function readCookie(request) {
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === COOKIE) return rest.join('=');
  }
  return '';
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

function page(body, status = 200, script = false) {
  const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; ${script ? "script-src 'self'; connect-src 'self';" : ''} frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;
  const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Air purifier</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:Roboto,-apple-system,"Segoe UI",Arial,sans-serif;background:#f2f3f5;color:#222}
main{max-width:320px;padding:24px;text-align:center;font-size:16px;line-height:1.45}a{color:#3a90d8}</style></head><body><main>${body}</main>${script ? '<script src="/login.js"></script>' : ''}</body></html>`;
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp, ...SEC_HEADERS } });
}

function gate(env) {
  const bot = env.BOT_USERNAME ? `<p><a href="https://t.me/${esc(env.BOT_USERNAME)}">@${esc(env.BOT_USERNAME)}</a></p>` : '';
  return page(`<p>${esc(T.gate)}</p>${bot}`, 401);
}

// Runs on the /login page: sends the code from the link (after #, never in a URL sent to a server) and opens the app.
const LOGIN_JS = `(async () => {
  const code = location.hash.slice(1);
  history.replaceState(null, '', '/login');
  if (code) {
    const r = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) }).catch(() => null);
    if (r && r.ok) { location.replace('/'); return; }
  }
  location.replace('/gate');
})();`;

async function tg(env, method, payload) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return r.json();
}

const hookSecret = (env) => hmac(env.SIGN_SECRET, 'telegram-webhook');

async function onBotUpdate(request, env, origin) {
  const got = request.headers.get('x-telegram-bot-api-secret-token') || '';
  if (!same(got, await hookSecret(env))) return new Response('', { status: 403 });
  const u = await request.json().catch(() => null);
  const m = u?.message;
  // Only the owner gets a link; everyone else is ignored without an answer.
  if (m?.chat?.type === 'private' && String(m.from?.id) === String(env.OWNER_ID) && /^\/(web|start)\b/.test(m.text || '')) {
    const code = await makeToken(env, 'link', LINK_TTL);
    await tg(env, 'sendMessage', { chat_id: m.chat.id, text: `${T.link}\n${origin}/login#${code}`, link_preview_options: { is_disabled: true } });
  }
  return new Response('ok');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = url.origin;
    const path = url.pathname;
    const ready = env.SIGN_SECRET && env.BOT_TOKEN;

    if (path === '/tg-hook' && request.method === 'POST') {
      if (!ready) return new Response('', { status: 503 });
      return onBotUpdate(request, env, origin);
    }
    // Points the bot at this worker. Safe to open more than once.
    if (path === '/setup') {
      if (!ready) return new Response('Secrets are not set', { status: 503, headers: SEC_HEADERS });
      const r = await tg(env, 'setWebhook', { url: `${origin}/tg-hook`, secret_token: await hookSecret(env), allowed_updates: ['message'], drop_pending_updates: true });
      return new Response(r.ok ? 'OK' : 'Error', { headers: { 'Content-Type': 'text/plain; charset=utf-8', ...SEC_HEADERS } });
    }
    if (path === '/login') return page('…', 200, true);
    if (path === '/login.js') return new Response(LOGIN_JS, { headers: { 'Content-Type': 'text/javascript; charset=utf-8', ...SEC_HEADERS } });
    if (path === '/api/login' && request.method === 'POST') {
      // Same-origin only, so another site cannot log the browser in with its own code.
      if (request.headers.get('origin') !== origin) return new Response('', { status: 403 });
      const body = await request.json().catch(() => ({}));
      if (!(await checkToken(env, String(body.code || ''), 'link'))) return new Response('', { status: 401 });
      const session = await makeToken(env, 'session', SESSION_TTL);
      return new Response('{"ok":true}', {
        headers: { 'Content-Type': 'application/json', 'Set-Cookie': `${COOKIE}=${session}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL}`, ...SEC_HEADERS },
      });
    }
    if (path === '/gate') return gate(env);

    if (await checkToken(env, readCookie(request), 'session')) return env.ASSETS.fetch(request);
    return gate(env);
  },
};
