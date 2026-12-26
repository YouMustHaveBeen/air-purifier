// Settings: hidden users (shared between devices through Telegram) and logout.
import { T } from './texts.js';
import * as tg from './telegram.js';
import * as F from './filter.js';
import { store } from './store.js';
import * as shared from './shared.js';
import { esc } from './render.js';
import * as threads from './threads.js';

const $ = (s) => document.querySelector(s);
let onChanged = null;
let wired = false;

function wire() {
  wired = true;
  // The headings of Hidden users and Masked words open and close their blocks.
  for (const h of document.querySelectorAll('.sec.fold > h4')) h.addEventListener('click', () => h.parentElement.classList.toggle('open'));
  $('#settings-title').textContent = T.settings;
  $('#back').title = T.back;
  $('#hidden-title').textContent = T.hiddenUsers;
  $('#hidden-hint').textContent = T.hiddenHint;
  $('#hidden-save').textContent = T.save;
  $('#show-title').textContent = T.showTitle;
  $('#show-hint').innerHTML = `${esc(T.hiddenHint)}<br>${esc(T.showHint)}`;
  $('#show-save').textContent = T.save;
  $('#mine-label').textContent = T.mineLabel;
  $('#vibe-label').textContent = T.vibeLabel;
  $('#replies-label').textContent = T.repliesLabel;
  $('#chains-label').textContent = T.chainsLabel;
  $('#logout').textContent = T.logout;
  $('#avg-title').textContent = T.avgTitle;
  const opts = $('#recent-period').options;
  opts[0].textContent = T.periodToday;
  opts[1].textContent = T.periodYesterday;
  opts[2].textContent = T.periodWeek;
  for (const [id, t] of [['#td-hm', T.lblHm]]) $(id).querySelector('.lbl').textContent = t;
  $('#words-title').textContent = T.wordsTitle;
  $('#words-hint').textContent = T.wordsHint;
  $('#words-save').textContent = T.save;
  $('#words-save').addEventListener('click', async () => {
    shared.setWords($('#words-input').value.split('\n'));
    $('#words-input').value = F.getMaskWords().join('\n');
    if (onChanged) await onChanged();
  });
  $('#threads-title').textContent = T.threadsTitle;
  $('#threads-label').textContent = T.threadsLabel;
  $('#threads-hint').textContent = T.threadsHint;
  $('#threads-on').addEventListener('change', (e) => {
    shared.setAiOn(e.target.checked);
    if (e.target.checked) threads.check();
    if (onChanged) onChanged();
  });

  $('#back').addEventListener('click', () => {
    $('#settings').hidden = true;
    $('#chat').hidden = false;
  });

  // One @username per line to ids (or the name of the chat for the messages sent as the group): a name that cannot be found now keeps the id found before, so a temporary failure does not drop anyone.
  // A name found before whose person is known in this run is not looked up again: Telegram limits username lookups strictly.
  async function resolveList(input, key) {
    const lines = [...new Set(input.value.split('\n').map((s) => s.trim().replace(/^@/, '')).filter(Boolean))];
    const prev = new Map((store.get(key, []) || []).map((h) => [h.u.toLowerCase(), h]));
    const saved = [];
    const rows = [];
    for (const u of lines) {
      // The name of the chat itself (any case) is the messages sent as the group, that is the admin: it has no username to look up.
      if (tg.chatId() && tg.chatTitle() && u.toLowerCase() === tg.chatTitle().toLowerCase()) {
        saved.push({ u, id: tg.chatId() });
        rows.push(`${esc(u)} — <span class="ok">${esc(T.found + tg.chatTitle())}</span>`);
        continue;
      }
      const old = prev.get(u.toLowerCase());
      const known = old?.id && tg.nameOf(old.id);
      if (known) {
        saved.push({ u, id: old.id });
        rows.push(`@${esc(u)} — <span class="ok">${esc(T.found + known)}</span>`);
        continue;
      }
      try {
        const r = await tg.resolveUser(u);
        saved.push({ u, id: r.id });
        rows.push(`@${esc(u)} — <span class="ok">${esc(T.found + r.name)}</span>`);
      } catch {
        saved.push({ u, id: old?.id || null });
        rows.push(`@${esc(u)} — <span class="bad">${esc(T.notFound)}</span>`);
      }
    }
    return { saved, rows };
  }

  $('#hidden-save').addEventListener('click', async () => {
    const btn = $('#hidden-save');
    btn.disabled = true;
    const { saved, rows } = await resolveList($('#hidden-input'), 'hidden');
    shared.setHidden(saved);
    F.setHiddenUsers(saved.map((h) => h.id).filter(Boolean));
    $('#hidden-result').innerHTML = rows.join('<br>');
    btn.disabled = false;
    if (onChanged) await onChanged();
  });

  $('#show-save').addEventListener('click', async () => {
    const btn = $('#show-save');
    btn.disabled = true;
    const { saved, rows } = await resolveList($('#show-input'), 'show');
    shared.setShow(saved);
    F.setShowUsers(saved.map((h) => h.id).filter(Boolean));
    $('#show-result').innerHTML = rows.join('<br>');
    btn.disabled = false;
    if (onChanged) await onChanged();
  });

  // Only on a phone that can vibrate; kept on this device only. Turning it on buzzes once at once, so it is felt whether this phone lets the page vibrate
  // (longer than 1000 ms for the same reason as in wireVibration of app.js).
  $('#vibe-on').addEventListener('change', (e) => {
    store.set('vibe', e.target.checked);
    if (e.target.checked) navigator.vibrate?.(1100);
  });

  $('#mine-on').addEventListener('change', (e) => {
    shared.setMineCounter(e.target.checked);
    if (onChanged) onChanged();
  });

  $('#replies-on').addEventListener('change', (e) => {
    shared.setReplies(e.target.checked);
    $('#chains-on').disabled = !e.target.checked;
    if (onChanged) onChanged();
  });

  $('#chains-on').addEventListener('change', (e) => {
    shared.setChains(e.target.checked);
    if (onChanged) onChanged();
  });

  $('#logout').addEventListener('click', () => {
    const sheet = $('#sheet');
    sheet.innerHTML = `<h4>${esc(T.logoutConfirm)}</h4><div class="btns"><button data-x="no">${esc(T.cancel)}</button><button data-x="yes" class="danger">${esc(T.logoutYes)}</button></div>`;
    $('#overlay').hidden = false;
    sheet.hidden = false;
    sheet.onclick = async (e) => {
      const b = e.target.closest('[data-x]');
      if (!b) return;
      sheet.onclick = null;
      if (b.dataset.x === 'yes') {
        await tg.logout();
        store.clearAll();
        location.reload();
      } else {
        sheet.hidden = true;
        $('#overlay').hidden = true;
      }
    };
  });
}

export function openSettings(changed) {
  onChanged = changed;
  if (!wired) wire();
  document.querySelectorAll('.sec.fold').forEach((sec) => sec.classList.remove('open'));
  $('#words-input').value = F.getMaskWords().join('\n');
  $('#hidden-input').value = (store.get('hidden', []) || []).map((h) => '@' + h.u).join('\n');
  $('#hidden-result').innerHTML = '';
  $('#show-input').value = (store.get('show', []) || []).map((h) => '@' + h.u).join('\n');
  $('#show-result').innerHTML = '';
  $('#mine-on').checked = F.getShowMine();
  $('#vibe-row').hidden = !(matchMedia('(pointer: coarse)').matches && 'vibrate' in navigator);
  $('#vibe-on').checked = !!store.get('vibe', false);
  $('#replies-on').checked = F.getHideReplies();
  $('#chains-on').checked = F.getHideChains();
  $('#chains-on').disabled = !F.getHideReplies();
  const tot = F.totals();
  const since = F.statsSince();
  const d = since ? new Date(since * 1000) : new Date();
  $('#total-title').textContent = T.totalTitle(`${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getFullYear()).slice(2)}`);
  const share = F.hiddenShare();
  const pct = (x) => (share ? String(Math.round(x)) : null);
  $('#total-hm').textContent = T.totalHm(tot.hm, share && pct(share.hm));
  $('#threads-on').checked = threads.enabled();
  $('#chat').hidden = true;
  $('#settings').hidden = false;
}
