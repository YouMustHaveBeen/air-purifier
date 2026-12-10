// The owner's page /admin: everything that makes the Statistics data (the days of stats.json, the reactions, the tops sent to the worker) runs here, never in the app.
// It uses the Telegram session of the app on this device. Only one /admin should be open at a time: two would write the same files.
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
  document.title = T.stats;
  $('#title').textContent = T.stats;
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
    await stats.run((left, gap) => show(`${left} · ${gap / 1000} s`));
    show('✓');
  } catch (e) {
    show('✕ ' + (e?.errorMessage || e?.message || e));
  } finally {
    working = false;
    // The finished page lets Telegram go: the tabs of the daily runs that stay open do not keep connections.
    await tg.disconnect().catch(() => {});
  }
})();
