// Notes about people and the hidden-users list, the same on every device.
// The device keeps a copy (store 'notes', 'hidden') so the app works at once; Telegram keeps the shared one.
import * as tg from './telegram.js';
import * as F from './filter.js';
import { store } from './store.js';

const pendingNotes = new Map(); // uid -> text ('' removes)
let pendingHidden = null; // whole list, or null when unchanged
let timer = null;
let busy = null;
let onHiddenChanged = null;

export const noteOf = (uid) => (store.get('notes', {}) || {})[uid] || '';

const sameHidden = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []);

function applyRemote(data) {
  store.set('notes', data.notes || {});
  const hidden = data.hidden || [];
  if (!sameHidden(hidden, store.get('hidden', []))) {
    store.set('hidden', hidden);
    F.setHiddenUsers(hidden.map((h) => h.id).filter(Boolean));
    if (onHiddenChanged) onHiddenChanged();
  }
}

// Loads the shared copy; on the first run ever it starts from what this device has.
export async function pull(hiddenChanged) {
  if (hiddenChanged) onHiddenChanged = hiddenChanged;
  if (busy) return busy;
  busy = (async () => {
    try {
      const data = await tg.readSharedData();
      if (data) applyRemote(data);
      else await tg.writeSharedData({ notes: store.get('notes', {}) || {}, hidden: store.get('hidden', []) || [] });
    } catch (e) {
      console.warn('Shared data:', e?.errorMessage || e?.message || e);
    } finally { busy = null; }
  })();
  return busy;
}

// REQUEST BUDGET EXCEPTION: a save reads the latest shared copy first (2 requests) and writes it (upload + edit),
// so a change made on the other device in the meantime is not lost.
async function flush() {
  timer = null;
  if (busy) await busy;
  if (!pendingNotes.size && !pendingHidden) return;
  const notesNow = new Map(pendingNotes);
  const hiddenNow = pendingHidden;
  pendingNotes.clear();
  pendingHidden = null;
  busy = (async () => {
    try {
      const data = (await tg.readSharedData()) || { notes: store.get('notes', {}) || {}, hidden: store.get('hidden', []) || [] };
      data.notes = data.notes || {};
      for (const [uid, text] of notesNow) { if (text.trim()) data.notes[uid] = text; else delete data.notes[uid]; }
      if (hiddenNow) data.hidden = hiddenNow;
      await tg.writeSharedData(data);
      applyRemote(data);
    } catch (e) {
      console.warn('Shared data:', e?.errorMessage || e?.message || e);
      // Keep the changes to try again with the next save.
      for (const [uid, text] of notesNow) if (!pendingNotes.has(uid)) pendingNotes.set(uid, text);
      if (hiddenNow && !pendingHidden) pendingHidden = hiddenNow;
    } finally { busy = null; }
  })();
  return busy;
}

function schedule(ms) {
  clearTimeout(timer);
  timer = setTimeout(flush, ms);
}

export function setNote(uid, text) {
  const all = store.get('notes', {}) || {};
  if (text.trim()) all[uid] = text; else delete all[uid];
  store.set('notes', all);
  pendingNotes.set(uid, text);
  schedule(1500);
}

export function setHidden(list) {
  store.set('hidden', list);
  pendingHidden = list;
  schedule(0);
}

// Saves right away, e.g. when the card closes or the app goes to the background.
export function flushNow() {
  if (timer) { clearTimeout(timer); return flush(); }
}
