// Message cache, the hidden-users filter (author + whole reply chain below), and every counter.
// Counters are computed only here so hidden messages never leak into them.
import { store } from './store.js';
import { CHAT_KEY } from './config.js';

const cache = new Map(); // id -> message (timeline messages and fetched reply parents)
const missing = new Set(); // ids known to be deleted
let memo = new Map(); // id -> hidden?
let rawMemo = new Map(); // id -> hidden, not counting the people whose replies stay visible (what the counters count)
// AI verdicts per message id: 1 = it answers a hidden person's message, 0 = it does not. Shared between devices.
const aiVerdicts = new Map(Object.entries(store.get('aiVerdicts', {}) || {}).map(([k, v]) => [Number(k), v]));
const AI_KEEP = 1500;
let childMemo = null; // reply parent id -> ids of its direct replies in the cache, built on first use
const clearMemo = () => { memo.clear(); rawMemo.clear(); wordMemo.clear(); childMemo = null; };
let hiddenIds = new Set((store.get('hidden', []) || []).map((h) => h.id).filter(Boolean));
// People whose replies stay visible even when they answer a hidden person, and whether the whole reply chain below a hidden message is hidden
// (on: the whole chain; off, the default: only the direct replies to a hidden person's message), and whether replies to a hidden person
// are hidden at all (on, the default; off: only the hidden people's own messages are hidden). All of it is shared between devices.
let showIds = new Set((store.get('show', []) || []).map((h) => String(h.id)).filter((x) => x && x !== 'null'));
let hideChains = store.get('chains', false) === true;
let hideReplies = store.get('replies', true) !== false;
// Whether the button with the number of my messages of today is shown in the feed (off by default; shared between devices).
let showMine = store.get('mineCounter', false) === true;
let unreadReactions = new Map(); // id -> [{ peer, key }]
// Seen marks are message ids of one chat; they are dropped when the chat setting changes.
if (store.get('seenFor') !== CHAT_KEY) { store.set('seenMentions', []); store.set('seenReactions', []); store.set('seenFor', CHAT_KEY); }
const seenMentions = new Set(store.get('seenMentions', []));
const seenReactions = new Set(store.get('seenReactions', []));

// minLoaded..newest is the live tail of the feed; counters always look at it.
// view is a loaded stretch far above the tail, shown instead of it after a jump: { min, max, reachedStart }.
export const state = { readMax: 0, minLoaded: Infinity, reachedStart: false, view: null };

export const get = (id) => cache.get(id);
export const has = (id) => cache.has(id);
export const isMissing = (id) => missing.has(id);
export const hasHiddenUsers = () => hiddenIds.size > 0;
export const isHiddenUser = (id) => hiddenIds.has(String(id));

export function setHiddenUsers(ids) {
  hiddenIds = new Set(ids.map(String));
  clearMemo();
}

export function setShowUsers(ids) {
  showIds = new Set(ids.map(String));
  clearMemo();
}
export const isShownUser = (id) => showIds.has(String(id));

export function setHideChains(on) {
  hideChains = !!on;
  clearMemo();
}
export const getHideChains = () => hideChains;

export function setHideReplies(on) {
  hideReplies = !!on;
  clearMemo();
}
export const getHideReplies = () => hideReplies;

export function setShowMine(on) { showMine = !!on; }
export const getShowMine = () => showMine;

// timeline=false is used for reply parents and reacted messages fetched outside the loaded range.
export function add(msgs, { timeline = true } = {}) {
  for (const m of msgs) {
    cache.set(m.id, m);
    missing.delete(m.id);
    if (timeline && m.id < state.minLoaded) state.minLoaded = m.id;
  }
  clearMemo();
}

// Messages of the jump stretch; they widen the view, not the tail.
export function addView(msgs) {
  const v = state.view;
  for (const m of msgs) {
    cache.set(m.id, m);
    missing.delete(m.id);
    if (m.id < v.min) v.min = m.id;
    if (m.id > v.max) v.max = m.id;
  }
  clearMemo();
}

// The jump stretch has reached the tail: they become one feed again.
export function joinView() {
  if (!state.view) return;
  state.minLoaded = Math.min(state.minLoaded, state.view.min);
  state.reachedStart = state.reachedStart || state.view.reachedStart;
  state.view = null;
}

const inView = (id) => !!state.view && id >= state.view.min && id <= state.view.max;

export function markMissing(ids) {
  ids.forEach((id) => missing.add(id));
  clearMemo();
}

export function remove(ids) {
  let changed = false;
  for (const id of ids) if (cache.delete(id)) { missing.add(id); changed = true; }
  if (changed) clearMemo();
  return changed;
}

export function reset() {
  selfId = '';
  cache.clear();
  missing.clear();
  clearMemo();
  state.minLoaded = Infinity;
  state.reachedStart = false;
  state.view = null;
}

export function maxId() {
  let x = 0;
  for (const id of cache.keys()) if (id > x) x = id;
  return x;
}

// The author of a message as a key: 'me' for mine, 'chat' for messages sent as the group itself (no author number).
export const authorKey = (m) => (m.out ? 'me' : senderOf(m) || 'chat');

// A post of the channel linked to the chat: Telegram forwards it into the chat automatically (the forward header names the channel post).
// Not the chat itself (that is the admin posting as the group, who is counted), and not a person who writes as his own channel (no forward header): both are counted.
export const asChannel = (m, chatId) => m.fromId?.className === 'PeerChannel' && String(m.fromId.channelId) !== String(chatId) && !!m.fwdFrom?.channelPost;

// The author's plain id (user or channel), the same form names and avatars are kept under.
// GramJS senderId marks channels with -100, which would not match them.
export function senderOf(m) {
  const f = m.fromId;
  return f ? String(f.userId ?? f.channelId ?? f.chatId ?? '') : '';
}

// The author for the hidden and «show replies» lists: a message sent as the group has no author number, so it is the chat's own id,
// the id the lists keep for a line with the chat's name.
let selfId = '';
const who = (m) => senderOf(m) || selfId || (selfId = String(store.get('peer')?.id || ''));

// Id of the replied message in this chat, or null. Membership in a forum topic is not a reply,
// and replies to messages of other chats cannot be part of a chain here.
export function parentId(m) {
  const r = m.replyTo;
  if (!r || r.className !== 'MessageReplyHeader' || r.replyToPeerId) return null;
  if (r.forumTopic && !r.replyToTopId) return null;
  return r.replyToMsgId || null;
}

// Hidden: the author is hidden, or the message answers a hidden person's message (with the chain switch on, also through the replies between).
// A reply of a person from the «show replies» list is visible, and so is everything below it. With useShow false that list is ignored:
// the counters count such replies as hidden replies all the same.
function hiddenWalk(id, useShow, mm) {
  if (mm.has(id)) return mm.get(id);
  const first = cache.get(id);
  let result = false;
  if (!hideReplies) {
    // Replies are not hidden: only a hidden person's own message is.
    result = !!first && hiddenIds.has(who(first));
  } else if (first && !hideChains && !hiddenIds.has(who(first))) {
    // Only a direct reply to a hidden person's message.
    const p = parentId(first);
    const pm = p && cache.get(p);
    result = !(useShow && showIds.has(who(first))) && !!pm && hiddenIds.has(who(pm));
  } else {
    // Walk up the reply chain iteratively: a long chain must not overflow the stack.
    const chain = [];
    let cur = id;
    while (cur != null) {
      if (mm.has(cur)) { result = mm.get(cur); break; }
      const m = cache.get(cur);
      if (!m) break;
      chain.push(cur);
      if (hiddenIds.has(who(m))) { result = true; break; }
      if (useShow && showIds.has(who(m))) break;
      cur = parentId(m);
      if (chain.length > 5000) break;
    }
    for (const c of chain) mm.set(c, result);
  }
  mm.set(id, result);
  return result;
}

export const isHidden = (id) => hiddenWalk(id, true, memo);
// Hidden as the counters count it: the «show replies» list is not looked at.
export const isHiddenRaw = (id) => hiddenWalk(id, false, rawMemo);

// A message the AI found to answer a hidden person: the feed shows a mask instead of its text. A message without text is never masked. Telegram replies to it stay as they are.
export function isMasked(id) {
  const m = cache.get(id);
  if (m && showIds.has(who(m))) return false; // the people of the «show replies» list are not masked
  return (isWordMasked(id) || (aiEnabled() && aiVerdicts.get(id) === 1 && !!m?.message)) && !isHidden(id);
}
// The same for a message that may not be in the cache (a search result found by Telegram); one in the cache is looked up as above.
export function isMaskedMessage(m) {
  if (!m || m.className !== 'Message') return false;
  if (cache.has(m.id)) return isMasked(m.id);
  if (showIds.has(who(m))) return false;
  if (wordStems.length && !m.out && m.message && hasMaskWord(m.message)) return true;
  return aiEnabled() && aiVerdicts.get(m.id) === 1 && !!m.message;
}

// Words that put a message under the mask: a word of the text starts with the word's stem, so every ending matches.
// The list lives only in the shared file and the device store.
let maskWords = store.get('words', []) || [];
let wordStems = [];
const wordMemo = new Map();
const stemOf = (w) => { const s = w.toLowerCase(); return s.length >= 4 ? s.replace(/[аяеоуыиюэь]$/, '') : s; };
const cleanWords = (list) => [...new Set((list || []).map((w) => String(w).trim().toLowerCase()).filter(Boolean))];
const setStems = () => { wordStems = maskWords.map(stemOf); wordMemo.clear(); };
setStems();
// A word of the text starts with the stem of a mask word.
const hasMaskWord = (text) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((w) => wordStems.some((s) => w.startsWith(s)));
export const getMaskWords = () => maskWords;
export function setMaskWords(list) {
  maskWords = cleanWords(list);
  store.set('words', maskWords);
  setStems();
  clearMemo();
}
function isWordMasked(id) {
  if (!wordStems.length) return false;
  const m = cache.get(id);
  if (!m || m.out || m.className !== 'Message' || !m.message || showIds.has(who(m))) return false;
  let r = wordMemo.get(id);
  if (r === undefined) {
    r = hasMaskWord(m.message);
    wordMemo.set(id, r);
  }
  return r;
}

export const aiEnabled = () => !!store.get('aiOn', false);

// Turning the feature off takes every mask away at once; verdicts are kept for when it is turned on again.
// Only messages that come after it was turned on are looked at.
export const aiSince = () => store.get('aiSince', 0) || 0;

// since: the message number from which new messages count; another device passes the one it saved.
export function setAiEnabled(on, since) {
  store.set('aiOn', !!on);
  if (on) store.set('aiSince', since ?? maxId());
  clearMemo();
}

export const aiVerdict = (id) => aiVerdicts.get(id);
export const aiVerdictsObject = () => Object.fromEntries(aiVerdicts);

function trimVerdicts() {
  if (aiVerdicts.size <= AI_KEEP) return;
  for (const id of [...aiVerdicts.keys()].sort((a, b) => a - b).slice(0, aiVerdicts.size - AI_KEEP)) aiVerdicts.delete(id);
}

export function setAiVerdict(id, yes) {
  aiVerdicts.set(id, yes ? 1 : 0);
  trimVerdicts();
  store.set('aiVerdicts', Object.fromEntries(aiVerdicts));
  clearMemo();
}

// Verdicts made on another device; returns true when something new came in.
export function mergeAiVerdicts(obj) {
  let changed = false;
  for (const [k, v] of Object.entries(obj || {})) {
    const id = Number(k);
    if (!aiVerdicts.has(id)) { aiVerdicts.set(id, v ? 1 : 0); changed = true; }
  }
  if (changed) { trimVerdicts(); store.set('aiVerdicts', Object.fromEntries(aiVerdicts)); clearMemo(); }
  return changed;
}

// Reply parents not loaded yet. Without hidden users only the timeline needs its quotes;
// with hidden users every cached message needs its full chain to decide visibility.
export function missingParents() {
  const out = new Set();
  for (const m of cache.values()) {
    if (!hiddenIds.size && m.id < state.minLoaded && !inView(m.id)) continue;
    const p = parentId(m);
    if (p && !cache.has(p) && !missing.has(p)) out.add(p);
  }
  return [...out];
}

export function timelineIds() {
  return [...cache.keys()].filter((id) => id >= state.minLoaded).sort((a, b) => a - b);
}

export function visibleIds() {
  return timelineIds().filter((id) => !isHidden(id));
}

// What the feed shows: the jump stretch while there is one, else the tail.
export function shownIds() {
  if (!state.view) return visibleIds();
  return [...cache.keys()].filter(inView).sort((a, b) => a - b).filter((id) => !isHidden(id));
}

// The direct replies to a message (its quote is that message) that the feed would show: hidden ones left out; oldest first.
export function repliesTo(id) {
  if (!childMemo) {
    childMemo = new Map();
    for (const m of cache.values()) {
      const p = parentId(m);
      if (!p) continue;
      if (!childMemo.has(p)) childMemo.set(p, []);
      childMemo.get(p).push(m.id);
    }
  }
  return (childMemo.get(id) || []).filter((x) => !isHidden(x)).sort((a, b) => a - b);
}

// A mention or a reply to one of my messages, as Telegram counts it under "@".
export function isMention(m) {
  if (m.out) return false;
  if (m.mentioned) return true;
  const p = parentId(m);
  return !!(p && cache.get(p)?.out);
}

export function setUnreadReactions(list) {
  unreadReactions = new Map(list.filter((x) => x.unread.length).map((x) => [x.id, x.unread]));
}

export function updateMessageReactions(id, reactions, unread) {
  const m = cache.get(id);
  if (m) m.reactions = reactions;
  // A new reaction on a message already looked at must show up again.
  if (JSON.stringify(unreadReactions.get(id) || []) !== JSON.stringify(unread)) seenReactions.delete(id);
  if (unread.length) unreadReactions.set(id, unread);
  else unreadReactions.delete(id);
}

export const hasServerUnreadReactions = () => unreadReactions.size > 0;

// Totals for all time, counted from the start date: every message is counted once, in one of four kinds:
// hm = a message of a hidden person, hr = a reply of someone else to a hidden message, mt = a message the AI found
// to answer a hidden person (thread), mm = a message with a masked word (mention).
// The ids that are counted are kept (last 5000 per kind) so the same message is not counted twice, on this device or another.
const KINDS = ['hm', 'hr', 'mt', 'mm'];
// d: the same counts per local day ('YYYY-MM-DD'), for the periods of "Recent" (the AI decisions are kept only for the latest messages, so the days are counted once).
const emptyStats = () => ({ v: 2, since: 0, set: 0, n: { hm: 0, hr: 0, mt: 0, mm: 0 }, ids: { hm: [], hr: [], mt: [], mm: [] }, d: {} });
const dayKeyOf = (sec) => { const t = new Date(sec * 1000); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
const maxTotals = (to, from) => { for (const [day, row] of Object.entries(from.d)) if (row.t && row.t > (to.d[day]?.t || 0)) (to.d[day] || (to.d[day] = {})).t = row.t; };
const addDay = (d, day, k) => { const row = d[day] || (d[day] = {}); row[k] = (row[k] || 0) + 1; };
const normStats = (x) => {
  const r = emptyStats();
  if (!x || x.v !== 2) return r;
  r.since = x.since || 0;
  r.set = x.set || 0;
  for (const k of KINDS) { r.n[k] = x.n?.[k] || 0; r.ids[k] = [...(x.ids?.[k] || [])]; }
  for (const [day, row] of Object.entries(x.d || {})) r.d[day] = { ...row };
  return r;
};
// set: when the start of the count was last chosen by hand (the #since= link), in seconds; 0 when it never was.
// Days before the start are dropped, and what they counted leaves the totals.
function trimStats(st) {
  const first = dayKeyOf(st.since);
  for (const [day, row] of Object.entries(st.d)) {
    if (day >= first) continue;
    for (const k of KINDS) st.n[k] = Math.max(0, st.n[k] - (row[k] || 0));
    delete st.d[day];
  }
}
// The start of two copies: the one chosen by hand later wins; with none chosen by hand (or both at the same time), the earlier start.
function joinSince(to, from) {
  if ((from.set || 0) > (to.set || 0)) { to.since = from.since; to.set = from.set; }
  else if ((from.set || 0) === (to.set || 0) && from.since && (!to.since || from.since < to.since)) to.since = from.since;
  if (to.since) trimStats(to);
}
let stats = normStats(store.get('stats2', null));
let pendingStats = { hm: [], hr: [], mt: [], mm: [] }; // counted here, not saved to the shared file yet
const pendingDay = new Map(); // counted id -> its day
const STATS_KEEP = 5000;
export const statsSince = () => stats.since;
// The newest message the totals have looked at on this device: what came after it has to be loaded before counting.
export const statsUpTo = () => store.get('statsUpTo2', 0) || 0;
export function markStatsCovered() {
  const ids = timelineIds();
  if (ids.length) store.set('statsUpTo2', ids[ids.length - 1]);
}
export const totals = () => ({ ...stats.n });

const kindOf = (id, m) => {
  if (isHiddenRaw(id)) return hiddenIds.has(who(m)) ? 'hm' : 'hr';
  if (isWordMasked(id)) return 'mm';
  if (isMasked(id)) return 'mt';
  return null;
};

// Counts what is new in the loaded messages; returns true when a total changed.
export function tally() {
  if (!stats.since) { stats.since = Math.floor(new Date().setHours(0, 0, 0, 0) / 1000); store.set('stats2', stats); }
  const seen = Object.fromEntries(KINDS.map((k) => [k, new Set(stats.ids[k])]));
  let changed = false;
  for (const id of timelineIds()) {
    const m = cache.get(id);
    if (m.out || m.date < stats.since) continue;
    const k = kindOf(id, m);
    if (k && !seen[k].has(id)) {
      const day = dayKeyOf(m.date);
      stats.ids[k].push(id); stats.n[k]++; addDay(stats.d, day, k); pendingStats[k].push(id); pendingDay.set(id, day); changed = true;
    }
  }
  // t: every message of the day (not only the hidden ones), for the percents; the larger count wins, so a day loaded in part is corrected later.
  const perDay = new Map();
  for (const id of timelineIds()) {
    const m = cache.get(id);
    if (m.className !== 'Message' || m.date < stats.since) continue;
    const day = dayKeyOf(m.date);
    perDay.set(day, (perDay.get(day) || 0) + 1);
  }
  let totalsChanged = false;
  for (const [day, n] of perDay) {
    const row = stats.d[day] || (stats.d[day] = {});
    if (n > (row.t || 0)) { row.t = n; totalsChanged = true; }
  }
  // A new day total is kept here and goes to the shared file with the next ordinary save; it alone does not ask for one.
  if (changed || totalsChanged) store.set('stats2', stats);
  return changed;
}

// The start of the count is chosen by hand with the link #since=. Earlier: the history from that time is loaded and counted again.
// Later: the days before it are dropped from the totals. Either way the choice goes to the other devices with the shared file.
export function setStatsSince(sec) {
  if (!sec || sec === stats.since) return false;
  const earlier = !stats.since || sec < stats.since;
  stats.since = sec;
  stats.set = Math.floor(Date.now() / 1000);
  if (earlier) {
    store.set('statsUpTo2', 0);
    store.set('statsBackfill', true);
  } else {
    trimStats(stats);
  }
  store.set('stats2', stats);
  return true;
}

// The share of the hidden messages and of the hidden replies in all messages, over the days whose total is known; null when none is.
export function hiddenShare() {
  let all = 0;
  let hm = 0;
  let hr = 0;
  for (const row of Object.values(stats.d)) if (row.t) { all += row.t; hm += row.hm || 0; hr += row.hr || 0; }
  return all ? { hm: (hm / all) * 100, hr: (hr / all) * 100 } : null;
}

// Adds what this device counted to the shared totals; returns the new shared value.
export function mergeStats(remote) {
  const r = normStats(remote);
  for (const k of KINDS) {
    const have = new Set(r.ids[k]);
    for (const id of pendingStats[k]) if (!have.has(id)) { have.add(id); r.ids[k].push(id); r.n[k]++; if (pendingDay.has(id)) addDay(r.d, pendingDay.get(id), k); }
    r.ids[k] = r.ids[k].slice(-STATS_KEEP);
  }
  maxTotals(r, stats);
  joinSince(r, stats);
  return r;
}

// Takes the shared value after a save or a load; what was counted here since stays counted.
export function setStats(remote, saved) {
  if (saved) { pendingStats = { hm: [], hr: [], mt: [], mm: [] }; pendingDay.clear(); }
  const base = normStats(remote);
  for (const k of KINDS) {
    const have = new Set(base.ids[k]);
    for (const id of pendingStats[k]) if (!have.has(id)) { base.ids[k].push(id); base.n[k]++; if (pendingDay.has(id)) addDay(base.d, pendingDay.get(id), k); }
  }
  maxTotals(base, stats);
  joinSince(base, stats);
  // Another device moved the start earlier: the history from there is loaded here too.
  if (stats.since && base.since < stats.since) { store.set('statsUpTo2', 0); store.set('statsBackfill', true); }
  stats = base;
  store.set('stats2', stats);
}

// The counters of "Recent" in the settings for a time range [from, to) (seconds): the same rules as counters() for a day,
// over every cached message, not only the feed (the older days are loaded outside the feed).
export function periodStats(from, to, chatId = '') {
  let hidden = 0;
  let day = 0;
  let mine = 0;
  const perAuthor = new Map();
  let firstDay = 0;
  const hrIds = [];
  const mtIds = [];
  const mmIds = [];
  const mineIds = [];
  const dayIds = [];
  for (const id of [...cache.keys()].sort((a, b) => a - b)) {
    const m = cache.get(id);
    if (m.className !== 'Message' || m.date < from || m.date >= to) continue;
    day++;
    dayIds.push(id);
    // Posts sent as another channel are not an author of their own and stay out of the top.
    if (m.out || (!hiddenIds.has(who(m)) && !asChannel(m, chatId))) { const a = authorKey(m); perAuthor.set(a, (perAuthor.get(a) || 0) + 1); }
    if (m.out) { mine++; mineIds.push(id); }
    if (!firstDay && !isHidden(id)) firstDay = id;
    if (m.out) continue;
    if (isHiddenRaw(id)) {
      if (hiddenIds.has(who(m))) hidden++;
      else hrIds.push(id);
      continue;
    }
    if (isMasked(id)) { if (isWordMasked(id)) mmIds.push(id); else mtIds.push(id); }
  }
  // The three authors with the most messages: [[author, number], ...], the most first.
  const tops = [...perAuthor].sort((a, b) => b[1] - a[1]).slice(0, 3);
  // The counted days of the totals (kept per day) may know more than the loaded messages: the larger number is shown.
  const stored = { hm: 0, hr: 0, mt: 0, mm: 0 };
  const end = Math.min(to, Date.now() / 1000);
  for (const t = new Date(from * 1000); t.getTime() / 1000 < end; t.setDate(t.getDate() + 1)) {
    const row = stats.d[dayKeyOf(t.getTime() / 1000)];
    if (row) for (const k of KINDS) stored[k] += row[k] || 0;
  }
  return {
    day, mine, hidden: Math.max(hidden, stored.hm), hiddenReplies: Math.max(hrIds.length, stored.hr), firstDay, hrIds, mtIds, mmIds, mineIds, dayIds, tops,
    maskedThreads: Math.max(mtIds.length, stored.mt), maskedMentions: Math.max(mmIds.length, stored.mm),
  };
}

// The counters of the feed and of the buttons on the right (unread, mentions, reactions, and the day's 💬 🦊 ↩️).
// The counters of "Recent" in the settings (periodStats above) count the same things for a chosen period, over every cached message.
export function counters() {
  const unread = [];
  const mentions = [];
  const reactions = [];
  const maskedUnread = [];
  const since = new Date().setHours(0, 0, 0, 0) / 1000;
  let hiddenReplies = 0;
  let hidden = 0;
  let day = 0;
  let mine = 0;
  let firstDay = 0;
  const hrIds = [];
  for (const id of timelineIds()) {
    const m = cache.get(id);
    const recent = m.date >= since;
    // Every message of today counts for the day total; the first one shown in the feed is where a tap goes.
    if (recent && m.className === 'Message') {
      day++;
      if (m.out) mine++;
      if (!firstDay && !isHidden(id)) firstDay = id;
    }
    if (m.out) continue;
    if (isHiddenRaw(id)) {
      if (recent && !hiddenIds.has(who(m))) { hiddenReplies++; hrIds.push(id); }
      else if (recent) hidden++;
      // A hidden person's own message is counted nowhere else. A hidden reply still counts for @ (a mention of me in it), but not for ⌄.
      // A visible reply of a person from the «show replies» list (not hidden for the feed) goes on to the normal counting.
      if (hiddenIds.has(who(m))) continue;
      if (isHidden(id)) {
        if (id > state.readMax && isMention(m) && !seenMentions.has(id)) mentions.push(id);
        continue;
      }
    }
    const mask = isMasked(id);
    if (id <= state.readMax) continue;
    if (mask) maskedUnread.push(id);
    unread.push(id);
    if (isMention(m) && !seenMentions.has(id)) mentions.push(id);
  }
  for (const [id, list] of unreadReactions) {
    if (seenReactions.has(id)) continue;
    if (cache.has(id) && isHidden(id)) continue;
    if (list.some((r) => !hiddenIds.has(r.peer))) reactions.push(id);
  }
  reactions.sort((a, b) => a - b);
  return { unread, mentions, reactions, hiddenReplies, hidden, maskedUnread, day, mine, firstDay, hrIds };
}

function persistSeen() {
  store.set('seenMentions', [...seenMentions].filter((id) => id > state.readMax).slice(-500));
  store.set('seenReactions', [...seenReactions].slice(-500));
}

export function markMentionsSeen(ids) {
  ids.forEach((id) => seenMentions.add(id));
  persistSeen();
}

export function markReactionsSeen(ids) {
  ids.forEach((id) => seenReactions.add(id));
  persistSeen();
}
