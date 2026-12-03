import './polyfill.js';
import './style.css';
import * as tg from './telegram.js';
import { runLogin } from './login.js';
import { startChat } from './app.js';
import { store } from './store.js';

// The offline cache is for the installed app only; in development it would serve stale code.
if (import.meta.env.PROD && 'serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
else navigator.serviceWorker?.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
// Ask the browser not to evict the stored login.
navigator.storage?.persist?.().catch(() => {});

async function boot() {
  tg.init();
  await tg.connect();
  if (!(await tg.isAuthorized())) {
    store.set('session', '');
    await runLogin();
  }
  await tg.loadMe();
  let ok = false;
  try { ok = await tg.openChat(); } catch {}
  // A stored chat id can go stale (for example after leaving and rejoining); look it up again.
  if (!ok || !(await tg.getReadState().then(() => true, () => false))) ok = await tg.openChat({ forceSearch: true });
  await startChat(ok);
}

boot();
