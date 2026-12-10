// Notes about people and the hidden-users list, the same on every device.
// The device keeps a copy (store 'notes', 'hidden') so the app works at once; Telegram keeps the shared one.
import * as tg from './telegram.js';
import * as F from './filter.js';
import { store } from './store.js';

const pendingNotes = new Map(); // uid -> text ('' removes)
let pendingHidden = null; // whole list, or null when unchanged
let pendingAi = false; // AI verdicts changed on this device
let pendingWords = null; // the masked words list, or null when unchanged
let pendingShow = null; // the list of people whose replies stay visible, or null when unchanged
let pendingMine = null; // the switch «show my messages counter», or null when unchanged
let pendingReplies = null; // the switch «hide replies», or null when unchanged
let pendingChains = null; // the switch «hide reply chains», or null when unchanged
let pendingAiOn = null; // the thread detection switch, or null when unchanged
let pendingStatsFlag = false; // counted messages not saved yet
let timer = null;
let saveWaitUntil = 0; // a save refused with FLOOD_WAIT waits as long as Telegram says
let busy = null;
let onHiddenChanged = null;

export const noteOf = (uid) => (store.get('notes', {}) || {})[uid] || '';

const sameHidden = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []);

function applyRemote(data) {
  if (data.stats2) F.setStats(data.stats2, false);
  store.set('notes', data.notes || {});
  const hidden = data.hidden || [];
  if (Array.isArray(data.words) && JSON.stringify(data.words) !== JSON.stringify(F.getMaskWords())) {
    F.setMaskWords(data.words);
    if (onHiddenChanged) onHiddenChanged();
  }
  let aiChanged = F.mergeAiVerdicts(data.ai);
  // The switch and the point from which new messages count are shared, so a second device does not skip what came in between.
  if (typeof data.aiOn === 'boolean' && (data.aiOn !== F.aiEnabled() || (data.aiOn && typeof data.aiSince === 'number' && data.aiSince !== F.aiSince()))) {
    F.setAiEnabled(data.aiOn, data.aiSince);
    aiChanged = true;
  }
  if (aiChanged && onHiddenChanged) onHiddenChanged();
  // Whose replies stay visible and whether a whole reply chain is hidden: the same on every device.
  const show = Array.isArray(data.show) ? data.show : null;
  const chains = typeof data.chains === 'boolean' ? data.chains : null;
  let rulesChanged = false;
  if (show && !sameHidden(show, store.get('show', []))) {
    store.set('show', show);
    F.setShowUsers(show.map((h) => h.id).filter(Boolean));
    rulesChanged = true;
  }
  const mine = typeof data.mineCounter === 'boolean' ? data.mineCounter : null;
  if (mine !== null && mine !== F.getShowMine()) {
    store.set('mineCounter', mine);
    F.setShowMine(mine);
    rulesChanged = true;
  }
  const replies = typeof data.replies === 'boolean' ? data.replies : null;
  if (replies !== null && replies !== F.getHideReplies()) {
    store.set('replies', replies);
    F.setHideReplies(replies);
    rulesChanged = true;
  }
  if (chains !== null && chains !== F.getHideChains()) {
    store.set('chains', chains);
    F.setHideChains(chains);
    rulesChanged = true;
  }
  if (rulesChanged && onHiddenChanged) onHiddenChanged();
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
  // While Telegram asks to wait (FLOOD_WAIT) the device copy is used; the next return to the app loads the shared one.
  if (tg.floodLeft()) return;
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
  if (!pendingNotes.size && !pendingHidden && !pendingAi && pendingAiOn === null && !pendingStatsFlag && !pendingWords && !pendingShow && pendingChains === null && pendingReplies === null && pendingMine === null) return;
  const notesNow = new Map(pendingNotes);
  const hiddenNow = pendingHidden;
  const aiNow = pendingAi;
  const aiOnNow = pendingAiOn;
  const statsNow = pendingStatsFlag;
  const wordsNow = pendingWords;
  const showNow = pendingShow;
  const chainsNow = pendingChains;
  const repliesNow = pendingReplies;
  const mineNow = pendingMine;
  pendingNotes.clear();
  pendingHidden = null;
  pendingAi = false;
  pendingAiOn = null;
  pendingStatsFlag = false;
  pendingWords = null;
  pendingShow = null;
  pendingChains = null;
  pendingReplies = null;
  pendingMine = null;
  busy = (async () => {
    try {
      const data = (await tg.readSharedData()) || { notes: store.get('notes', {}) || {}, hidden: store.get('hidden', []) || [] };
      data.notes = data.notes || {};
      for (const [uid, text] of notesNow) { if (text.trim()) data.notes[uid] = text; else delete data.notes[uid]; }
      if (hiddenNow) data.hidden = hiddenNow;
      if (statsNow) data.stats2 = F.mergeStats(data.stats2);
      if (wordsNow) data.words = wordsNow;
      if (showNow) data.show = showNow;
      if (chainsNow !== null) data.chains = chainsNow;
      if (repliesNow !== null) data.replies = repliesNow;
      if (mineNow !== null) data.mineCounter = mineNow;
      if (aiOnNow !== null) { data.aiOn = aiOnNow; if (aiOnNow) data.aiSince = F.aiSince(); }
      if (aiNow) {
        const all = { ...(data.ai || {}), ...F.aiVerdictsObject() };
        const keep = Object.keys(all).map(Number).sort((a, b) => b - a).slice(0, 1500);
        data.ai = Object.fromEntries(keep.map((id) => [id, all[id]]));
      }
      await tg.writeSharedData(data);
      if (statsNow) F.setStats(data.stats2, true);
      applyRemote(data);
    } catch (e) {
      console.warn('Shared data:', e?.errorMessage || e?.message || e);
      // Keep the changes to try again with the next save.
      for (const [uid, text] of notesNow) if (!pendingNotes.has(uid)) pendingNotes.set(uid, text);
      if (hiddenNow && !pendingHidden) pendingHidden = hiddenNow;
      if (aiNow) pendingAi = true;
      if (statsNow) pendingStatsFlag = true;
      if (wordsNow && !pendingWords) pendingWords = wordsNow;
      if (showNow && !pendingShow) pendingShow = showNow;
      if (chainsNow !== null && pendingChains === null) pendingChains = chainsNow;
      if (repliesNow !== null && pendingReplies === null) pendingReplies = repliesNow;
      if (mineNow !== null && pendingMine === null) pendingMine = mineNow;
      if (aiOnNow !== null && pendingAiOn === null) pendingAiOn = aiOnNow;
      // FLOOD_WAIT: wait as long as Telegram says, then save again.
      if (e?.seconds) { saveWaitUntil = Date.now() + e.seconds * 1000 + 1000; schedule(0); } else if (tg.floodLeft()) schedule(0);
    } finally { busy = null; }
  })();
  return busy;
}

function schedule(ms) {
  clearTimeout(timer);
  // A save made while Telegram says to wait waits too.
  timer = setTimeout(flush, Math.max(ms, saveWaitUntil - Date.now(), tg.floodLeft()));
}

export function setNote(uid, text) {
  const all = store.get('notes', {}) || {};
  if (text.trim()) all[uid] = text; else delete all[uid];
  store.set('notes', all);
  pendingNotes.set(uid, text);
  schedule(1500);
}

// The AI verdicts are saved some time after the last one, so a batch makes one save.
export function saveAiVerdicts() {
  pendingAi = true;
  schedule(5000);
}

// New counted messages are saved some time after the last one, so a batch makes one save.
export function saveStats() {
  pendingStatsFlag = true;
  schedule(15000);
}

// The thread detection switch is the same on every device.
export function setAiOn(on) {
  F.setAiEnabled(on);
  pendingAiOn = !!on;
  schedule(0);
}

// The words that put a message under the mask are the same on every device.
export function setWords(list) {
  F.setMaskWords(list);
  pendingWords = F.getMaskWords();
  schedule(0);
}

// The people whose replies stay visible even when they answer a hidden person, and the switch «hide reply chains».
export function setShow(list) {
  store.set('show', list);
  pendingShow = list;
  schedule(0);
}

export function setMineCounter(on) {
  store.set('mineCounter', !!on);
  F.setShowMine(on);
  pendingMine = !!on;
  schedule(0);
}

export function setReplies(on) {
  store.set('replies', !!on);
  F.setHideReplies(on);
  pendingReplies = !!on;
  schedule(0);
}

export function setChains(on) {
  store.set('chains', !!on);
  F.setHideChains(on);
  pendingChains = !!on;
  schedule(0);
}

export function setHidden(list) {
  store.set('hidden', list);
  pendingHidden = list;
  schedule(0);
}

// Saves right away, e.g. when the card closes or the app goes to the background.
export function flushNow() {
  // While Telegram asks to wait (FLOOD_WAIT) the save keeps its timer.
  if (saveWaitUntil > Date.now() || tg.floodLeft()) return;
  if (timer) { clearTimeout(timer); return flush(); }
}
