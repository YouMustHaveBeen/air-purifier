// Message cache, the hidden-users filter (author + whole reply chain below), and every counter.
// Counters are computed only here so hidden messages never leak into them.
import { store } from './store.js';
import { CHAT_KEY } from './config.js';

const cache = new Map(); // id -> message (timeline messages and fetched reply parents)
const missing = new Set(); // ids known to be deleted
let memo = new Map(); // id -> hidden?
let hiddenIds = new Set((store.get('hidden', []) || []).map((h) => h.id).filter(Boolean));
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
  memo.clear();
}

// timeline=false is used for reply parents and reacted messages fetched outside the loaded range.
export function add(msgs, { timeline = true } = {}) {
  for (const m of msgs) {
    cache.set(m.id, m);
    missing.delete(m.id);
    if (timeline && m.id < state.minLoaded) state.minLoaded = m.id;
  }
  memo.clear();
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
  memo.clear();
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
  memo.clear();
}

export function remove(ids) {
  let changed = false;
  for (const id of ids) if (cache.delete(id)) { missing.add(id); changed = true; }
  if (changed) memo.clear();
  return changed;
}

export function reset() {
  cache.clear();
  missing.clear();
  memo.clear();
  state.minLoaded = Infinity;
  state.reachedStart = false;
  state.view = null;
}

export function maxId() {
  let x = 0;
  for (const id of cache.keys()) if (id > x) x = id;
  return x;
}

// The author's plain id (user or channel), the same form names and avatars are kept under.
// GramJS senderId marks channels with -100, which would not match them.
export function senderOf(m) {
  const f = m.fromId;
  return f ? String(f.userId ?? f.channelId ?? f.chatId ?? '') : '';
}

// Id of the replied message in this chat, or null. Membership in a forum topic is not a reply,
// and replies to messages of other chats cannot be part of a chain here.
export function parentId(m) {
  const r = m.replyTo;
  if (!r || r.className !== 'MessageReplyHeader' || r.replyToPeerId) return null;
  if (r.forumTopic && !r.replyToTopId) return null;
  return r.replyToMsgId || null;
}

export function isHidden(id) {
  if (memo.has(id)) return memo.get(id);
  // Walk up the reply chain iteratively: a long chain must not overflow the stack.
  const chain = [];
  let cur = id;
  let result = false;
  while (cur != null) {
    if (memo.has(cur)) { result = memo.get(cur); break; }
    const m = cache.get(cur);
    if (!m) break;
    chain.push(cur);
    if (hiddenIds.has(senderOf(m))) { result = true; break; }
    cur = parentId(m);
    if (chain.length > 5000) break;
  }
  for (const c of chain) memo.set(c, result);
  return result;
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
export const unreadReactionIds = () => [...unreadReactions.keys()];

export function counters() {
  const unread = [];
  const mentions = [];
  const reactions = [];
  let hidden = 0;
  for (const id of timelineIds()) {
    const m = cache.get(id);
    if (id <= state.readMax || m.out) continue;
    if (isHidden(id)) { hidden++; continue; }
    unread.push(id);
    if (isMention(m) && !seenMentions.has(id)) mentions.push(id);
  }
  for (const [id, list] of unreadReactions) {
    if (seenReactions.has(id)) continue;
    if (cache.has(id) && isHidden(id)) continue;
    if (list.some((r) => !hiddenIds.has(r.peer))) reactions.push(id);
  }
  reactions.sort((a, b) => a - b);
  return { unread, mentions, reactions, hidden };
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
