// Settings: hidden users (shared between devices through Telegram) and logout.
import { T } from './texts.js';
import * as tg from './telegram.js';
import * as F from './filter.js';
import { store } from './store.js';
import * as shared from './shared.js';
import { esc } from './render.js';

const $ = (s) => document.querySelector(s);
let onChanged = null;
let wired = false;

function wire() {
  wired = true;
  $('#settings-title').textContent = T.settings;
  $('#back').title = T.back;
  $('#hidden-title').textContent = T.hiddenUsers;
  $('#hidden-hint').textContent = T.hiddenHint;
  $('#hidden-save').textContent = T.save;
  $('#logout').textContent = T.logout;

  $('#back').addEventListener('click', () => {
    $('#settings').hidden = true;
    $('#chat').hidden = false;
  });

  $('#hidden-save').addEventListener('click', async () => {
    const btn = $('#hidden-save');
    btn.disabled = true;
    const lines = [...new Set($('#hidden-input').value.split('\n').map((s) => s.trim().replace(/^@/, '')).filter(Boolean))];
    const prev = new Map((store.get('hidden', []) || []).map((h) => [h.u.toLowerCase(), h]));
    const saved = [];
    const rows = [];
    for (const u of lines) {
      try {
        const r = await tg.resolveUser(u);
        saved.push({ u, id: r.id });
        rows.push(`@${esc(u)} — <span class="ok">${esc(T.found + r.name)}</span>`);
      } catch {
        // Keep a previously resolved id so a temporary lookup failure does not unhide anyone.
        const old = prev.get(u.toLowerCase());
        saved.push({ u, id: old?.id || null });
        rows.push(`@${esc(u)} — <span class="bad">${esc(T.notFound)}</span>`);
      }
    }
    shared.setHidden(saved);
    F.setHiddenUsers(saved.map((h) => h.id).filter(Boolean));
    $('#hidden-result').innerHTML = rows.join('<br>');
    btn.disabled = false;
    if (onChanged) await onChanged();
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
  $('#hidden-input').value = (store.get('hidden', []) || []).map((h) => '@' + h.u).join('\n');
  $('#hidden-result').innerHTML = '';
  $('#chat').hidden = true;
  $('#settings').hidden = false;
}
