import './schema-cache.js';
import './polyfill.js';
import './style.css';
import * as tg from './telegram.js';
import { runLogin } from './login.js';
import { startChat } from './app.js';
import { store } from './store.js';
import { T } from './texts.js';

// The offline cache is for the installed app only; in development it would serve stale code.
if (import.meta.env.PROD && 'serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
else navigator.serviceWorker?.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
// Ask the browser not to evict the stored login.
navigator.storage?.persist?.().catch(() => {});

// A blank screen tells nothing: the start says it is connecting, and when it fails or hangs it says so and a tap tries again.
const bootEl = document.getElementById('boot');
const bootSay = (text) => { bootEl.textContent = text; };
const bootDone = () => { bootEl.textContent = ''; };
bootEl.addEventListener('click', () => { if (bootEl.dataset.failed) location.reload(); });
// For finding why the start fails on one device: the step it is on and the last error are shown small under the text.
let step = '';
let lastErr = '';
const noteErr = (e) => { lastErr = (e?.name && e?.message ? `${e.name}: ${e.message}` : String(e?.message || e?.reason || e)).slice(0, 200); };
addEventListener('error', (e) => noteErr(e.error || e.message));
addEventListener('unhandledrejection', (e) => noteErr(e.reason));
const bootFail = (e) => {
  if (e) noteErr(e);
  bootEl.dataset.failed = '1';
  bootSay(T.bootFailed);
  const small = document.createElement('small');
  small.style.cssText = 'display:block;margin-top:12px;font-size:12px;color:#9aa3ab;word-break:break-word';
  small.textContent = [step, lastErr, tg.lastLog].filter(Boolean).join(' · ');
  bootEl.append(small);
};

async function boot() {
  bootSay(T.connecting);
  // The text and the 20 seconds last until the sign-in screen or the chat is there.
  const hang = setTimeout(() => bootFail(), 20000);
  const done = () => { clearTimeout(hang); delete bootEl.dataset.failed; bootDone(); };
  step = 'init';
  tg.init();
  step = 'connect';
  await tg.connect();
  step = 'auth';
  if (!(await tg.isAuthorized())) {
    store.set('session', '');
    done();
    await runLogin();
    // After the sign-in the same text and the same 20 seconds last until the chat is there.
    bootSay(T.connecting);
    const again = setTimeout(() => bootFail(), 20000);
    return boot2(() => { clearTimeout(again); delete bootEl.dataset.failed; bootDone(); });
  }
  await boot2(done);
}

async function boot2(done = () => {}) {
  step = 'me';
  await tg.loadMe();
  step = 'chat';
  let ok = false;
  try { ok = await tg.openChat(); } catch (e) { noteErr(e); }
  // A stored chat id can go stale (for example after leaving and rejoining); look it up again.
  // The read state is also the check that the stored chat still works; startChat uses it instead of asking again.
  let rs = ok ? await tg.getReadState().catch(() => null) : null;
  if (!rs) ok = await tg.openChat({ forceSearch: true });
  step = 'start';
  await startChat(ok, rs);
  done();
}

boot().catch(bootFail);
