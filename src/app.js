// Chat screen: feed, live updates, read tracking, counters, composer, reactions.
import { T } from './texts.js';
import { store } from './store.js';
import { CHAT_TITLE, MAX_MY_REACTIONS } from './config.js';
import * as tg from './telegram.js';
import * as F from './filter.js';
import * as CE from './customEmoji.js';
import { buildMessage, dayKey, dayLabel, esc, feedPhotoSize, fileName, mediaKind, initial, nameColor, reactionIcon, rowContent, rowThumb, setColorSource, snippet, videoThumb } from './render.js';
import { createEmojiPanel, vis as emojiVis } from './emojiPanel.js';
import { openSettings } from './settings.js';
import * as shared from './shared.js';
import * as threads from './threads.js';
import { wireZoom } from './zoom.js';
import { nameMatches } from './translit.js';

// The window shows the chat title as Telegram has it; before the chat is found, the configured one.
const title = () => tg.chatTitle() || CHAT_TITLE;

let svcStrings = {}; // Telegram's own texts for service messages

const $ = (s) => document.querySelector(s);
const list = $('#list');
const msgsEl = $('#msgs');
const input = $('#input');
const coarse = matchMedia('(pointer: coarse)').matches;

const nodes = new Map(); // id -> { el, sig }
let feedReady = false; // the first load (down to the first unread message) is done and the feed is drawn
const mediaUrls = new Map(); // message id -> object URL of the feed photo
const docUrls = new Map(); // message id -> object URL of a loaded video, voice message or file
let dividerId = null;
let loadingOlder = false;
let replyToId = null;
let replyQuote = null; // a part of the message answered to quote in the reply: { text, offset } or null
const revealed = new Set(); // masked messages the user has opened in this session
let returnId = null; // message whose quote was tapped; the down arrow takes back to it
let editId = null; // id of our own message being edited in the composer
let editOrig = null; // its text and entities as they were, so formatting other than custom emoji survives the edit
let pendingPhoto = null; // { bytes, url }
let avail = { list: [], custom: false };

// ---------- helpers ----------

function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 3000);
}

const atBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 80;
const scrollToBottom = () => { list.scrollTop = list.scrollHeight; };

function longPress(el, selector, onLong) {
  let timer = null;
  let fired = false;
  el.addEventListener('pointerdown', (e) => {
    const target = e.target.closest(selector);
    if (!target) return;
    fired = false;
    timer = setTimeout(() => { fired = true; onLong(target); }, 500);
  });
  const cancel = () => clearTimeout(timer);
  el.addEventListener('pointerup', cancel);
  el.addEventListener('pointerleave', cancel);
  el.addEventListener('pointercancel', cancel);
  el.addEventListener('pointermove', (e) => { if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) cancel(); });
  // A long press must not also count as a click.
  el.addEventListener('click', (e) => { if (fired && e.target.closest(selector)) { e.stopPropagation(); e.preventDefault(); fired = false; } }, true);
}

// ---------- loading ----------

// The main feed's next older page, also while a jump stretch is shown (the counters need the main history, not the stretch's).
async function loadMainOlderRaw() {
  const batch = await tg.getHistory({ offsetId: Number.isFinite(F.state.minLoaded) ? F.state.minLoaded : 0, limit: 100 });
  if (batch.length < 100) F.state.reachedStart = true;
  F.add(batch);
}

async function loadOlderRaw() {
  const v = F.state.view;
  if (v) {
    const batch = await tg.getHistory({ offsetId: v.min, limit: 100 });
    if (batch.length < 100) v.reachedStart = true;
    F.addView(batch);
    return;
  }
  const batch = await tg.getHistory({ offsetId: Number.isFinite(F.state.minLoaded) ? F.state.minLoaded : 0, limit: 100 });
  if (batch.length < 100) F.state.reachedStart = true;
  F.add(batch);
}

const reachedStart = () => (F.state.view ? F.state.view.reachedStart : F.state.reachedStart);

// While a jump stretch is shown, scrolling down loads newer messages until it meets the tail.
let loadingNewer = false;
async function loadNewer() {
  const v = F.state.view;
  if (loadingNewer || !v) return;
  loadingNewer = true;
  try {
    const batch = await tg.getNewer({ offsetId: v.max, limit: 100 });
    F.addView(batch);
    if (batch.length < 100 || v.max >= F.state.minLoaded) F.joinView();
    await ensureParents();
    render({ stick: false });
  } catch {} finally {
    loadingNewer = false;
  }
}

// Loads only the stretch around a far message, as Telegram does, instead of everything down to it.
async function openViewAt(id) {
  const [older, newer] = await Promise.all([
    tg.getHistory({ offsetId: id + 1, limit: 40 }),
    tg.getNewer({ offsetId: id, limit: 40 }),
  ]);
  F.state.view = { min: id, max: id, reachedStart: older.length < 40 };
  F.addView(older);
  F.addView(newer);
  if (newer.length < 40 || F.state.view.max >= F.state.minLoaded) F.joinView();
}

// REQUEST BUDGET EXCEPTION: with hidden users the whole reply chain above each message has to be known;
// each round is one batched request for all missing parents at that depth.
async function ensureParents() {
  for (let round = 0; round < 30; round++) {
    const need = F.missingParents();
    if (!need.length) return;
    for (let i = 0; i < need.length; i += 100) {
      const chunk = need.slice(i, i + 100);
      const got = await tg.getByIds(chunk);
      F.add(got, { timeline: false });
      const gotIds = new Set(got.map((m) => m.id));
      F.markMissing(chunk.filter((id) => !gotIds.has(id)));
    }
    if (!F.hasHiddenUsers()) return;
  }
}

async function loadOlder() {
  if (loadingOlder || reachedStart()) return;
  loadingOlder = true;
  renderTopNote();
  try {
    const shown = F.state.view;
    await loadOlderRaw();
    await ensureParents();
    // The place is taken right before drawing (the feed may have been scrolled or a jump made while loading); a different stretch now is left alone.
    if (F.state.view !== shown) return;
    const prevHeight = list.scrollHeight;
    const prevTop = list.scrollTop;
    render();
    list.scrollTop = prevTop + (list.scrollHeight - prevHeight);
  } catch {} finally {
    loadingOlder = false;
    renderTopNote();
  }
}

// The totals count every message since their start: load the history that came while the app was closed.
// REQUEST BUDGET EXCEPTION: pages of 100 back to the start of the count or to the last message looked at; at most 10 pages,
// 40 once after the start of the count was moved earlier (the history since then is counted again); a load stopped by FLOOD_WAIT
// runs again after the wait with the same limit.
// Returns false only when FLOOD_WAIT stopped the load.
let catchingUp = false;
async function catchUpStats() {
  if (catchingUp) return true;
  catchingUp = true;
  try {
    F.tally();
    const since = F.statsSince();
    const upTo = F.statsUpTo();
    const midnight = new Date().setHours(0, 0, 0, 0) / 1000;
    let pages = 0;
    let loaded = false;
    const maxPages = store.get('statsBackfill') ? 40 : 10;
    while (!F.state.reachedStart && pages++ < maxPages && !tg.floodLeft()) {
      const oldest = F.get(F.state.minLoaded);
      // The counters at the bottom count what is loaded, so loading also goes back to today's midnight.
      const covered = F.state.minLoaded <= upTo || (oldest && oldest.date < since);
      if (covered && (!oldest || oldest.date < midnight)) break;
      await loadMainOlderRaw();
      loaded = true;
    }
    if (loaded) {
      await ensureParents();
      // The place is taken right before drawing, so a scroll or a jump made during the load stays; a jump stretch on screen does not move at all.
      const view = !!F.state.view;
      const prevHeight = list.scrollHeight;
      const prevTop = list.scrollTop;
      render();
      if (!view) list.scrollTop = prevTop + (list.scrollHeight - prevHeight);
      threads.check();
    }
    updateFabs();
    // Stopped by FLOOD_WAIT: the load is not finished, it runs again when the wait is over (catchUpAfterStart).
    if (tg.floodLeft()) return false;
    F.markStatsCovered();
    store.set('statsBackfill', false); // one attempt: a start date that cannot be reached does not repeat the load at every start
  } catch {} finally { catchingUp = false; }
  return !tg.floodLeft();
}

// The history for the totals after the start. If FLOOD_WAIT stopped it, it runs again after the wait.
let catchUpDone = false;
async function catchUpAfterStart() {
  if (!catchUpDone) catchUpDone = await catchUpStats();
  if (!catchUpDone) setTimeout(catchUpAfterStart, tg.floodLeft());
}

// Opened once with the link ending in #since=2026-12-02T15:17 (the time of this device): the count of the hidden starts from then
// (earlier or later than now); the new start goes to the shared file.
function applySinceLink() {
  const m = /^#since=(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})$/.exec(location.hash);
  if (!m) return;
  const sec = new Date(m[1]).getTime() / 1000;
  history.replaceState(null, '', location.pathname + location.search);
  if (sec > 0 && sec < Date.now() / 1000 && F.setStatsSince(sec)) shared.saveStats();
}

// A message opened by its link /#m=<id> (a right click on a found message, see the search): the app opens at that message.
// The same link opened again in this tab changes only the hash: no new load, so it is read on hashchange too.
function wireMessageLinks() {
  const fromHash = () => {
    const m = /^#m=(\d+)$/.exec(location.hash);
    if (!m) return;
    history.replaceState(null, '', location.pathname + location.search);
    jumpTo(Number(m[1]));
  };
  fromHash();
  addEventListener('hashchange', fromHash);
}

async function loadUnreadReactions() {
  try {
    const items = await tg.getUnreadReactions();
    F.setUnreadReactions(items);
    // The reacted message (and its chain) must be known to tell whether it is hidden.
    const need = items.map((x) => x.id).filter((id) => !F.has(id));
    if (need.length) F.add(await tg.getByIds(need), { timeline: false });
    await ensureParents();
  } catch {}
}

// ---------- rendering ----------

function topNote() {
  let el = msgsEl.querySelector('.top-note');
  if (!el) { el = document.createElement('div'); el.className = 'top-note'; }
  return el;
}

function renderTopNote() {
  const el = msgsEl.querySelector('.top-note');
  if (el) el.textContent = reachedStart() ? T.chatStart : loadingOlder ? T.loading : '';
}

// Group titles of admins and the owner, loaded once per start.
let ranks = {};
function rankOf(uid) {
  const r = ranks[uid];
  if (!r) return '';
  return r.rank || (r.owner ? T.rankOwner : T.rankAdmin);
}

// Own messages up to this id are read by someone: ✓✓ instead of ✓.
let outReadMax = 0;
function setOutRead(maxId) {
  if (maxId <= outReadMax) return;
  outReadMax = maxId;
  render();
}

// Hidden people are left out of the reactor avatars. When Telegram names every reactor (3 reactions or fewer), their reactions
// leave the number too, and a reaction put only by hidden people is not shown; with more, the number stays as Telegram counts it.
function withoutHidden(reactions) {
  return reactions.flatMap((r) => {
    if (!r.peers) return [r];
    const peers = r.peers.filter((p) => !F.isHiddenUser(p));
    if (!peers.length && !r.mine) return [];
    return [{ ...r, count: r.count - (r.peers.length - peers.length), peers: peers.length ? peers : null }];
  });
}

// A message posted by an anonymous admin carries no person: it shows as the group itself, as Telegram does.
const senderFor = (m) => F.senderOf(m) || (m.out ? '' : tg.chatId());
// People show their own photo; the group itself shows the group's photo, and so does a channel without one.
const avatarOf = (id, msgId) => {
  if (id === tg.chatId()) return tg.chatAvatar();
  if (tg.isChannelId(id)) return tg.avatar(id).then((url) => url || tg.chatAvatar());
  return tg.avatar(id, msgId);
};
const whoName = (id) => (id && id === tg.chatId() ? title() : tg.nameOf(id));

function ctxFor(m) {
  const pid = F.parentId(m);
  return {
    senderId: senderFor(m),
    nameOf: whoName,
    myName: tg.myName(),
    parentId: pid,
    parent: pid ? F.get(pid) : null,
    parentSender: pid && F.get(pid) ? senderFor(F.get(pid)) : '',
    parentMissing: pid ? F.isMissing(pid) : false,
    // The message answered is by a hidden person (the reply is visible only with «Hide replies» off or by the list): the quote shows a small 🗑️.
    // A hidden reply of a visible person is quoted as usual.
    quoteText: m.replyTo?.quote && m.replyTo.quoteText ? m.replyTo.quoteText : '',
    parentHidden: pid && F.get(pid) ? F.isHiddenUser(F.senderOf(F.get(pid))) : false,
    // The message answered is under the mask 🔒 in the feed (and not opened in this session): the quote shows 🔒 instead of its text.
    parentMasked: pid && F.get(pid)?.className === 'Message' ? F.isMasked(pid) && !revealed.has(pid) : false,
    reactions: withoutHidden(tg.reactionsOf(m)),
    lang: svcStrings,
    myId: tg.myId(),
    supergroup: tg.isSupergroup(),
    chatId: tg.chatId(),
    read: m.out && m.id <= outReadMax,
    rank: F.senderOf(m) ? rankOf(F.senderOf(m)) || tg.memberTagOf(m) : '',
    // A tag of a member who is not an admin is plain gray text; an admin's title is a plaque in the name color.
    rankPlain: !!F.senderOf(m) && !rankOf(F.senderOf(m)) && !!tg.memberTagOf(m),
    status: tg.statusOf(senderFor(m)),
    // On my own messages: the number of their visible direct replies (the button «@ N»).
    replies: m.out ? othersReplies(m.id).length : 0,
    // The source of a forward who is a hidden person shows only 🗑️, as a quote of a hidden person does.
    fwd: ((f) => (f && f.id && F.isHiddenUser(f.id) ? { hidden: true } : f))(tg.fwdInfo(m)),
  };
}

function sigOf(m, ctx) {
  return JSON.stringify([m.editDate, m.message, ctx.reactions, ctx.parent ? ctx.parent.id : 0, ctx.parentMissing, ctx.parentHidden, ctx.parentMasked, ctx.quoteText, ctx.read, ctx.rank, ctx.rankPlain, ctx.status, ctx.replies, tg.colorOf(ctx.senderId), ctx.nameOf(ctx.senderId), ctx.parent ? ctx.nameOf(senderFor(ctx.parent)) : '', ctx.fwd]);
}

const albumKind = (m) => { const k = mediaKind(m); return k === 'photo' || (k === 'video' && !attrOf(m, 'DocumentAttributeVideo')?.roundMessage); };
const attrOf = (m, name) => m.media?.document?.attributes?.find((a) => a.className === name);
const albumLead = new Map(); // id of a message drawn inside an album -> id of the message that draws the album

// A person known only from a reaction is drawn as «?» until Telegram names them: then the letter of the name takes its place.
function nameReactor(av) {
  const name = whoName(av.dataset.uid);
  if (name && av.textContent === '?') av.textContent = initial(name);
}
// The same under all the messages drawn, once a list of reactions has brought names; a photo that could not be asked before is asked again.
function nameReactors() {
  for (const av of msgsEl.querySelectorAll('.rav')) {
    if (av.textContent !== '?' || !whoName(av.dataset.uid)) continue;
    nameReactor(av);
    avatarOf(av.dataset.uid).then((url) => { if (url) { av.textContent = ''; av.style.backgroundImage = `url("${url}")`; } });
  }
}

function nodeFor(m, album = null) {
  const ctx = ctxFor(m);
  if (album) ctx.album = album;
  const masked = m.className === 'Message' && F.isMasked(m.id) && !revealed.has(m.id);
  const sig = sigOf(m, ctx) + (masked ? 'M' : '') + (album ? 'A' + album.map((x) => x.id).join(',') : '');
  const cached = nodes.get(m.id);
  if (cached && cached.sig === sig) return cached.el;
  if (m.media?.document && mediaKind(m) === 'sticker') CE.addDocs([m.media.document]);
  const el = masked ? maskEl(m, ctx) : buildMessage(m, ctx);
  el.querySelectorAll('.av, .rav, .fav[data-uid]').forEach((av) => {
    (av.classList.contains('fav') ? tg.avatar(av.dataset.uid) : avatarOf(av.dataset.uid, m.id)).then((url) => {
      if (url) { av.textContent = ''; av.style.backgroundImage = `url("${url}")`; } else if (av.classList.contains('rav')) nameReactor(av);
    });
  });
  for (const photo of el.querySelectorAll('.photo')) {
    const pid = Number(photo.dataset.mid || m.id);
    if (mediaUrls.has(pid)) setPhoto(photo, mediaUrls.get(pid));
    else mediaObserver.observe(photo);
  }
  // An album is read up to its last message once it is seen.
  if (album) el.dataset.last = String(Math.max(...album.map((x) => x.id)));
  readObserver.observe(el);
  if (cached) { readObserver.unobserve(cached.el); for (const x of cached.album || [m.id]) freeDoc(x); }
  nodes.set(m.id, { el, sig, album: album ? album.map((x) => x.id) : null });
  return el;
}

// A message the AI found to answer a hidden person: a bubble with a lock emoji; a tap opens the text.
function maskEl(m, ctx) {
  const el = document.createElement('div');
  el.dataset.id = m.id;
  el.className = 'msg masked ' + (m.out ? 'out' : 'in');
  const letter = [...(ctx.nameOf(ctx.senderId) || '?').trim()][0] || '?';
  const av = m.out ? '' : `<div class="av" data-uid="${esc(ctx.senderId)}" style="background-color:${nameColor(ctx.senderId)}">${esc(letter.toUpperCase())}</div>`;
  el.innerHTML = `${av}<div class="bubble">🔒</div>`;
  return el;
}

// Day pills and the unread divider are kept between redraws like the messages, so an unchanged feed is not touched.
const pills = new Map(); // day key -> pill
function pillFor(dk, date) {
  let pill = pills.get(dk);
  if (!pill) {
    pill = document.createElement('div');
    pill.className = 'pill';
    pills.set(dk, pill);
  }
  const label = dayLabel(date); // Today and Yesterday move at midnight
  if (pill.textContent !== label) pill.textContent = label;
  return pill;
}
let divider = null;
function dividerEl() {
  if (!divider) {
    divider = document.createElement('div');
    divider.className = 'divider';
    divider.textContent = T.unreadDivider;
  }
  return divider;
}

// Puts the feed in the wanted order touching only what changed: a new message is inserted, a gone one removed,
// the rest stays in place (a redraw of the whole list on every update was slow on a phone in a long session).
function patchChildren(parent, wanted) {
  const keep = new Set(wanted);
  let cur = parent.firstChild;
  for (const el of wanted) {
    while (cur && cur !== el && !keep.has(cur)) { const next = cur.nextSibling; cur.remove(); cur = next; }
    if (cur === el) { cur = cur.nextSibling; continue; }
    parent.insertBefore(el, cur);
  }
  while (cur) { const next = cur.nextSibling; cur.remove(); cur = next; }
}

function render({ stick = true } = {}) {
  // Nothing is drawn while the first load runs: a half-loaded feed would be scrolled and read in the wrong place.
  if (!feedReady) return;
  // Only the live tail sticks to the bottom; a jump stretch keeps its place.
  const keepBottom = stick && !F.state.view && atBottom();
  const children = [topNote()];
  let lastDay = null;
  const ids = F.shownIds();
  albumLead.clear();
  const visible = new Set();
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const m = F.get(id);
    // An album: the photos and videos sent together (one groupedId, one after another) are one bubble, drawn by the message
    // with the caption (or the first one); the others have no node of their own and point to it (albumLead).
    let album = null;
    if (m.groupedId && albumKind(m)) {
      album = [m];
      while (i + 1 < ids.length) {
        const n = F.get(ids[i + 1]);
        if (!n.groupedId || String(n.groupedId) !== String(m.groupedId) || !albumKind(n)) break;
        album.push(n);
        i++;
      }
      if (album.length < 2) album = null;
    }
    const lead = album ? album.find((x) => x.message) || album[0] : m;
    if (album) for (const x of album) albumLead.set(x.id, lead.id);
    const dk = dayKey(m.date);
    if (dk !== lastDay) {
      lastDay = dk;
      children.push(pillFor(dk, m.date));
    }
    if (album ? album.some((x) => x.id === dividerId) : id === dividerId) children.push(dividerEl());
    children.push(nodeFor(lead, album));
    visible.add(lead.id);
  }
  // Forget nodes of messages that are gone or hidden now.
  for (const [id, n] of nodes) {
    if (visible.has(id)) continue;
    readObserver.unobserve(n.el);
    nodes.delete(id);
    for (const x of n.album || [id]) freeDoc(x);
  }
  const used = new Set(children);
  for (const [dk, pill] of pills) if (!used.has(pill)) pills.delete(dk);
  patchChildren(msgsEl, children);
  renderTopNote();
  CE.hydrate(msgsEl);
  if (keepBottom) scrollToBottom();
  updateFabs();
  updateHeaderDate();
  refreshSelection();
}

// ---------- media ----------

function setPhoto(box, url) {
  box.innerHTML = '';
  const img = new Image();
  img.src = url;
  box.appendChild(img);
}

// A feed photo that did not load (it stays gray) tries again when it comes on screen again after leaving it, or on a tap.
function loadFeedPhoto(box) {
  const id = Number(box.dataset.mid || box.closest('[data-id]').dataset.id);
  const m = F.get(id);
  if (!m) return;
  delete box.dataset.failed;
  tg.downloadPhoto(m, feedPhotoSize(m.media.photo)?.type).then((buf) => {
    const url = URL.createObjectURL(new Blob([buf], { type: 'image/jpeg' }));
    mediaUrls.set(id, url);
    const live = box.isConnected ? box : msgsEl.querySelector(`.photo[data-mid="${id}"]`) || nodes.get(id)?.el.querySelector('.photo');
    if (live) setPhoto(live, url);
  }).catch((e) => {
    console.warn(`Photo of message ${id} did not load:`, e);
    if (!box.isConnected) return;
    box.dataset.failed = 'in';
    mediaObserver.observe(box);
  });
}

const mediaObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const box = e.target;
    if (box.dataset.failed) {
      if (!e.isIntersecting) box.dataset.failed = 'out';
      else if (box.dataset.failed === 'out') { mediaObserver.unobserve(box); loadFeedPhoto(box); }
      continue;
    }
    if (!e.isIntersecting) continue;
    mediaObserver.unobserve(box);
    loadFeedPhoto(box);
  }
}, { root: list, rootMargin: '400px' });

let resetZoom = () => {};
// The photos and videos of an album bubble, in their order (ids), for the viewer.
const albumOf = (msgEl) => [...msgEl.querySelectorAll('.album [data-mid]')].map((x) => Number(x.dataset.mid));
// The photos and videos of the album the viewer shows (ids), to go to the next and previous one (arrows, swipe); empty for a single one.
let viewerAlbum = [];
async function openPhoto(id, album = []) {
  viewerAlbum = album;
  const m = F.get(id);
  viewerId = id;
  // Each opening has its own number: a load that ends after another opening (even of the same message) is dropped.
  const seq = ++viewerSeq;
  const v = $('#viewer');
  resetZoom();
  v.innerHTML = '';
  if (viewerUrl) { URL.revokeObjectURL(viewerUrl); viewerUrl = null; }
  v.hidden = false;
  v.dataset.kind = mediaKind(m) === 'video' ? 'video' : 'photo';
  if (mediaKind(m) === 'video') { openVideo(v, id, m, seq); return; }
  if (mediaUrls.has(id)) { const i = new Image(); i.src = mediaUrls.get(id); fitPhoto(i, m); v.appendChild(i); }
  viewerButtons(v);
  try {
    const buf = await tg.downloadFull(m);
    if (v.hidden || seq !== viewerSeq) return;
    v.innerHTML = '';
    const img = new Image();
    if (viewerUrl) URL.revokeObjectURL(viewerUrl);
    viewerUrl = URL.createObjectURL(new Blob([buf], { type: 'image/jpeg' }));
    img.src = viewerUrl;
    fitPhoto(img, m);
    v.appendChild(img);
    viewerButtons(v);
  } catch (e) { console.warn(`Photo of message ${id} did not load in the viewer:`, e); }
}

// A video opens in the viewer as in Telegram: its small blurred picture first (with «Loading…»), then the video plays there with its controls.
// If the load fails, «Tap to load» on it loads it again.
async function openVideo(v, id, m, seq) {
  const va = attrOf(m, 'DocumentAttributeVideo');
  const fit = (el) => {
    if (!va?.w || !va?.h) return;
    const k = Math.min(1, v.clientWidth / va.w, v.clientHeight / va.h);
    el.style.width = Math.round(va.w * k) + 'px';
    el.style.height = Math.round(va.h * k) + 'px';
  };
  const thumb = videoThumb(m);
  if (thumb) { const i = new Image(); i.src = thumb; fit(i); v.appendChild(i); }
  const wait = document.createElement('button');
  wait.className = 'vload';
  wait.textContent = T.loading;
  v.appendChild(wait);
  viewerButtons(v);
  try {
    const buf = await tg.downloadFull(m);
    if (v.hidden || seq !== viewerSeq) return;
    v.innerHTML = '';
    if (viewerUrl) URL.revokeObjectURL(viewerUrl);
    viewerUrl = URL.createObjectURL(new Blob([buf], { type: m.media.document.mimeType || 'video/mp4' }));
    const vid = document.createElement('video');
    Object.assign(vid, { src: viewerUrl, controls: true, playsInline: true, autoplay: true });
    fit(vid);
    v.appendChild(vid);
    viewerButtons(v);
  } catch (e) {
    console.warn(`Video of message ${id} did not load in the viewer:`, e);
    if (wait.isConnected && seq === viewerSeq) { wait.textContent = T.tapToLoad; wait.dataset.retry = '1'; }
  }
}

// A photo in the viewer has its own size (of the full photo), never more than the screen: the small copy from the feed shown first
// has the same size, so nothing jumps when the full photo comes.
function fitPhoto(img, m) {
  const sizes = (m?.media?.photo?.sizes || []).filter((x) => x.w && x.h);
  if (!sizes.length) return;
  const big = sizes.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a));
  const v = $('#viewer');
  const k = Math.min(1, v.clientWidth / big.w, v.clientHeight / big.h);
  img.style.width = Math.round(big.w * k) + 'px';
  img.style.height = Math.round(big.h * k) + 'px';
}

// The viewer's buttons: × closes (also a zoomed photo), ‹ and › go to the previous and next photo of the album, shown only when there is one.
function viewerButtons(v) {
  const i = viewerAlbum.indexOf(viewerId);
  const b = (cls, step, text) => { const x = document.createElement('button'); x.className = 'vb ' + cls; x.dataset.step = step; x.textContent = text; v.appendChild(x); };
  b('vx', 0, '×');
  if (i > 0) b('vp', -1, '‹');
  if (i >= 0 && i < viewerAlbum.length - 1) b('vn', 1, '›');
}

// The full photo is released when the viewer closes: a phone keeps only a few of them in memory.
let viewerUrl = null;
let viewerId = 0;
let viewerSeq = 0;
function stepViewer(step) {
  const i = viewerAlbum.indexOf(viewerId);
  if (i < 0 || $('#viewer').hidden) return;
  const next = viewerAlbum[i + step];
  if (next) openPhoto(next, viewerAlbum);
}
function closeViewer() {
  const v = $('#viewer');
  resetZoom();
  v.hidden = true;
  v.querySelector('video')?.pause();
  v.innerHTML = '';
  if (viewerUrl) { URL.revokeObjectURL(viewerUrl); viewerUrl = null; }
}

// A loaded video or file is released when its message leaves the feed or is drawn again (it then shows «Tap to load» again).
function freeDoc(id) {
  if (!docUrls.has(id)) return;
  URL.revokeObjectURL(docUrls.get(id));
  docUrls.delete(id);
}

async function openDoc(box, id) {
  if (box.dataset.loaded) {
    // A round video has no controls: a tap pauses and resumes it.
    const rv = box.classList.contains('round') && box.querySelector('video');
    if (rv) { if (rv.paused) rv.play().catch(() => {}); else rv.pause(); }
    return;
  }
  box.dataset.loaded = '1';
  const m = F.get(id);
  const kind = box.dataset.kind;
  const small = box.querySelector('small');
  if (small) small.textContent = T.loading;
  try {
    const buf = await tg.downloadFull(m);
    const mime = m.media.document.mimeType || 'application/octet-stream';
    // The message left the feed or was drawn again while loading: nothing shows this file any more.
    if (!box.isConnected) return;
    const url = URL.createObjectURL(new Blob([buf], { type: mime }));
    freeDoc(id);
    docUrls.set(id, url);
    box.innerHTML = '';
    box.classList.remove('vid');
    if (!box.classList.contains('round')) box.style.aspectRatio = '';
    if (kind === 'video') {
      const v = document.createElement('video');
      Object.assign(v, { src: url, controls: !box.classList.contains('round'), playsInline: true, autoplay: true, loop: box.classList.contains('round') });
      box.appendChild(v);
    } else if (kind === 'voice') {
      const a = document.createElement('audio');
      Object.assign(a, { src: url, controls: true, autoplay: true });
      box.appendChild(a);
    } else {
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName(m);
      a.textContent = '📄 ' + fileName(m);
      box.appendChild(a);
      a.click();
    }
  } catch (e) {
    console.warn(`File of message ${id} did not load:`, e);
    delete box.dataset.loaded;
    if (small) small.textContent = T.tapToLoad;
  }
}

// ---------- read tracking and counters ----------

const visibleNow = new Set();
let readTimer = null;

const readObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const id = Number(e.target.dataset.last || e.target.dataset.id);
    if (e.isIntersecting) visibleNow.add(id); else visibleNow.delete(id);
  }
  scheduleRead();
}, { root: list, threshold: 0.6 });

function scheduleRead() {
  clearTimeout(readTimer);
  readTimer = setTimeout(applyRead, 600);
}

// A second after the feed stops scrolling, the reactions of the messages on screen are asked anew in one request;
// not while the previous one is still waiting, nor while Telegram asks to wait (FLOOD_WAIT).
let reactionsTimer = null;
let reactionsBusy = false;
let reactionsPausedUntil = 0;
function scheduleReactions() {
  clearTimeout(reactionsTimer);
  reactionsTimer = setTimeout(refreshReactions, 1000);
}
async function refreshReactions() {
  if (reactionsBusy || !feedReady || document.visibilityState !== 'visible' || $('#chat').hidden || Date.now() < reactionsPausedUntil) return;
  const box = list.getBoundingClientRect();
  const ids = new Set();
  for (const el of msgsEl.querySelectorAll('[data-id]')) {
    const r = el.getBoundingClientRect();
    if (r.bottom < box.top || r.top > box.bottom) continue;
    ids.add(Number(el.dataset.id));
    el.querySelectorAll('[data-mid]').forEach((x) => ids.add(Number(x.dataset.mid)));
  }
  const onScreen = [...ids].filter((id) => id > 0 && F.get(id)?.className === 'Message');
  if (!onScreen.length) return;
  reactionsBusy = true;
  try {
    const got = await tg.messagesReactions(onScreen);
    for (const { id, reactions } of got) F.updateMessageReactions(id, reactions, tg.unreadReactionsOf(reactions));
    if (got.length) render();
  } catch (e) {
    if (/^FLOOD/.test(e?.errorMessage || '')) reactionsPausedUntil = Date.now() + (e.seconds || 60) * 1000;
  } finally {
    reactionsBusy = false;
  }
}

// The page was hidden with the feed at its bottom: messages that came meanwhile are not to be marked read at once.
let hiddenAtBottom = false;
let hiddenTop = 0; // the newest loaded message when the page was hidden
let returning = false; // the catch-up after coming back runs; reading waits for it

// Back after a break longer than 10 minutes: the feed opens as at start, wherever it was left (a jump stretch, a place higher up):
// on the first unread message at the top of the screen with the divider above it, or at the very bottom; held there until the first touch.
const LONG_BREAK = 10 * 60 * 1000;
let hiddenSince = 0;
let jumps = 0; // jumps made so far (jumpTo): a jump made after the return wins over the opening after a break
async function openAfterBreak(jumpsAtReturn) {
  if (!feedReady || jumps !== jumpsAtReturn) return;
  returnId = null;
  F.state.view = null;
  // As at start: the history is loaded back to the first unread message (a feed started anew after a long absence has only the fresh ones).
  let pages = 0;
  try {
    while (jumps === jumpsAtReturn && !F.state.reachedStart && F.state.minLoaded > F.state.readMax + 1 && pages++ < 10) await loadOlderRaw();
    await ensureParents();
  } catch {}
  if (jumps !== jumpsAtReturn) return;
  const first = F.visibleIds().find((id) => id > F.state.readMax && !F.get(id).out);
  dividerId = first || null;
  render({ stick: false });
  const d = msgsEl.querySelector('.divider');
  if (d) { d.scrollIntoView({ block: 'start' }); holdDivider(); } else { scrollToBottom(); holdBottom(); }
  updateFabs();
}

// After coming back: if messages of others came while the page was hidden, the divider goes before the first unread one and the feed opens on it.
function showReturnUnread() {
  if (F.state.view || F.maxId() <= hiddenTop) return;
  const first = F.visibleIds().find((id) => id > F.state.readMax && !F.get(id).out);
  if (!first || !F.visibleIds().some((id) => id > hiddenTop && id > F.state.readMax && !F.get(id).out)) return;
  dividerId = first;
  render({ stick: false });
  msgsEl.querySelector('.divider')?.scrollIntoView({ block: 'start' });
  updateFabs();
}

// Marks as read what has been on screen; at the very bottom everything, hidden messages included.
function applyRead() {
  if (!feedReady || returning || document.visibilityState !== 'visible' || $('#chat').hidden) return;
  const c = F.counters();
  const seenM = c.mentions.filter((id) => visibleNow.has(id));
  if (seenM.length) F.markMentionsSeen(seenM);
  const seenR = c.reactions.filter((id) => visibleNow.has(id));
  if (seenR.length) F.markReactionsSeen(seenR);
  let target = Math.max(0, ...visibleNow);
  if (atBottom() && !F.state.view) target = Math.max(target, F.maxId());
  if (target > F.state.readMax) {
    F.state.readMax = target;
    tg.readHistory(target).catch(() => {});
  }
  // The unread divider goes once everything under it is read and the feed is at the bottom, when it has left the screen
  // (while it is still in sight it stays, so a few unread messages that fit on one screen keep it; with it above the screen nothing visible moves).
  if (dividerId && !F.state.view && atBottom() && F.state.readMax >= F.maxId()) {
    const d = msgsEl.querySelector('.divider');
    if (!d || d.getBoundingClientRect().bottom <= list.getBoundingClientRect().top) { dividerId = null; render(); }
  }
  // Once every reaction is looked at (or hidden), clear them on the server too.
  if (!F.counters().reactions.length && F.hasServerUnreadReactions()) {
    F.setUnreadReactions([]);
    tg.readReactions().catch(() => {});
  }
  updateFabs();
}

function setFab(id, count, show) {
  const b = $(id);
  b.hidden = !show;
  b.querySelector('i').textContent = count ? String(count) : '';
}

let unreadCount = 0; // from the last count
// The down arrow has no number: the unread messages have their own green button with the number (#fab-unread).
const updateDownFab = () => setFab('#fab-down', 0, !!F.state.view || !atBottom() || !!returnId);
function updateUnreadFab() {
  const b = $('#fab-unread');
  b.hidden = !unreadCount;
  b.querySelector('span').textContent = unreadCount ? String(unreadCount) : '';
}

function updateFabs() {
  if (F.tally()) shared.saveStats();
  const c = F.counters();
  setFab('#fab-day', c.day, c.day > 0);
  setFab('#fab-mine', c.mine, F.getShowMine() && c.mine > 0);
  if (recent && !$('#settings').hidden) renderRecent(); // the numbers of Recent follow the new messages while the settings are open
  setFab('#fab-hm', c.hidden, c.hidden > 0);
  setFab('#fab-hr', c.hiddenReplies, c.hiddenReplies > 0);
  setFab('#fab-reactions', c.reactions.length, c.reactions.length > 0);
  setFab('#fab-mentions', c.mentions.length, c.mentions.length > 0);
  unreadCount = c.unread.length;
  updateDownFab();
  updateUnreadFab();
  // The tab: «@N name» while there are unread replies and mentions (the number of @), else «(N) name» with the unread messages.
  document.title = c.mentions.length ? `@${c.mentions.length} ${title()}` : c.unread.length ? `(${c.unread.length}) ${title()}` : title();
  if ('setAppBadge' in navigator) {
    (c.unread.length ? navigator.setAppBadge(c.unread.length) : navigator.clearAppBadge()).catch(() => {});
  }
}

// ---------- date in the header ----------

// The day of the topmost message on screen, in the same words as the day pills in the feed.
let dateFrame = 0;
function updateHeaderDate() {
  if (dateFrame) return;
  dateFrame = requestAnimationFrame(() => {
    dateFrame = 0;
    const top = list.getBoundingClientRect().top;
    let label = '';
    for (const el of msgsEl.children) {
      if (!el.dataset.id) continue;
      if (el.getBoundingClientRect().bottom > top) {
        const m = F.get(Number(el.dataset.id));
        if (m) label = dayLabel(m.date);
        break;
      }
    }
    $('#hdr-date').textContent = label;
  });
}

// ---------- pinned messages ----------

let pinned = []; // newest first
// Telegram gives 100 pinned messages per request: the first page loads with the chat, the next ones when the open list is scrolled to its end.
let pinnedTotal = 0;
let pinnedNext = 0; // offset id of the next page, 0 when there is none
let pinnedLoading = false;

async function loadPinned() {
  try {
    const r = await tg.getPinned();
    pinned = r.list;
    pinnedTotal = r.total;
    pinnedNext = r.full ? r.lastId : 0;
  } catch { return; }
  renderPinbar();
}

async function loadMorePinned() {
  if (!pinnedNext || pinnedLoading) return;
  pinnedLoading = true;
  try {
    const r = await tg.getPinned(pinnedNext);
    const have = new Set(pinned.map((m) => m.id));
    pinned = pinned.concat(r.list.filter((m) => !have.has(m.id)));
    pinnedNext = r.full && r.lastId && r.lastId < pinnedNext ? r.lastId : 0;
  } catch { pinnedNext = 0; }
  pinnedLoading = false;
  const box = $('#pinlist');
  if (!box.hidden && box.dataset.pinned) { const top = box.scrollTop; openPinlist(); box.scrollTop = top; }
}

// The bar shows the latest pinned message; a tap opens the list of all of them.
function renderPinbar() {
  const bar = $('#pinbar');
  if (!pinned.length) { bar.hidden = true; closePinlist(); return; }
  bar.querySelector('b').textContent = svcStrings.PinnedMessage || '';
  // The small picture of a pinned photo, video or link preview stands at the left, as in Telegram; beside a picture only the text
  // of the message (no word Video), as in the lists.
  const th = rowThumb(pinned[0]);
  const own = (pinned[0].message || '').replace(/\s+/g, ' ').slice(0, 120);
  bar.querySelector('.pin-t span').textContent = th && mediaKind(pinned[0]) !== 'file' ? own : snippet(pinned[0]);
  const img = bar.querySelector('.pin-th');
  img.hidden = !th;
  if (th) img.src = th;
  const count = Math.max(pinnedTotal, pinned.length);
  bar.querySelector('.pin-n').textContent = count > 1 ? String(count) : '';
  bar.hidden = false;
  if (!$('#pinlist').hidden) openPinlist();
}

// A dropdown of messages under the header: the pinned ones, or my messages of today (title and time instead of the date).
function openPinlist(msgs = pinned, title = svcStrings.PinnedMessages || '', withTime = false, full = false, clickable = !full) {
  const box = $('#pinlist');
  box.classList.toggle('full', full);
  box.classList.toggle('static', !clickable);
  box.innerHTML = (title ? `<h4>${esc(title)}</h4>` : '') + msgs.map((m) => {
    const uid = senderFor(m);
    const when = withTime ? new Date(m.date * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : dayLabel(m.date);
    const go = clickable ? ` data-id="${m.id}"` : '';
    // In the list of my messages of today (with the time): «@ N» after the time opens the window of the replies.
    const n = withTime && !full && m.out ? othersReplies(m.id).length : 0;
    const rpl = n ? ` <span class="rpl" data-replies="${m.id}">@ ${n}</span>` : '';
    return `<button class="pr"${go}><span class="av" data-uid="${esc(uid)}" style="background-color:${nameColor(uid)}"></span><span class="pr-t"><small>${esc(when)}${rpl}</small>${rowContent(m, full)}</span></button>`;
  }).join('');
  box.querySelectorAll('.av').forEach((av) => {
    avatarOf(av.dataset.uid)
      .then((url) => { if (url) av.style.backgroundImage = `url("${url}")`; });
  });
  box.hidden = false;
  // The list of the pinned ones loads the next page when it is scrolled near its end.
  if (msgs === pinned) {
    box.dataset.pinned = '1';
    box.onscroll = () => { if (box.scrollTop + box.clientHeight > box.scrollHeight - 300) loadMorePinned(); };
    if (box.scrollHeight <= box.clientHeight) loadMorePinned();
  } else {
    delete box.dataset.pinned;
    box.onscroll = null;
  }
}

// A window with a list of messages (from the settings or from the three leaders of Recent); a row leads to the message in the chat.
// withNames: the line shows the author before the date.
// title: a heading above the list; onRow(id): what a row does instead of leading to the message (the window is closed first when it returns true).
function openMessageList(msgs, readOnly, withNames, title = '', onRow = null) {
  if (!msgs.length) return;
  const sheet = $('#sheet');
  sheet.classList.add('dlg');
  sheet.innerHTML = (title ? `<h4>${esc(title)}</h4>` : '') + '<div class="from-list">' + msgs.map((m) => {
    const uid = senderFor(m);
    const clock = new Date(m.date * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    const at = `${dayLabel(m.date)} ${clock}`;
    const when = withNames ? `${(m.out ? tg.myName() : whoName(uid)) || ''} · ${at}` : at;
    return `<button class="pr"${readOnly ? '' : ` data-id="${m.id}"`}><span class="av" data-uid="${esc(uid)}" style="background-color:${nameColor(uid)}"></span><span class="pr-t"><small>${esc(when)}</small>${listRow(m, true)}</span></button>`;
  }).join('') + `</div><div class="btns"><button data-x="x">${esc(T.cancel)}</button></div>`;
  sheet.querySelectorAll('.av').forEach((av) => { avatarOf(av.dataset.uid).then((url) => { if (url) av.style.backgroundImage = `url("${url}")`; }); });
  $('#overlay').hidden = false;
  sheet.hidden = false;
  const close = () => {
    sheet.onclick = null;
    sheet.hidden = true;
    sheet.classList.remove('dlg');
    $('#overlay').hidden = true;
  };
  sheet.onclick = (e) => {
    const row = e.target.closest('.pr[data-id]');
    if (row && onRow && !onRow(Number(row.dataset.id))) return;
    if (row) {
      close();
      $('#settings').hidden = true;
      $('#chat').hidden = false;
      jumpTo(Number(row.dataset.id));
    } else if (e.target.closest('[data-x]')) close();
  };
}

// The visible direct replies to a message, my own replies left out.
const othersReplies = (id) => F.repliesTo(id).filter((x) => F.get(x) && !F.get(x).out);

// The window of the replies to one of my messages (the button «@ N» on it). A message of the live tail has all its replies loaded;
// one far above it (after a jump) asks Telegram for its reply thread first. On a computer a row opens the reply in a new tab
// of the app (the link #m=<id>) and the window stays; on a phone it closes the window and goes to the reply in this feed.
async function openReplies(id) {
  if (id < F.state.minLoaded) {
    try {
      const got = await tg.getReplies(id);
      if (got.length) { F.add(got, { timeline: false }); await ensureParents(); }
    } catch {}
  }
  const list = othersReplies(id).map((x) => F.get(x));
  openMessageList(list, false, true, T.replies, (rid) => {
    if (coarse) return true;
    window.open(location.pathname + location.search + '#m=' + rid, '_blank', 'noopener');
    return false;
  });
}

// ---------- Recent (settings): Today, Yesterday, Week ----------

const DAY_S = 86400;
const dayStart = (offset) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + offset); return d.getTime() / 1000; };
const PERIODS = {
  today: () => [dayStart(0), Infinity],
  yesterday: () => [dayStart(-1), dayStart(0)],
  week: () => [dayStart(-7), dayStart(0)],
};
const PERIOD_WORD = { today: 'today', yesterday: 'yesterday', week: 'during the week' };
let recentPeriod = 'today';
let recent = null; // the counters of the chosen period
let weekPromise = null; // the load of the earlier days: one at a time, shared by every wait
let renderSeq = 0;
let avatarSeq = 0;

// The days before today are loaded outside the feed (the feed does not grow): pages of 100 back to the start of the week.
// REQUEST BUDGET EXCEPTION: up to 30 pages once, only when Yesterday or Week is chosen in the settings.
function loadWeek() {
  if (weekPromise) return weekPromise;
  weekPromise = (async () => {
    const from = dayStart(-7);
    let offset = Number.isFinite(F.state.minLoaded) ? F.state.minLoaded : 0;
    for (let page = 0; page < 30; page++) {
      const oldest = F.get(offset);
      if (oldest && oldest.date < from) break;
      const batch = await tg.getHistory({ offsetId: offset, limit: 100 });
      if (!batch.length) break;
      F.add(batch, { timeline: false });
      offset = Math.min(...batch.map((m) => m.id));
      if (batch.length < 100 || batch.some((m) => m.date < from)) break;
    }
    await ensureParents();
    return true;
  })().catch(() => { weekPromise = null; return false; });
  return weekPromise;
}

// Blank rows while the numbers of a period are not ready: no half-counted numbers.
function clearRecent() {
  recent = null;
  for (const id of ['#td-day', '#td-top', '#td-mine', '#td-hm']) $(id).hidden = true;
}

function renderRecent() {
  const [from, to] = PERIODS[recentPeriod]();
  const c = F.periodStats(from, to, tg.chatId());
  recent = c;
  const when = PERIOD_WORD[recentPeriod];
  const rows = [
    ['#td-day', c.day],
    ['#td-mine', c.mine], ['#td-hm', c.hidden],
  ];
  for (const [id, n] of rows) {
    $(id).querySelector('b').textContent = n ? String(n) : '';
    $(id).hidden = !n;
  }
  // The share of the hidden messages in all messages of the period: after the words, as in the settings.
  const pct = (n) => (n && c.day ? ` (${Math.round((n / c.day) * 100)}%)` : '');
  $('#td-hm .lbl').textContent = T.lblHm + pct(c.hidden);
  for (const [id, f] of [['#td-top', T.avgTop]]) {
    const text = f(when);
    $(id).querySelector('.hint').textContent = text;
    $(id).title = text;
  }
  // The three most active authors: avatar and number each; a tap on one opens his messages of the period.
  const seq = ++avatarSeq;
  $('#td-top').hidden = !c.tops.length;
  $('#td-top').querySelectorAll('.lead').forEach((el, i) => {
    const t = c.tops[i];
    el.hidden = !t;
    if (!t) return;
    const [who, n] = t;
    el.dataset.who = who;
    el.querySelector('b').textContent = String(n);
    const av = el.querySelector('.av');
    const uid = who === 'me' ? tg.myId() : who === 'chat' ? tg.chatId() : who;
    av.style.backgroundImage = '';
    av.style.backgroundColor = nameColor(uid);
    // No picture: the first letter of the name, as on the avatars in the chat.
    av.textContent = [...((who === 'me' ? tg.myName() : whoName(uid)) || '?').trim()][0]?.toUpperCase() || '?';
    avatarOf(uid).then((url) => { if (url && seq === avatarSeq) { av.textContent = ''; av.style.backgroundImage = `url("${url}")`; } });
  });
}

async function showRecent() {
  const seq = ++renderSeq;
  if (recentPeriod !== 'today') {
    clearRecent();
    const ok = await loadWeek();
    if (seq !== renderSeq || !ok) return;
  }
  renderRecent();
}

const periodMessages = (ids) => ids.map((id) => F.get(id)).filter(Boolean);

function wireRecent() {
  $('#recent-period').addEventListener('change', (e) => { recentPeriod = e.target.value; showRecent(); });
  $('#td-day').addEventListener('click', () => {
    if (!recent?.firstDay) return;
    $('#settings').hidden = true;
    $('#chat').hidden = false;
    jumpTo(recent.firstDay);
  });
  $('#td-top').addEventListener('click', (e) => {
    const who = e.target.closest('.lead')?.dataset.who;
    if (who) openMessageList(periodMessages(recent.dayIds).filter((m) => F.authorKey(m) === who), false, 'author');
  });
  $('#td-mine').addEventListener('click', () => openMessageList(periodMessages(recent?.mineIds || [])));
  // The explanation of the row of the three leaders shows under it on a long press.
  const toggleHint = (row) => { const h = row.querySelector('.hint'); if (h) h.hidden = !h.hidden; };
  longPress($('#settings'), '#td-top', toggleHint);
}

function closePinlist() {
  $('#pinlist').hidden = true;
}

// After a jump the message is kept at the top while what is around it loads (older messages, photos, link previews, stickers, reactions):
// every change of the feed's size puts it back. The hold has no time limit (a phone may load for long, and iPhone browsers do not keep the
// scroll place themselves); the first touch of the feed by hand (wheel, touch, keys, mouse) ends it.
// After the chat opens at its end, the feed is held at the very bottom the same way, while reactions, quotes and avatars are drawn
// under the last message, so it is shown whole.
let hold = null;
const feedSize = new ResizeObserver(() => {
  if (!hold) return;
  if (hold.bottom) scrollToBottom();
  else if (hold.divider) msgsEl.querySelector('.divider')?.scrollIntoView({ block: 'start' });
  else nodes.get(hold.id)?.el?.scrollIntoView({ block: 'start' });
});
function holdAt(id) {
  hold = { id };
  feedSize.observe(msgsEl);
}
function holdDivider() {
  hold = { divider: true };
  feedSize.observe(msgsEl);
  feedSize.observe(list);
}
function holdBottom() {
  hold = { bottom: true };
  feedSize.observe(msgsEl);
  feedSize.observe(list);
}
const letGo = () => { hold = null; };
for (const ev of ['wheel', 'touchstart', 'keydown', 'mousedown']) addEventListener(ev, letGo, { passive: true, capture: true });
// The hold at the bottom or at the divider ends when the page is hidden, so the return to the page can show the unread divider.
document.addEventListener('visibilitychange', () => { if (document.hidden && (hold?.bottom || hold?.divider)) letGo(); });

async function jumpTo(id) {
  // A jump (even one still loading) wins over the opening after a break, also one made while the page is hidden.
  hiddenSince = 0;
  jumps++;
  const v = F.state.view;
  const loaded = id >= F.state.minLoaded || (v && id >= v.min && id <= v.max);
  if (!loaded) {
    try { await openViewAt(id); } catch { return; }
  }
  await ensureParents();
  render();
  // A message inside an album is shown by the album's bubble.
  id = albumLead.get(id) || id;
  const el = nodes.get(id)?.el;
  if (!el) return;
  // The message goes first at the top of the feed (as far as the loaded messages below it let it).
  el.scrollIntoView({ block: 'start' });
  // A jump made while the page is hidden is where the feed should be on return, not the unread divider.
  hiddenAtBottom = false;
  holdAt(id);
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
}

// ---------- search ----------

let searchSeq = 0;
let searchTimer = null;
let searchFrom = null; // { id, name } when looking only at one person's messages

function openSearch() {
  $('#chat').classList.add('searching');
  $('#search-input').hidden = false;
  $('#search-x').hidden = false;
  $('#search-btn').hidden = true;
  $('#search-from').hidden = false;
  searchFrom = null;
  $('#search-input').value = '';
  $('#search-input').focus();
}

function closeSearch() {
  searchSeq++;
  $('#chat').classList.remove('searching');
  $('#search-input').hidden = true;
  $('#search-x').hidden = true;
  $('#search-btn').hidden = false;
  $('#search-from').hidden = true;
  searchFrom = null;
  $('#search-res').hidden = true;
  $('#search-head').innerHTML = '';
  $('#search-list').innerHTML = '';
}

// Like Telegram: pick a person, then the search shows only their messages.
async function pickSearchAuthor() {
  const sheet = $('#sheet');
  sheet.classList.add('dlg');
  sheet.innerHTML = `<h4>${esc(T.showFrom)}</h4><input id="from-q" type="search" autocomplete="off"><div id="from-list" class="from-list"></div><div class="btns"><button data-x="cancel">${esc(T.cancel)}</button></div>`;
  $('#overlay').hidden = false;
  sheet.hidden = false;
  const list = sheet.querySelector('#from-list');
  let seq = 0;
  const load = async () => {
    const my = ++seq;
    try {
      const query = sheet.querySelector('#from-q').value.trim();
      const members = (await tg.searchMembers(query.replace(/^@/, ''))).filter((u) => !F.isHiddenUser(u.id));
      // The group itself: that is how an anonymous admin's messages are signed.
      if (nameMatches(title(), query)) members.unshift({ id: tg.chatId(), name: title(), username: '' });
      if (my !== seq) return;
      list.innerHTML = members.map((u) => `<button class="row from-row" data-uid="${esc(u.id)}" data-name="${esc(u.name)}"><span class="rav-big" data-uid="${esc(u.id)}" style="background-color:${nameColor(u.id)}">${esc(([...u.name.trim()][0] || '?').toUpperCase())}</span><span><b>${esc(u.name)}</b>${u.username ? `<small data-tg="${esc(u.username)}">@${esc(u.username)}</small>` : ''}</span></button>`).join('');
      list.querySelectorAll('.rav-big').forEach((av) => avatarOf(av.dataset.uid).then((url) => { if (url) { av.textContent = ''; av.style.backgroundImage = `url("${url}")`; } }));
    } catch {}
  };
  let t = null;
  sheet.querySelector('#from-q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 300); });
  sheet.onclick = (e) => {
    if (e.target.closest('[data-x="cancel"]')) { sheet.onclick = null; closeFloating(); return; }
    const tgl = e.target.closest('[data-tg]');
    if (tgl) { location.href = `tg://resolve?domain=${tgl.dataset.tg}`; return; }
    const r = e.target.closest('.from-row');
    if (!r) return;
    sheet.onclick = null;
    searchFrom = { id: r.dataset.uid, name: r.dataset.name };
    closeFloating();
    // Someone not known in this session: the username brings their access hash.
    const uid = r.dataset.uid;
    (tg.isKnown(uid) ? Promise.resolve() : tg.knowAuthor(uid, r.querySelector('[data-tg]')?.dataset.tg)).finally(runSearch);
  };
  load();
  sheet.querySelector('#from-q').focus();
}

// A row of a list (search, the window «Replies», Recent): a message under the mask 🔒 in the feed (and not opened in this session) shows 🔒 instead of its text and picture.
const listRow = (m, full = false) => (F.isMaskedMessage(m) && !revealed.has(m.id) ? '<span class="rt"><span class="rtx">🔒</span></span>' : rowContent(m, full));
const searchRow = (m) => `<button class="sr" data-id="${m.id}"><b>${esc(m.out ? tg.myName() : whoName(senderFor(m)))}</b><small>${esc(dayLabel(m.date))} ${new Date(m.date * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</small>${listRow(m)}</button>`;
const searchVisible = (list) => list.filter((m) => !F.isHiddenUser(F.senderOf(m)) && !(F.has(m.id) && F.isHidden(m.id)));
let searchMore = null; // { q, from, offsetId } while there may be older results
let searchLoading = false;

async function runSearch() {
  const q = $('#search-input').value.trim();
  const box = $('#search-res');
  const seq = ++searchSeq;
  searchMore = null;
  if (!q && !searchFrom) { box.hidden = true; $('#search-list').innerHTML = ''; return; }
  try {
    const r = await tg.searchMessages(q, { fromId: searchFrom?.id });
    const found = searchVisible(r.list);
    if (seq !== searchSeq) return;
    $('#search-head').innerHTML = (searchFrom ? `<div class="from-chip"><span>${esc(T.from + searchFrom.name)}</span><button id="from-x">✕</button></div>` : '')
      + `<div class="found-n">${esc(T.foundCount + r.total)}</div>`;
    $('#search-list').innerHTML = found.length
      ? found.map(searchRow).join('')
      : `<div class="sr-none">${esc(T.nothingFound)}</div>`;
    if (!found.length) $('#search-head').querySelector('.found-n')?.remove();
    if (r.rawCount >= 50) searchMore = { q, from: searchFrom?.id, offsetId: r.lastId };
    box.hidden = false;
    box.scrollTop = 0;
    fillSearch(seq);
  } catch {}
}

// While the list is at its end (also when the rows shown, the hidden ones left out, do not fill it and there is nothing to scroll), the next page is loaded, at most 20 pages in a row.
async function fillSearch(seq) {
  const box = $('#search-res');
  for (let page = 0; page < 20 && searchMore && seq === searchSeq && box.scrollTop + box.clientHeight >= box.scrollHeight - 200; page++) {
    const before = searchMore;
    await searchNextPage();
    if (searchMore === before) break;
  }
}

// REQUEST BUDGET EXCEPTION: the next 50 results, when the list of results is scrolled to its end.
async function searchNextPage() {
  if (!searchMore || searchLoading) return;
  searchLoading = true;
  const seq = searchSeq;
  const more = searchMore;
  try {
    const r = await tg.searchMessages(more.q, { fromId: more.from, offsetId: more.offsetId });
    if (seq !== searchSeq) return;
    const rows = searchVisible(r.list);
    if (rows.length) $('#search-list').querySelector('.sr-none')?.remove();
    $('#search-list').insertAdjacentHTML('beforeend', rows.map(searchRow).join(''));
    searchMore = r.rawCount >= 50 ? { ...more, offsetId: r.lastId } : null;
  } catch {} finally { searchLoading = false; }
}

// ---------- reactions ----------

function myKeys(m) {
  return tg.reactionsOf(m).filter((r) => r.mine).sort((a, b) => a.order - b.order).map((r) => r.key);
}

async function toggleReaction(id, key) {
  const m = F.get(id);
  if (!m) return;
  const mine = myKeys(m);
  let next = mine.includes(key) ? mine.filter((k) => k !== key) : [...mine, key];
  const limit = tg.isPremium() ? MAX_MY_REACTIONS : 1;
  if (next.length > limit) next = next.slice(-limit);
  try {
    const reactions = await tg.setReactions(id, next);
    if (reactions) {
      F.updateMessageReactions(id, reactions, tg.unreadReactionsOf(reactions));
      render();
    }
  } catch {}
}

// Time of a reaction worded as Telegram Android does it, with its own strings.
function reactedAt(ts) {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const now = new Date();
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
  const f = (key, ...a) => (svcStrings[key] || '').replace(/%(\d)\$s/g, (_, n) => a[n - 1]);
  if (days === 0) return f('TodayAtFormattedWithToday', time);
  if (days === 1) return f('YesterdayAtFormatted', time);
  const date = d.getFullYear() === now.getFullYear()
    ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    : d.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit' }).replace(/\//g, '.');
  return f('formatDateAtTime', date, time);
}

const HEART = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.9a4.3 4.3 0 0 1 7.5 2.6c0 5.4-7.5 10-7.5 10z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';

// Rows "avatar, name, time of the reaction, emoji" for the window and for the expanded menu.
function reactorsHtml(rows) {
  return rows.map((r) => `<div class="row who"><span class="av" data-uid="${esc(r.id)}" style="background-color:${nameColor(r.id)}">${esc([...(r.name || '?')][0])}</span><span class="wt"><b>${esc(r.name)}</b><small>${HEART}${esc(reactedAt(r.date))}</small></span><span class="r">${reactionIcon(r.key)}</span></div>`).join('');
}

function hydrateReactors(root, id) {
  root.querySelectorAll('.av').forEach((av) => {
    avatarOf(av.dataset.uid, id).then((url) => { if (url) { av.textContent = ''; av.style.backgroundImage = `url("${url}")`; } });
  });
  CE.hydrate(root);
}

async function showWhoReacted(id) {
  try {
    const rows = (await tg.getReactionsList(id)).filter((r) => !F.isHiddenUser(r.id));
    nameReactors();
    const sheet = $('#sheet');
    sheet.classList.add('whopop');
    sheet.innerHTML = reactorsHtml(rows);
    hydrateReactors(sheet, id);
    $('#overlay').hidden = false;
    sheet.hidden = false;
  } catch {}
}

// ---------- profile card ----------

// Photo, name, @username and a private note kept on this device; the note saves as it is typed.
async function openProfile(uid, x, y) {
  const sheet = $('#sheet');
  sheet.classList.add('pop');
  const name = tg.nameOf(uid);
  const user = tg.usernameOf(uid);
  const letter = [...(name || '?').trim()][0] || '?';
  sheet.innerHTML = `<div class="prof">
    <div class="prof-ph" style="background-color:${nameColor(uid)}">${esc(letter.toUpperCase())}</div>
    <div class="prof-name">${esc(name)}</div>${user ? `<a class="prof-user" href="tg://resolve?domain=${esc(user)}">@${esc(user)}</a>` : ''}
    <label class="prof-l" for="prof-note">${esc(T.myNote)}</label>
    <textarea id="prof-note" rows="3" placeholder="${esc(T.myNoteHint)}"></textarea></div>`;
  const ta = sheet.querySelector('#prof-note');
  ta.value = shared.noteOf(uid);
  ta.addEventListener('input', () => shared.setNote(uid, ta.value));
  $('#overlay').hidden = false;
  sheet.hidden = false;
  // Opens where it was tapped, kept inside the window.
  const r = sheet.getBoundingClientRect();
  sheet.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
  sheet.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
  const ph = sheet.querySelector('.prof-ph');
  const small = await tg.avatar(uid);
  if (small && ph.isConnected) { ph.textContent = ''; ph.style.backgroundImage = `url("${small}")`; }
  const big = await tg.bigAvatar(uid);
  if (big && ph.isConnected) { ph.textContent = ''; ph.style.backgroundImage = `url("${big}")`; }
}

// ---------- message menu ----------

function closeFloating() {
  shared.flushNow();
  const sheet = $('#sheet');
  sheet.classList.remove('pop', 'dlg', 'whopop');
  sheet.style.left = sheet.style.top = '';
  $('#overlay').hidden = true;
  $('#menu').hidden = true;
  $('#sheet').hidden = true;
}

function quickReactionKeys() {
  return avail.list.slice(0, 7).map((e) => 'e:' + e);
}

const ICONS = {
  reply: '<path d="M9 7 4 12l5 5M4 12h10a6 6 0 0 1 6 6"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  fwd: '<path d="m15 7 5 5-5 5M20 12H10a6 6 0 0 0-6 6"/>',
  sel: '<circle cx="12" cy="12" r="8"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  save: '<path d="M6 4h12v16l-6-4-6 4z"/>',
  del: '<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4"/>',
  heart: '<path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.5-7 10-7 10z"/>',
};
const icon = (k) => `<svg class="mi" viewBox="0 0 24 24">${ICONS[k]}</svg>`;

function openMenu(id) {
  const m = F.get(id);
  const el = nodes.get(id)?.el;
  if (!m || !el) return;
  const menu = $('#menu');
  const mine = new Set(myKeys(m));
  const canReact = avail.list.length > 0 || avail.custom || (avail.customIds || []).length > 0;
  let h = '';
  if (canReact) {
    const quick = [...quickReactionKeys(), ...(avail.customIds || []).slice(0, 3).map((c) => 'c:' + c)];
    h += '<div class="rbar">' + quick.map((k) => `<button data-r="${esc(k)}" class="${mine.has(k) ? 'on' : ''}">${reactionIcon(k)}</button>`).join('');
    if (avail.list.length > 7 || avail.custom) h += '<button class="more">⌄</button>';
    h += '</div>';
  }
  h += `<div class="menu-items"><button data-a="reply">${icon('reply')}${esc(T.reply)}</button>`;
  if (m.message) h += `<button data-a="copy">${icon('copy')}${esc(T.copy)}</button>`;
  h += `<button data-a="copylink">${icon('link')}${esc(T.copyLink)}</button>`;
  h += `<button data-a="forward">${icon('fwd')}${esc(T.forward)}</button>`;
  h += `<button data-a="select">${icon('sel')}${esc(T.select)}</button>`;
  h += `<button data-a="save">${icon('save')}${esc(T.save)}</button>`;
  if (m.out && m.className === 'Message') {
    const kind = mediaKind(m);
    if ((!kind || kind === 'photo') && Date.now() / 1000 - m.date < 172800) h += `<button data-a="edit">${icon('edit')}${esc(T.edit)}</button>`;
    h += `<button data-a="delete" class="danger">${icon('del')}${esc(T.remove)}</button>`;
  }
  const total = (m.reactions?.results || []).reduce((n, r) => n + (r.count || 0), 0);
  if (total) h += `<button data-a="rx" class="menu-rx">${icon('heart')}${total} ${esc(total === 1 ? T.reactionOne : T.reactionMany)}<i class="rx-avs"></i></button>`;
  h += '</div>';
  menu.innerHTML = h;
  menu._rows = null;
  menu._rowsP = null;
  menu.dataset.id = id;
  $('#overlay').hidden = false;
  menu.hidden = false;
  const rect = el.getBoundingClientRect();
  const top = Math.min(Math.max(rect.bottom + 6, 70), window.innerHeight - menu.offsetHeight - 10);
  menu.style.top = `${Math.max(10, top)}px`;
  if (total) {
    menu._rowsP = tg.getReactionsList(id);
    menu._rowsP.then((rows) => {
      nameReactors();
      rows = rows.filter((r) => !F.isHiddenUser(r.id));
      menu._rows = rows;
      const box = menu.querySelector('.rx-avs');
      if (!box || menu.dataset.id !== String(id)) return;
      box.innerHTML = [...new Set(rows.map((r) => r.id))].slice(0, 3).map((u) => `<span class="rav" data-uid="${esc(u)}" style="background-color:${nameColor(u)}">${esc(initial(whoName(u)))}</span>`).join('');
      box.querySelectorAll('.rav').forEach((a) => avatarOf(a.dataset.uid, id).then((url) => { if (url) { a.textContent = ''; a.style.backgroundImage = `url("${url}")`; } }));
    }).catch(() => {});
  }
  CE.hydrate(menu);
}

// The bottom row of the menu opens into the full list of who reacted, in the same window.
async function expandMenuReactions(id) {
  const menu = $('#menu');
  if (!menu._rows) {
    menu.innerHTML = `<div class="menu-items menu-list"><div class="row">${esc(T.loading)}</div></div>`;
    try { await menu._rowsP; } catch {}
    if (menu.dataset.id !== String(id)) return;
  }
  const rows = menu._rows || [];
  menu.innerHTML = `<div class="menu-items menu-list">${reactorsHtml(rows)}</div>`;
  hydrateReactors(menu, id);
  const top = Math.min(Math.max(parseFloat(menu.style.top) || 70, 10), window.innerHeight - menu.offsetHeight - 10);
  menu.style.top = `${Math.max(10, top)}px`;
}

// Opens the Telegram app with a window to pick who to send the text and the link to.
function forwardToTelegram(ids) {
  // The window takes one link; the links of the other messages go into the text.
  const texts = ids.map((i, k) => [F.get(i)?.message || '', k ? tg.messageLink(i) : ''].filter(Boolean).join('\n')).filter(Boolean).join('\n\n');
  location.href = `tg://msg_url?url=${encodeURIComponent(tg.messageLink(ids[0]))}&text=${encodeURIComponent(texts)}`;
}

async function saveToChannel(ids) {
  try {
    await tg.saveMessages(ids);
    toast(T.saved);
  } catch {
    toast(T.saveError);
  }
}

// ---------- select mode ----------

const selected = new Set();
let selecting = false;

const selectable = (id) => F.get(id)?.className === 'Message';

function startSelect(id) {
  selecting = true;
  selected.clear();
  if (id && selectable(id)) selected.add(id);
  refreshSelection();
}

function endSelect() {
  selecting = false;
  selected.clear();
  refreshSelection();
}

function toggleSelected(id) {
  if (!selectable(id)) return;
  if (selected.has(id)) selected.delete(id); else selected.add(id);
  if (!selected.size) { endSelect(); return; }
  refreshSelection();
}

function refreshSelection() {
  document.body.classList.toggle('selecting', selecting);
  for (const [id, n] of nodes) n.el.classList.toggle('sel', selected.has(id));
  const bar = $('#selbar');
  bar.hidden = !selecting;
  if (!selecting) return;
  $('#sel-count').textContent = T.selected + selected.size;
  const own = [...selected].every((i) => F.get(i)?.out);
  const btn = (k, text) => { const b = bar.querySelector(`[data-s="${k}"]`); b.textContent = text; return b; };
  btn('copy', T.copy);
  btn('forward', T.forward);
  btn('save', T.save);
  btn('delete', T.remove).hidden = !own;
}

function expandReactions(id) {
  const menu = $('#menu');
  const box = document.createElement('div');
  box.className = 'ep';
  menu.replaceChildren(box);
  menu.style.top = `${Math.max(10, window.innerHeight - 330)}px`;
  createEmojiPanel(box, {
    standard: avail.list.length ? [avail.list] : [],
    custom: avail.custom,
    restrict: true,
    onPick: (p) => { closeFloating(); toggleReaction(id, p.e ? 'e:' + p.e : 'c:' + p.c); },
  });
}

// ---------- composer ----------

let savedRange = null;
function saveRange() {
  const sel = getSelection();
  if (sel.rangeCount && input.contains(sel.anchorNode)) savedRange = sel.getRangeAt(0).cloneRange();
}

function insertAtCaret(node) {
  let r = savedRange && input.contains(savedRange.startContainer) ? savedRange : null;
  if (!r) { r = document.createRange(); r.selectNodeContents(input); r.collapse(false); }
  r.deleteContents();
  r.insertNode(node);
  r.setStartAfter(node);
  r.collapse(true);
  savedRange = r.cloneRange();
  // On a phone the keyboard would cover the emoji panel, so focus only on a computer.
  if (!coarse) { input.focus(); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }
}

// Turns the editable box into text plus custom emoji entities (UTF-16 offsets).
function serialize() {
  let text = '';
  const entities = [];
  const walk = (n) => {
    for (const c of n.childNodes) {
      if (c.nodeType === Node.TEXT_NODE) text += c.nodeValue;
      else if (c.nodeName === 'BR') text += '\n';
      else if (c.classList?.contains('ce')) {
        const alt = c.dataset.alt || '🙂';
        entities.push({ offset: text.length, length: alt.length, docId: c.dataset.ce });
        text += alt;
      } else {
        if ((c.nodeName === 'DIV' || c.nodeName === 'P') && text && !text.endsWith('\n')) text += '\n';
        walk(c);
      }
    }
  };
  walk(input);
  text = text.replace(/ /g, ' ').replace(/\s+$/, '');
  return { text, entities: entities.filter((e) => e.offset + e.length <= text.length) };
}

function clearComposer() {
  input.innerHTML = '';
  savedRange = null;
  setReply(null);
  setEdit(null);
  setPhotoAttachment(null);
}

// «Vibrate every 10 minutes in the app» (Settings, phone only, this device): three buzzes after every 10 minutes the app is on the screen.
// Each buzz is longer than 1000 ms: Chrome (159, 160) gives Android no kind of vibration, and Android takes a buzz of up to 1000 ms for touch feedback
// and drops it when the phone's «Touch feedback» is at zero.
// The time counts only while the app is seen; back within 2 minutes it goes on, after a longer break it starts from zero.
function wireVibration() {
  if (!coarse || !('vibrate' in navigator)) return;
  const STEP = 10 * 60 * 1000;
  const BREAK = 2 * 60 * 1000;
  let acc = 0; // time seen before the last break
  let since = document.hidden ? 0 : Date.now(); // when the app was last seen again
  let hiddenAt = 0;
  let buzzed = 0; // buzzes in this stay
  document.addEventListener('visibilitychange', () => {
    const now = Date.now();
    if (document.hidden) {
      if (since) acc += now - since;
      since = 0;
      hiddenAt = now;
    } else {
      if (hiddenAt && now - hiddenAt > BREAK) { acc = 0; buzzed = 0; }
      since = now;
    }
  });
  setInterval(() => {
    if (!since) return;
    const n = Math.floor((acc + Date.now() - since) / STEP);
    if (n <= buzzed) return;
    buzzed = n; // counted while the setting is off too, so turning it on does not give the three buzzes at once (only the single one of settings.js)
    if (store.get('vibe', false)) navigator.vibrate([1100, 300, 1100, 300, 1100]);
  }, 15000);
}

// The Back button (Android, or the browser's) closes what is open, the top one first, instead of leaving the app:
// a full-screen video, the photo viewer, a menu or a window, the emoji panel, the pinned list, Settings, Select, the search,
// then the edit, the reply and the photo over the composer. Each open one has its own extra step in the history, added when it opens
// (right after the tap that opens it: Chrome skips steps added without a tap); Back takes the top step and closes the top one.
// One closed another way (×, a press outside, Esc) takes its step back. A message opened by its link (#m=) changes only the hash and closes nothing.
function wireBackButton() {
  const shown = (sel) => !$(sel).hidden;
  const layers = [
    [() => !!document.fullscreenElement, () => document.exitFullscreen?.().catch(() => {})],
    [() => shown('#viewer'), closeViewer],
    [() => shown('#sheet') || shown('#menu'), closeFloating],
    [() => shown('#emoji-panel'), closeEmojiPanel],
    [() => shown('#pinlist'), closePinlist],
    [() => shown('#settings'), () => $('#back').click()],
    [() => selecting, endSelect],
    [() => shown('#search-input'), closeSearch],
    [() => shown('#edit-bar'), () => $('#edit-x').click()],
    [() => shown('#reply-bar'), () => $('#reply-x').click()],
    [() => shown('#photo-bar'), () => $('#photo-x').click()],
  ];
  const openCount = () => layers.filter(([open]) => open()).length;
  let steps = 0; // the extra steps of ours in the history
  let taking = 0; // steps being taken back by us: their popstate is not a press of Back
  const sync = () => {
    const n = openCount();
    while (steps < n) { history.pushState({ back: 1 }, ''); steps++; }
    if (steps > n) { taking++; history.go(n - steps); steps = n; }
  };
  addEventListener('popstate', () => {
    if (/^#m=\d+$/.test(location.hash)) return;
    if (taking) { taking--; return; }
    if (steps) steps--;
    const top = layers.find(([open]) => open());
    // The close is seen by the watcher below (a full-screen video closes later, by its own event), which keeps the steps right.
    if (top) top[1]();
  });
  const watch = new MutationObserver(() => sync());
  for (const sel of ['#viewer', '#sheet', '#menu', '#emoji-panel', '#pinlist', '#settings', '#selbar', '#search-input', '#edit-bar', '#reply-bar', '#photo-bar']) {
    watch.observe($(sel), { attributes: true, attributeFilter: ['hidden'] });
  }
  document.addEventListener('fullscreenchange', sync);
}

// Closes the emoji panel (after a message is sent or an edit saved, on Esc, on a press outside the panel and the composer); its button shows ☺ again.
function closeEmojiPanel() {
  const panel = $('#emoji-panel');
  if (panel.hidden) return;
  panel.hidden = true;
  $('#emoji-btn').textContent = '☺';
}

// Puts one of our own messages back into the composer; sending then saves the change instead of posting.
function setEdit(id) {
  editId = id;
  const bar = $('#edit-bar');
  if (!id) { bar.hidden = true; return; }
  const m = F.get(id);
  if (!m) { editId = null; return; }
  setReply(null);
  setPhotoAttachment(null);
  input.innerHTML = '';
  const text = m.message || '';
  editOrig = { text, entities: (m.entities || []).filter((e) => e.className !== 'MessageEntityCustomEmoji') };
  const ents = (m.entities || []).filter((e) => e.className === 'MessageEntityCustomEmoji').sort((a, b) => a.offset - b.offset);
  let pos = 0;
  for (const e of ents) {
    if (e.offset < pos) continue;
    if (e.offset > pos) input.append(document.createTextNode(text.slice(pos, e.offset)));
    const span = document.createElement('span');
    span.className = 'ce';
    span.contentEditable = 'false';
    span.dataset.ce = e.documentId.toString();
    span.dataset.alt = text.slice(e.offset, e.offset + e.length);
    input.append(span);
    pos = e.offset + e.length;
  }
  if (pos < text.length) input.append(document.createTextNode(text.slice(pos)));
  CE.hydrate(input);
  $('#edit-name').textContent = T.editing;
  $('#edit-text').textContent = snippet(m);
  bar.hidden = false;
  input.focus();
}

// Entities of the original text (bold, links, mentions...) moved to where their text is now: what lies before the changed part stays,
// what lies after it shifts, and what overlaps the changed part is dropped.
function keptEntities(orig, text) {
  if (!orig) return [];
  const a = orig.text;
  let pre = 0;
  while (pre < a.length && pre < text.length && a[pre] === text[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < text.length - pre && a[a.length - 1 - suf] === text[text.length - 1 - suf]) suf++;
  const delta = text.length - a.length;
  const out = [];
  for (const e of orig.entities) {
    const end = e.offset + e.length;
    let offset;
    if (end <= pre) offset = e.offset;
    else if (e.offset >= a.length - suf) offset = e.offset + delta;
    else if (e.offset <= pre && end >= a.length - suf) { out.push(Object.assign(Object.create(Object.getPrototypeOf(e)), e, { length: e.length + delta })); continue; } // the change is inside it: it stretches
    else continue;
    out.push(Object.assign(Object.create(Object.getPrototypeOf(e)), e, { offset }));
  }
  return out;
}

function confirmDelete(ids) {
  const sheet = $('#sheet');
  sheet.classList.add('dlg');
  sheet.innerHTML = `<h4>${esc(T.removeConfirm)}</h4><div class="btns"><button data-x="cancel">${esc(T.cancel)}</button><button data-x="yes" class="danger">${esc(T.remove)}</button></div>`;
  $('#overlay').hidden = false;
  sheet.hidden = false;
  sheet.onclick = async (e) => {
    const x = e.target.closest('[data-x]')?.dataset.x;
    if (!x) return;
    sheet.onclick = null;
    closeFloating();
    if (x !== 'yes') return;
    try {
      await tg.deleteMessages(ids);
      if (ids.includes(editId)) clearComposer();
      F.remove(ids);
      if (selecting) endSelect();
      render();
    } catch {
      toast(T.deleteError);
    }
  };
}

function setReply(id, quote = null) {
  if (id && editId) { editId = null; $('#edit-bar').hidden = true; input.innerHTML = ''; }
  replyToId = id;
  replyQuote = id ? quote : null;
  const bar = $('#reply-bar');
  if (!id) { bar.hidden = true; return; }
  const m = F.get(id);
  $('#reply-name').textContent = T.replyTo + (m.out ? tg.myName() : whoName(senderFor(m)));
  $('#reply-text').textContent = replyQuote ? replyQuote.text.replace(/\s+/g, ' ') : snippet(m);
  bar.hidden = false;
  if (!coarse) input.focus();
}

function setPhotoAttachment(p) {
  if (pendingPhoto) URL.revokeObjectURL(pendingPhoto.url);
  pendingPhoto = p;
  $('#photo-bar').hidden = !p;
  if (p) $('#photo-prev').src = p.url;
}

// Phone photos are often larger than Telegram accepts; scale to 2560px JPEG.
async function preparePhoto(file) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const k = Math.min(1, 2560 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * k);
    canvas.height = Math.round(bmp.height * k);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.9));
    return { bytes: new Uint8Array(await blob.arrayBuffer()), url: URL.createObjectURL(blob) };
  } catch {
    return { bytes: new Uint8Array(await file.arrayBuffer()), url: URL.createObjectURL(file) };
  }
}

let sending = false;
async function send() {
  if (sending) return;
  const { text, entities } = serialize();
  if (!text && !pendingPhoto) return;
  if (editId) {
    // An empty caption is fine for a photo; a text message must keep some text.
    if (!text && mediaKind(F.get(editId)) !== 'photo') { toast(T.emptyEdit); return; }
    sending = true;
    $('#send').disabled = true;
    try {
      const m = await tg.editText(editId, text, [...entities, ...keptEntities(editOrig, text)]);
      clearComposer();
      closeEmojiPanel();
      if (m) F.add([m]);
      render();
    } catch {
      toast(T.sendError);
    } finally {
      sending = false;
      $('#send').disabled = false;
    }
    return;
  }
  sending = true;
  $('#send').disabled = true;
  try {
    const m = pendingPhoto
      ? await tg.sendPhoto(pendingPhoto.bytes, text, entities, replyToId)
      : await tg.sendText(text, entities, replyToId, replyQuote);
    clearComposer();
    closeEmojiPanel();
    F.state.view = null; // the sent message is at the bottom of the live feed
    if (m) {
      F.add([m]);
      await ensureParents();
    }
    render();
    scrollToBottom();
  } catch {
    toast(T.sendError);
  } finally {
    sending = false;
    $('#send').disabled = false;
  }
}

// ---------- live updates ----------

const fetchQueue = new Set();
let fetchTimer = null;
function queueFetch(id) {
  fetchQueue.add(id);
  clearTimeout(fetchTimer);
  fetchTimer = setTimeout(flushFetch, 150);
}

async function flushFetch() {
  const ids = [...fetchQueue];
  fetchQueue.clear();
  if (!ids.length) return;
  try {
    const got = await tg.getByIds(ids);
    F.add(got);
    await ensureParents();
    render();
    threads.check();
  } catch {}
}

// A new message taken from the update as is: the same steps as after asking for it by id.
let showNewChain = Promise.resolve();
function showNew(m) {
  F.add([m]);
  showNewChain = showNewChain.then(async () => {
    await ensureParents();
    render();
    threads.check();
  }).catch(() => {});
}

function handleUpdate(u) {
  switch (u.className) {
    case 'UpdatePinnedChannelMessages':
      if (tg.isOurChannelId(u.channelId)) loadPinned();
      break;
    case 'UpdatePinnedMessages':
      if (tg.isOurPeer(u.peer)) loadPinned();
      break;
    case 'UpdateNewChannelMessage':
    case 'UpdateNewMessage':
      if (tg.isOurPeer(u.message?.peerId)) {
        // The update carries the message itself: it is not asked for again when it can be shown as it came.
        const m = tg.fromUpdate(u.message);
        if (m) showNew(m); else queueFetch(u.message.id);
      }
      break;
    case 'UpdateShortChatMessage':
      if (tg.isOurChatId(u.chatId)) queueFetch(u.id);
      break;
    case 'UpdateEditChannelMessage':
    case 'UpdateEditMessage':
      if (tg.isOurPeer(u.message?.peerId) && F.has(u.message.id)) queueFetch(u.message.id);
      break;
    case 'UpdateDeleteChannelMessages':
      if (tg.isOurChannelId(u.channelId) && F.remove(u.messages)) render();
      break;
    case 'UpdateDeleteMessages':
      if (F.remove(u.messages)) render();
      break;
    case 'UpdateMessageReactions':
      if (tg.isOurPeer(u.peer)) {
        F.updateMessageReactions(u.msgId, u.reactions, tg.unreadReactionsOf(u.reactions));
        if (!F.has(u.msgId) && tg.unreadReactionsOf(u.reactions).length) {
          tg.getByIds([u.msgId]).then((got) => { F.add(got, { timeline: false }); return ensureParents(); }).then(render).catch(() => {});
        } else render();
      }
      break;
    case 'UpdateReadChannelInbox':
      if (tg.isOurChannelId(u.channelId)) { F.state.readMax = Math.max(F.state.readMax, u.maxId); updateFabs(); }
      break;
    case 'UpdateReadHistoryInbox':
      if (tg.isOurPeer(u.peer)) { F.state.readMax = Math.max(F.state.readMax, u.maxId); updateFabs(); }
      break;
    case 'UpdateReadChannelOutbox':
      if (tg.isOurChannelId(u.channelId)) setOutRead(u.maxId);
      break;
    case 'UpdateReadHistoryOutbox':
      if (tg.isOurPeer(u.peer)) setOutRead(u.maxId);
      break;
    case 'UpdateChannelTooLong':
      if (tg.isOurChannelId(u.channelId)) sync();
      break;
    default:
  }
}

// Catch-up after the app was in the background or the connection dropped: updates may have been missed.
// One catch-up at a time: a call while one runs (or waits for FLOOD_WAIT) gets that same one, so whoever waits for it
// (the return to the page) goes on only when it is really done.
let syncRun = null;
function sync() {
  if (syncRun) return syncRun;
  // While Telegram asks to wait (FLOOD_WAIT) the catch-up waits; the live updates keep coming.
  if (tg.floodLeft()) {
    syncRun = new Promise((r) => setTimeout(r, tg.floodLeft())).then(() => { syncRun = null; return sync(); });
    return syncRun;
  }
  syncRun = syncNow().finally(() => { syncRun = null; });
  return syncRun;
}
async function syncNow() {
  try {
    const top = F.maxId();
    let batch = await tg.getHistory({ limit: 50 });
    let pages = 0;
    const all = [...batch];
    while (batch.length === 50 && Math.min(...batch.map((m) => m.id)) > top && pages++ < 5) {
      batch = await tg.getHistory({ offsetId: Math.min(...batch.map((m) => m.id)), limit: 50 });
      all.push(...batch);
    }
    if (all.length && Math.min(...all.map((m) => m.id)) > top + 1 && pages >= 5) {
      // Too far behind to stitch the gap: start the feed from the fresh messages.
      F.reset();
      weekPromise = null; // the earlier days are gone from the cache and have to be loaded again
      nodes.clear();
      for (const id of [...docUrls.keys()]) freeDoc(id);
    }
    const restarted = !Number.isFinite(F.state.minLoaded);
    F.add(all);
    const rs = await tg.getReadState();
    F.state.readMax = Math.max(F.state.readMax, rs.readInboxMaxId);
    outReadMax = Math.max(outReadMax, rs.readOutboxMaxId);
    await loadUnreadReactions();
    await ensureParents();
    render();
    // The feed started again from the fresh messages: the counters need today's messages, so the history is loaded back to midnight again, as at start.
    if (restarted) { catchUpDone = false; catchUpAfterStart(); }
  } catch {}
}

// Every 30 seconds while the app is on screen, in case a live update was lost: one light request for the read marks and
// the newest message id; the history is loaded (sync) only when a newer message than the loaded ones exists.
async function poll() {
  if (syncRun || tg.floodLeft()) return;
  try {
    const rs = await tg.getReadState();
    if (rs.readInboxMaxId > F.state.readMax) { F.state.readMax = rs.readInboxMaxId; updateFabs(); }
    setOutRead(rs.readOutboxMaxId);
    if (rs.topMessage > F.maxId()) sync();
  } catch {}
}

function updateStatus() {
  $('#chat-status').textContent = !navigator.onLine ? T.waitingNetwork : tg.isConnected() ? '' : T.connecting;
}

// ---------- wiring ----------

function wire() {
  list.addEventListener('scroll', () => {
    updateHeaderDate();
    if (list.scrollTop < 400) loadOlder();
    if (F.state.view && list.scrollHeight - list.scrollTop - list.clientHeight < 400) loadNewer();
    // Scrolling changes only whether the down button shows; the counters follow the data (and the read mark and the reactions on screen, after scrolling stops).
    updateDownFab();
    scheduleRead();
    scheduleReactions();
  }, { passive: true });

  let clickTimer = null;
  // A link to a message of this chat opens here; any other Telegram link opens in the Telegram app.
  const openLink = (href) => {
    const msg = tg.chatMessageOf(href);
    if (msg) { jumpTo(msg); return true; }
    const app = tg.appLink(href);
    if (app) { location.href = app; return true; }
    return false;
  };
  msgsEl.addEventListener('click', (e) => {
    const t = e.target;
    const msgEl = t.closest('[data-id]');
    if (!msgEl) return;
    const id = Number(msgEl.dataset.id);
    if (selecting) { toggleSelected(id); return; }
    if (t.closest('.masked')) { revealed.add(id); render({ stick: false }); return; }
    const link = t.closest('a');
    if (link) { if (openLink(link.getAttribute('href') || '')) e.preventDefault(); return; }
    const sp = t.closest('.spoiler');
    if (sp) { sp.classList.add('open'); return; }
    // «Forwarded from»: opens the source (a post of this chat here, a channel post or a person in Telegram).
    // Without a link (the source is not known or is hidden) the line opens the menu like the rest of the message.
    const fwd = t.closest('.fwd[data-link]');
    if (fwd) { const l = fwd.dataset.link; if (!openLink(l)) location.href = l; return; }
    const who = t.closest('.av, .name');
    if (who) { if (who.dataset.uid !== tg.chatId() && !tg.isChannelId(who.dataset.uid)) openProfile(who.dataset.uid, e.clientX, e.clientY); return; }
    const chip = t.closest('.chip');
    if (chip) { toggleReaction(id, chip.dataset.r); return; }
    // A tap on the free part of the reactions row shows who reacted.
    if (t.closest('.rx')) { showWhoReacted(id); return; }
    if (t.closest('.rpl')) { openReplies(id); return; }
    const q = t.closest('.quote[data-jump]');
    if (q) { returnId = id; jumpTo(Number(q.dataset.jump)); return; }
    const ph = t.closest('.photo');
    if (ph) {
      if (ph.dataset.failed) { mediaObserver.unobserve(ph); loadFeedPhoto(ph); }
      openPhoto(Number(ph.dataset.mid || id), albumOf(msgEl));
      return;
    }
    // A video (not a round one) opens in the viewer, as a photo does; a round video plays in the feed.
    const vd = t.closest('.doc[data-kind="video"]:not(.round)');
    if (vd) { openPhoto(Number(vd.dataset.mid || id), albumOf(msgEl)); return; }
    const doc = t.closest('.doc');
    if (doc) { openDoc(doc, Number(doc.dataset.mid || id)); return; }
    if (!t.closest('.bubble')) return;
    // With a mouse the left button only selects text; the menu is on the right button. A touch tap opens it.
    const touch = e.pointerType ? e.pointerType !== 'mouse' : coarse;
    if (!touch) return;
    // Two or three quick taps select a word or the whole text, so no menu then.
    if (e.detail > 1) { clearTimeout(clickTimer); clickTimer = null; return; }
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => { clickTimer = null; if (String(window.getSelection()).trim()) return; openMenu(id); }, 260);
  });

  // Right button: the message menu (a touch screen has no right button, long press selects text there).
  msgsEl.addEventListener('contextmenu', (e) => {
    if (coarse) return;
    const msgEl = e.target.closest('[data-id]');
    if (!msgEl || !e.target.closest('.bubble')) return;
    e.preventDefault();
    if (!selecting) openMenu(Number(msgEl.dataset.id));
  });

  $('#selbar').addEventListener('click', (e) => {
    const k = e.target.closest('[data-s]')?.dataset.s;
    if (!k) return;
    const ids = [...selected].sort((a, b) => a - b);
    if (k === 'x') endSelect();
    else if (k === 'copy') { navigator.clipboard?.writeText(ids.map((i) => F.get(i)?.message || '').filter(Boolean).join('\n\n')).catch(() => {}); endSelect(); }
    else if (k === 'forward') { forwardToTelegram(ids); endSelect(); }
    else if (k === 'save') { saveToChannel(ids); endSelect(); }
    else if (k === 'delete') confirmDelete(ids);
  });

  // "Select all" in the phone's selection menu selects only the message that was pressed, not the whole feed.
  let pressed = null;
  document.addEventListener('pointerdown', (e) => { pressed = msgsEl.contains(e.target) ? e.target.closest('.msg') : null; }, { passive: true });
  document.addEventListener('selectionchange', () => {
    const sel = window.getSelection();
    if (!pressed || !sel.rangeCount || sel.isCollapsed) return;
    const r = sel.getRangeAt(0);
    if (pressed.contains(r.startContainer) && pressed.contains(r.endContainer)) return;
    const text = pressed.querySelector('.text');
    if (!text) return;
    const nr = document.createRange();
    nr.selectNodeContents(text);
    const meta = text.querySelector('.meta');
    if (meta) nr.setEndBefore(meta);
    sel.removeAllRanges();
    sel.addRange(nr);
  });

  // Swipe a message left to reply.
  let sw = null;
  msgsEl.addEventListener('touchstart', (e) => {
    const el = e.target.closest('.msg');
    if (el) sw = { el, x: e.touches[0].clientX, y: e.touches[0].clientY, dx: 0, active: false };
  }, { passive: true });
  msgsEl.addEventListener('touchmove', (e) => {
    if (!sw) return;
    const dx = e.touches[0].clientX - sw.x;
    const dy = e.touches[0].clientY - sw.y;
    if (!sw.active && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.5 && dx < 0) sw.active = true;
    if (sw.active) { sw.dx = Math.max(-80, Math.min(0, dx)); sw.el.style.transform = `translateX(${sw.dx}px)`; }
  }, { passive: true });
  msgsEl.addEventListener('touchend', () => {
    if (!sw) return;
    if (sw.active) {
      sw.el.style.transform = '';
      if (sw.dx < -55) setReply(Number(sw.el.dataset.id));
    }
    sw = null;
  });

  $('#overlay').addEventListener('click', closeFloating);
  $('#menu').addEventListener('click', (e) => {
    const id = Number($('#menu').dataset.id);
    const r = e.target.closest('[data-r]');
    if (r) { closeFloating(); toggleReaction(id, r.dataset.r); return; }
    if (e.target.closest('.more')) { expandReactions(id); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'rx') { expandMenuReactions(id); return; }
    const m = F.get(id);
    // Only a selection inside this message counts; one made in another message is not what was asked to copy.
    const sel = window.getSelection();
    const msgEl = nodes.get(id)?.el;
    const picked = msgEl && sel.rangeCount && msgEl.contains(sel.anchorNode) && msgEl.contains(sel.focusNode) ? String(sel).trim() : '';
    closeFloating();
    switch (a.dataset.a) {
      case 'reply': {
        // A selected part of the message goes into the reply as a quote (it must be found in the text as it is).
        const at = picked && m?.message ? m.message.indexOf(picked) : -1;
        setReply(id, at >= 0 ? { text: picked, offset: at } : null);
        break;
      }
      case 'copy': navigator.clipboard?.writeText(picked || m?.message || '').catch(() => {}); break;
      case 'copylink': navigator.clipboard?.writeText(tg.messageLink(id)).catch(() => {}); break;
      case 'forward': forwardToTelegram([id]); break;
      case 'select': startSelect(id); break;
      case 'save': saveToChannel([id]); break;
      case 'edit': setEdit(id); break;
      case 'delete': confirmDelete([id]); break;
    }
  });
  resetZoom = wireZoom($('#viewer'), closeViewer, stepViewer);
  $('#viewer').addEventListener('click', (e) => {
    // A video that did not load: «Tap to load» loads it again.
    if (e.target.closest('.vload[data-retry]')) { openPhoto(viewerId, viewerAlbum); return; }
    const b = e.target.closest('.vb');
    if (!b) return;
    const step = Number(b.dataset.step);
    if (step) stepViewer(step); else closeViewer();
  });
  document.addEventListener('keydown', (e) => {
    if ($('#viewer').hidden) return;
    // The arrows on a video with the focus move its time (the browser does it), not the album.
    if (e.target.closest?.('video')) return;
    if (e.key === 'ArrowRight') stepViewer(1);
    else if (e.key === 'ArrowLeft') stepViewer(-1);
  });

  // Counters
  $('#fab-mentions').addEventListener('click', () => {
    const next = F.counters().mentions[0];
    if (!next) return;
    F.markMentionsSeen([next]);
    // A mention in a hidden reply is not in the feed: it opens in a window.
    if (F.isHidden(next)) openMessageList([F.get(next)], true, true); else jumpTo(next);
  });
  $('#fab-reactions').addEventListener('click', () => {
    const next = F.counters().reactions[0];
    if (next) { F.markReactionsSeen([next]); jumpTo(next); }
  });
  $('#pinbar').addEventListener('click', (e) => {
    e.stopPropagation();
    if ($('#pinlist').hidden) openPinlist(); else closePinlist();
  });
  $('#pinlist').addEventListener('click', (e) => {
    e.stopPropagation();
    const rpl = e.target.closest('.rpl');
    if (rpl) { closePinlist(); openReplies(Number(rpl.dataset.replies)); return; }
    const r = e.target.closest('.pr');
    if (!r || !r.dataset.id) return;
    closePinlist();
    jumpTo(Number(r.dataset.id));
  });
  // A tap anywhere else closes the list.
  document.addEventListener('click', () => { if (!$('#pinlist').hidden) closePinlist(); });
  $('#fab-day').addEventListener('click', () => {
    const first = F.counters().firstDay;
    if (first) jumpTo(first);
  });
  $('#fab-mine').addEventListener('click', (e) => {
    e.stopPropagation();
    if (!$('#pinlist').hidden) { closePinlist(); return; }
    const since = new Date().setHours(0, 0, 0, 0) / 1000;
    const mine = F.timelineIds().map((id) => F.get(id)).filter((m) => m.out && m.className === 'Message' && m.date >= since);
    if (mine.length) openPinlist(mine, '', true);
  });
  // The replies to hidden messages are not in the feed, so the list only shows them, in full.
  $('#fab-hr').addEventListener('click', (e) => {
    e.stopPropagation();
    if (!$('#pinlist').hidden) { closePinlist(); return; }
    const rows = F.counters().hrIds.map((id) => F.get(id));
    if (rows.length) openPinlist(rows, '', true, true);
  });
  wireRecent();
  $('#fab-down').addEventListener('click', () => {
    // After a jump by a quote, first back to the message the quote was in.
    if (returnId) { const back = returnId; returnId = null; jumpTo(back); return; }
    // From a jump stretch, back to the main feed; then to the latest messages.
    if (F.state.view) { F.state.view = null; render({ stick: false }); }
    scrollToBottom();
  });
  // The green button with the number of unread messages: always to the first unread one (out of a jump stretch first).
  $('#fab-unread').addEventListener('click', () => {
    const first = F.counters().unread[0];
    if (!first) return;
    returnId = null;
    if (F.state.view) { F.state.view = null; render({ stick: false }); }
    jumpTo(first);
  });
  longPress($('#fabs'), '#fab-mentions', () => {
    F.markMentionsSeen(F.counters().mentions);
    tg.readMentions().catch(() => {});
    updateFabs();
  });
  longPress($('#fabs'), '#fab-reactions', () => {
    F.markReactionsSeen(F.counters().reactions);
    F.setUnreadReactions([]);
    tg.readReactions().catch(() => {});
    updateFabs();
  });
  $('#fab-reactions').title = T.fabReactions;
  $('#fab-mentions').title = T.fabMentions;
  $('#fab-unread').title = T.fabNew;

  // Composer
  input.dataset.placeholder = T.messagePlaceholder;
  $('#emoji-btn').title = T.emoji;
  $('#attach').title = T.attach;
  $('#send').title = T.send;
  ['keyup', 'mouseup', 'input', 'focus'].forEach((ev) => input.addEventListener(ev, saveRange));
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    if (!coarse && !e.shiftKey) send();
    else document.execCommand('insertLineBreak');
  });
  // A picture in the clipboard opens the same photo bar as the paperclip; text goes in as plain text.
  const pastePhoto = async (file) => {
    if (editId) { toast(T.photoWhileEditing); return; }
    setPhotoAttachment(await preparePhoto(file));
  };
  input.addEventListener('paste', (e) => {
    e.preventDefault();
    const img = [...(e.clipboardData.files || [])].find((f) => f.type.startsWith('image/'));
    if (img) { pastePhoto(img); return; }
    document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
  });
  // On a Mac, Ctrl+V and Ctrl+C work as Cmd+V and Cmd+C (as in Telegram). The browser does not paste on Ctrl+V there,
  // so the clipboard is read here (Chrome asks once for the permission). The key is found by its place, so any keyboard layout works.
  const mac = /Mac/.test(navigator.platform || navigator.userAgent);
  // In the search field only text is pasted.
  const ctrlV = (field, photos) => field.addEventListener('keydown', async (e) => {
    if (!mac || !e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.code !== 'KeyV') return;
    e.preventDefault();
    if (photos) {
      try {
        for (const item of await navigator.clipboard.read()) {
          const type = item.types.find((x) => x.startsWith('image/'));
          if (type) { const b = await item.getType(type); await pastePhoto(new File([b], 'paste', { type })); return; }
        }
      } catch {}
    }
    try {
      const text = await navigator.clipboard.readText();
      if (text) { field.focus(); document.execCommand('insertText', false, text); }
    } catch {}
  });
  ctrlV(input, true);
  ctrlV($('#search-input'), false);
  document.addEventListener('keydown', (e) => {
    if (!mac || !e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.code !== 'KeyC') return;
    const text = String(getSelection() || '');
    if (!text) return;
    e.preventDefault();
    navigator.clipboard?.writeText(text).catch(() => {});
  });
  $('#send').addEventListener('click', send);
  $('#reply-x').addEventListener('click', () => setReply(null));
  $('#edit-x').addEventListener('click', () => { setEdit(null); input.innerHTML = ''; });
  $('#photo-x').addEventListener('click', () => setPhotoAttachment(null));
  $('#attach').addEventListener('click', () => $('#file').click());
  $('#file').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) pastePhoto(f);
  });

  let panelReady = false;
  $('#emoji-btn').addEventListener('click', () => {
    const panel = $('#emoji-panel');
    if (!panelReady) {
      panelReady = true;
      createEmojiPanel(panel, {
        custom: tg.isPremium(),
        onPick: (p) => {
          if (p.e) insertAtCaret(document.createTextNode(emojiVis(p.e)));
          else {
            const span = document.createElement('span');
            span.className = 'ce';
            span.contentEditable = 'false';
            span.dataset.ce = p.c;
            span.dataset.alt = p.alt;
            insertAtCaret(span);
            CE.hydrate(input);
          }
        },
      });
    }
    panel.hidden = !panel.hidden;
    $('#emoji-btn').textContent = panel.hidden ? '☺' : '⌨';
    if (panel.hidden && !coarse) input.focus();
    if (!panel.hidden && coarse) input.blur();
  });

  // Esc, or a press anywhere outside the panel and the composer, closes the emoji panel.
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeEmojiPanel(); });
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest?.('#emoji-panel,#composer')) closeEmojiPanel(); });

  wireBackButton();
  wireVibration();

  $('#search-btn').addEventListener('click', openSearch);
  $('#search-x').addEventListener('click', closeSearch);
  $('#search-input').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 400); });
  $('#search-input').addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSearch(); });
  $('#search-from').addEventListener('click', pickSearchAuthor);
  $('#search-res').addEventListener('scroll', () => { fillSearch(searchSeq); });
  $('#search-res').addEventListener('click', (e) => {
    if (e.target.closest('#from-x')) { searchFrom = null; runSearch(); return; }
    const r = e.target.closest('.sr');
    if (!r) return;
    const id = Number(r.dataset.id);
    closeSearch();
    jumpTo(id);
  });
  // On a computer a right click on a found message opens it in a new tab of the app (the link #m=<id>, see wireMessageLinks); this search stays as it is.
  $('#search-res').addEventListener('contextmenu', (e) => {
    const r = e.target.closest('.sr');
    if (!r || coarse) return;
    e.preventDefault();
    window.open(location.pathname + location.search + '#m=' + Number(r.dataset.id), '_blank', 'noopener');
  });

  // On a wide window the screen is a centered column; the wheel over the empty sides scrolls the visible screen too.
  document.addEventListener('wheel', (e) => {
    if (e.target.closest('.screen, #sheet, #menu, #overlay, #viewer')) return;
    const box = document.querySelector('.screen:not([hidden]) :is(#list, .set)');
    if (box) box.scrollTop += e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
  }, { passive: true });
  $('#gear').addEventListener('click', () => {
    openSettings(async () => {
      await ensureParents();
      render();
    });
    recentPeriod = 'today';
    $('#recent-period').value = 'today';
    showRecent();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      // Back on screen after the feed was left at the bottom: nothing is marked read until the catch-up is done,
      // then the unread messages get the divider and the feed opens on it, as at start.
      // A catch-up that began before the page was hidden may have missed what came during the break: another one runs after it.
      const before = !!syncRun;
      const catchUp = () => { const run = sync(); return before ? run.then(() => sync()) : run; };
      if (hiddenSince && Date.now() - hiddenSince > LONG_BREAK) {
        returning = true;
        const at = jumps;
        catchUp().then(() => openAfterBreak(at)).finally(() => { returning = false; scheduleRead(); });
      } else if (hiddenAtBottom) {
        returning = true;
        catchUp().finally(() => { returning = false; showReturnUnread(); scheduleRead(); });
      } else { catchUp(); scheduleRead(); }
      shared.pull();
    } else {
      hiddenAtBottom = feedReady && !F.state.view && atBottom();
      hiddenTop = F.maxId();
      hiddenSince = Date.now();
      shared.flushNow();
    }
  });
  window.addEventListener('online', () => { updateStatus(); sync(); });
  window.addEventListener('offline', updateStatus);
  setInterval(updateStatus, 1000);
  setInterval(() => { if (document.visibilityState === 'visible') poll(); }, 30000);
}

// REQUEST BUDGET EXCEPTION: opening the chat needs read state, available reactions, history down to
// the first unread message, reply parents and unread reactions; each is a single batched request.
export async function startChat(found, readState = null) {
  setColorSource(tg.colorOf);
  $('#chat').hidden = false;
  $('#chat-title').textContent = title();
  tg.chatAvatar().then((url) => {
    if (!url) return;
    $('.hdr-pill img').src = url;
    document.querySelectorAll('link[rel="icon"]').forEach((l) => { l.href = url; });
  });
  updateStatus();
  if (!found) return;
  wire();
  // The requests that do not depend on each other go out together.
  const [av, svc, rs, first] = await Promise.all([
    tg.getAvailableReactions().catch(() => null),
    tg.serviceStrings(),
    readState || tg.getReadState(),
    tg.getHistory({ limit: 50 }),
  ]);
  if (av) avail = av;
  svcStrings = svc;
  loadPinned();
  tg.loadPeerColors().then(() => render({ stick: false })).catch(() => {});
  F.state.readMax = rs.readInboxMaxId;
  outReadMax = rs.readOutboxMaxId;
  if (first.length < 50) F.state.reachedStart = true;
  F.add(first);
  let pages = 0;
  while (!F.state.reachedStart && F.state.minLoaded > F.state.readMax + 1 && pages++ < 10) await loadOlderRaw();
  await ensureParents();
  await loadUnreadReactions();
  const firstUnread = F.visibleIds().find((id) => id > F.state.readMax && !F.get(id).out);
  dividerId = firstUnread || null;
  feedReady = true;
  render();
  const el = msgsEl.querySelector('.divider');
  if (el) el.scrollIntoView({ block: 'start' });
  else { scrollToBottom(); holdBottom(); }
  updateFabs();
  wireMessageLinks();
  tg.onUpdate(handleUpdate);
  tg.getRanks().then((r) => { ranks = r; render(); }).catch(() => {});
  threads.init({ nameOf: whoName, senderFor, onChange: () => render({ stick: false }) });
  // The fox of «my messages» is the user's own Telegram picture (the fox stays when there is none).
  tg.avatar(tg.myId()).then((url) => {
    if (!url) return;
    for (const sp of document.querySelectorAll('#fab-mine > span, #td-mine > span')) {
      sp.textContent = '';
      sp.classList.add('me-av');
      sp.style.backgroundImage = `url("${url}")`;
    }
  });
  shared.pull(async () => { await ensureParents(); render(); threads.check(); }).then(async () => {
    applySinceLink();
    threads.check();
    catchUpAfterStart();
  });
}
