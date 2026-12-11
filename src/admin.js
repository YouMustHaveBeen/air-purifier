// The owner's page /admin: everything that makes the Statistics data (the days of stats.json, the reactions, the tops sent to the worker) runs here, never in the app.
// It uses the Telegram session of the app on this device. Only one /admin works at a time (two would write the same files): see the lock below.
// It is meant to stay open: the first time for about a day (the reactors after the export), then once a day for a few minutes.
import './schema-cache.js';
import './polyfill.js';
import * as tg from './telegram.js';
import * as stats from './stats.js';
import { T } from './texts.js';

const $ = (s) => document.querySelector(s);
const show = (text) => { $('#progress').textContent = text; };

async function online() {
  tg.init();
  // FLOOD_WAIT comes back to this page instead of being waited out inside GramJS: the reading of reactors slows down on it.
  tg.setFloodSleep(0);
  await tg.connect();
}

(async () => {
  document.title = T.admin;
  $('#title').textContent = T.admin;
  // Only one /admin works at a time: a tab opened while another one still works (for example by the daily start) does nothing.
  // The browser keeps the lock while work() runs and frees it when that tab finishes or is closed.
  if (navigator.locks) await navigator.locks.request('air-purifier-admin', { ifAvailable: true }, (lock) => (lock ? work() : show('✕ /admin')));
  else await work();
})();

// The estimate of the time a long read still takes (see timer in stats.js): « · about 25 min left», « · about 3 h 10 min left»; nothing while it is not known yet.
function timeLeft(ms) {
  if (ms == null || !(ms > 0)) return '';
  const min = Math.max(1, Math.ceil(ms / 60000));
  return ` · about ${min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`} left`;
}

async function work() {
  let working = true;
  // A finished page has let Telegram go (see below): Import file connects again.
  stats.wireImport(() => location.reload(), async () => {
    if (!working && !tg.isConnected()) await online();
  }, () => { if (!working) tg.disconnect().catch(() => {}); });
  try {
    await online();
    if (!(await tg.isAuthorized())) { show('✕ Telegram'); return; }
    await tg.loadMe();
    if (!(await tg.openChat())) { show('✕ chat'); return; }
    show('…');
    await stats.run((left, gap, ms) => show(`${left} · ${gap / 1000} s${timeLeft(ms)}`), (n, ms) => show(`↻ ${n}${timeLeft(ms)}`));
    show('✓');
  } catch (e) {
    show('✕ ' + (e?.errorMessage || e?.message || e));
  } finally {
    working = false;
    // The finished page lets Telegram go: the tabs of the daily runs that stay open do not keep connections.
    await tg.disconnect().catch(() => {});
  }
}
