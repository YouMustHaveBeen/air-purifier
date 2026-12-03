// Chat screen: feed, live updates, read tracking, counters, composer, reactions.
import { T } from './texts.js';
import { CHAT_TITLE, MAX_MY_REACTIONS } from './config.js';
import * as tg from './telegram.js';
import * as F from './filter.js';
import * as CE from './customEmoji.js';
import { buildMessage, dayKey, dayLabel, esc, feedPhotoSize, fileName, mediaKind, nameColor, reactionIcon, snippet } from './render.js';
import { createEmojiPanel } from './emojiPanel.js';
import { openSettings } from './settings.js';
import * as shared from './shared.js';

// The window shows the chat title as Telegram has it; before the chat is found, the configured one.
const title = () => tg.chatTitle() || CHAT_TITLE;

let svcStrings = {}; // Telegram's own texts for service messages

const $ = (s) => document.querySelector(s);
const list = $('#list');
const msgsEl = $('#msgs');
const input = $('#input');
const coarse = matchMedia('(pointer: coarse)').matches;

const nodes = new Map(); // id -> { el, sig }
const mediaUrls = new Map(); // message id -> object URL of the feed photo
let dividerId = null;
let loadingOlder = false;
let replyToId = null;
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
    const prevHeight = list.scrollHeight;
    const prevTop = list.scrollTop;
    await loadOlderRaw();
    await ensureParents();
    render();
    list.scrollTop = prevTop + (list.scrollHeight - prevHeight);
  } catch {} finally {
    loadingOlder = false;
    renderTopNote();
  }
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

// Hidden people are left out of the reactor avatars; the numbers stay as Telegram counts them.
function withoutHidden(reactions) {
  return reactions.map((r) => {
    if (!r.peers) return r;
    const peers = r.peers.filter((p) => !F.isHiddenUser(p));
    return { ...r, peers: peers.length ? peers : null };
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
    reactions: withoutHidden(tg.reactionsOf(m)),
    lang: svcStrings,
    myId: tg.myId(),
    supergroup: tg.isSupergroup(),
    chatId: tg.chatId(),
    read: m.out && m.id <= outReadMax,
    rank: F.senderOf(m) ? rankOf(F.senderOf(m)) : '',
  };
}

function sigOf(m, ctx) {
  return JSON.stringify([m.editDate, m.message, ctx.reactions, ctx.parent ? ctx.parent.id : 0, ctx.parentMissing, ctx.read, ctx.rank, ctx.nameOf(ctx.senderId), ctx.parent ? ctx.nameOf(senderFor(ctx.parent)) : '']);
}

function nodeFor(m) {
  const ctx = ctxFor(m);
  const sig = sigOf(m, ctx);
  const cached = nodes.get(m.id);
  if (cached && cached.sig === sig) return cached.el;
  if (m.media?.document && mediaKind(m) === 'sticker') CE.addDocs([m.media.document]);
  const el = buildMessage(m, ctx);
  el.querySelectorAll('.av, .rav').forEach((av) => {
    avatarOf(av.dataset.uid, m.id).then((url) => { if (url) { av.textContent = ''; av.style.backgroundImage = `url("${url}")`; } });
  });
  const photo = el.querySelector('.photo');
  if (photo) {
    if (mediaUrls.has(m.id)) setPhoto(photo, mediaUrls.get(m.id));
    else mediaObserver.observe(photo);
  }
  readObserver.observe(el);
  if (cached) readObserver.unobserve(cached.el);
  nodes.set(m.id, { el, sig });
  return el;
}

function render({ stick = true } = {}) {
  // Only the live tail sticks to the bottom; a jump stretch keeps its place.
  const keepBottom = stick && !F.state.view && atBottom();
  const children = [topNote()];
  let lastDay = null;
  const ids = F.shownIds();
  for (const id of ids) {
    const m = F.get(id);
    const dk = dayKey(m.date);
    if (dk !== lastDay) {
      lastDay = dk;
      const pill = document.createElement('div');
      pill.className = 'pill';
      pill.textContent = dayLabel(m.date);
      children.push(pill);
    }
    if (id === dividerId) {
      const d = document.createElement('div');
      d.className = 'divider';
      d.textContent = T.unreadDivider;
      children.push(d);
    }
    children.push(nodeFor(m));
  }
  // Forget nodes of messages that are gone or hidden now.
  const visible = new Set(ids);
  for (const [id, n] of nodes) if (!visible.has(id)) { readObserver.unobserve(n.el); nodes.delete(id); }
  msgsEl.replaceChildren(...children);
  renderTopNote();
  CE.hydrate(msgsEl);
  if (keepBottom) scrollToBottom();
  updateFabs();
  updateHeaderDate();
}

// ---------- media ----------

function setPhoto(box, url) {
  box.innerHTML = '';
  const img = new Image();
  img.src = url;
  box.appendChild(img);
}

const mediaObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    const box = e.target;
    mediaObserver.unobserve(box);
    const id = Number(box.closest('[data-id]').dataset.id);
    const m = F.get(id);
    if (!m) continue;
    tg.downloadPhoto(m, feedPhotoSize(m.media.photo)?.type).then((buf) => {
      const url = URL.createObjectURL(new Blob([buf], { type: 'image/jpeg' }));
      mediaUrls.set(id, url);
      const live = nodes.get(id)?.el.querySelector('.photo');
      if (live) setPhoto(live, url);
    }).catch(() => {});
  }
}, { root: list, rootMargin: '400px' });

async function openPhoto(id) {
  const m = F.get(id);
  const v = $('#viewer');
  v.innerHTML = '';
  if (mediaUrls.has(id)) { const i = new Image(); i.src = mediaUrls.get(id); v.appendChild(i); }
  v.hidden = false;
  try {
    const buf = await tg.downloadFull(m);
    if (v.hidden) return;
    v.innerHTML = '';
    const img = new Image();
    img.src = URL.createObjectURL(new Blob([buf], { type: 'image/jpeg' }));
    v.appendChild(img);
  } catch {}
}

async function openDoc(box, id) {
  if (box.dataset.loaded) return;
  box.dataset.loaded = '1';
  const m = F.get(id);
  const kind = box.dataset.kind;
  const small = box.querySelector('small');
  if (small) small.textContent = T.loading;
  try {
    const buf = await tg.downloadFull(m);
    const mime = m.media.document.mimeType || 'application/octet-stream';
    const url = URL.createObjectURL(new Blob([buf], { type: mime }));
    box.innerHTML = '';
    if (kind === 'video') {
      const v = document.createElement('video');
      Object.assign(v, { src: url, controls: true, playsInline: true, autoplay: true });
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
  } catch {
    delete box.dataset.loaded;
    if (small) small.textContent = T.tapToLoad;
  }
}

// ---------- read tracking and counters ----------

const visibleNow = new Set();
let readTimer = null;

const readObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const id = Number(e.target.dataset.id);
    if (e.isIntersecting) visibleNow.add(id); else visibleNow.delete(id);
  }
  scheduleRead();
}, { root: list, threshold: 0.6 });

function scheduleRead() {
  clearTimeout(readTimer);
  readTimer = setTimeout(applyRead, 600);
}

// Marks as read what has been on screen; at the very bottom everything, hidden messages included.
function applyRead() {
  if (document.visibilityState !== 'visible' || $('#chat').hidden) return;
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

function updateFabs() {
  const c = F.counters();
  setFab('#fab-hidden', c.hidden, c.hidden > 0);
  setFab('#fab-reactions', c.reactions.length, c.reactions.length > 0);
  setFab('#fab-mentions', c.mentions.length, c.mentions.length > 0);
  setFab('#fab-down', c.unread.length, !!F.state.view || !atBottom());
  document.title = c.unread.length ? `(${c.unread.length}) ${title()}` : title();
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

async function loadPinned() {
  try {
    pinned = await tg.getPinned();
  } catch { return; }
  renderPinbar();
}

// The bar shows the latest pinned message; a tap opens the list of all of them.
function renderPinbar() {
  const bar = $('#pinbar');
  if (!pinned.length) { bar.hidden = true; closePinlist(); return; }
  bar.querySelector('b').textContent = svcStrings.PinnedMessage || '';
  bar.querySelector('.pin-t span').textContent = snippet(pinned[0]);
  bar.querySelector('.pin-n').textContent = pinned.length > 1 ? String(pinned.length) : '';
  bar.hidden = false;
  if (!$('#pinlist').hidden) openPinlist();
}

function openPinlist() {
  const box = $('#pinlist');
  box.innerHTML = `<h4>${esc(svcStrings.PinnedMessages || '')}</h4>` + pinned.map((m) => {
    const uid = senderFor(m);
    return `<button class="pr" data-id="${m.id}"><span class="av" data-uid="${esc(uid)}" style="background-color:${nameColor(uid)}"></span><span class="pr-t"><small>${esc(dayLabel(m.date))}</small><span>${esc(snippet(m))}</span></span></button>`;
  }).join('');
  box.querySelectorAll('.av').forEach((av) => {
    avatarOf(av.dataset.uid)
      .then((url) => { if (url) av.style.backgroundImage = `url("${url}")`; });
  });
  box.hidden = false;
}

function closePinlist() {
  $('#pinlist').hidden = true;
}

async function jumpTo(id) {
  const v = F.state.view;
  const loaded = id >= F.state.minLoaded || (v && id >= v.min && id <= v.max);
  if (!loaded) {
    try { await openViewAt(id); } catch { return; }
  }
  await ensureParents();
  render();
  const el = nodes.get(id)?.el;
  if (!el) return;
  el.scrollIntoView({ block: 'center' });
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
      const members = (await tg.searchMembers(sheet.querySelector('#from-q').value.trim())).filter((u) => !F.isHiddenUser(u.id));
      if (my !== seq) return;
      list.innerHTML = members.map((u) => `<button class="row from-row" data-uid="${esc(u.id)}" data-name="${esc(u.name)}"><span class="rav-big" data-uid="${esc(u.id)}" style="background-color:${nameColor(u.id)}">${esc(([...u.name.trim()][0] || '?').toUpperCase())}</span><span><b>${esc(u.name)}</b>${u.username ? `<small>@${esc(u.username)}</small>` : ''}</span></button>`).join('');
      list.querySelectorAll('.rav-big').forEach((av) => tg.avatar(av.dataset.uid).then((url) => { if (url) { av.textContent = ''; av.style.backgroundImage = `url("${url}")`; } }));
    } catch {}
  };
  let t = null;
  sheet.querySelector('#from-q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 300); });
  sheet.onclick = (e) => {
    if (e.target.closest('[data-x="cancel"]')) { sheet.onclick = null; closeFloating(); return; }
    const r = e.target.closest('.from-row');
    if (!r) return;
    sheet.onclick = null;
    searchFrom = { id: r.dataset.uid, name: r.dataset.name };
    closeFloating();
    runSearch();
  };
  load();
  sheet.querySelector('#from-q').focus();
}

async function runSearch() {
  const q = $('#search-input').value.trim();
  const box = $('#search-res');
  const seq = ++searchSeq;
  if (!q && !searchFrom) { box.hidden = true; $('#search-list').innerHTML = ''; return; }
  try {
    const r = await tg.searchMessages(q, { fromId: searchFrom?.id });
    const found = r.list.filter((m) => !F.isHiddenUser(F.senderOf(m)) && !(F.has(m.id) && F.isHidden(m.id)));
    if (seq !== searchSeq) return;
    $('#search-head').innerHTML = (searchFrom ? `<div class="from-chip"><span>${esc(T.from + searchFrom.name)}</span><button id="from-x">✕</button></div>` : '')
      + `<div class="found-n">${esc(T.foundCount + r.total)}</div>`;
    $('#search-list').innerHTML = found.length
      ? found.map((m) => `<button class="sr" data-id="${m.id}"><b>${esc(m.out ? tg.myName() : whoName(senderFor(m)))}</b><small>${esc(dayLabel(m.date))} ${new Date(m.date * 1000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</small><span>${esc(snippet(m))}</span></button>`).join('')
      : `<div class="sr-none">${esc(T.nothingFound)}</div>`;
    if (!found.length) $('#search-head').querySelector('.found-n')?.remove();
    box.hidden = false;
    box.scrollTop = 0;
  } catch {}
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

async function showWhoReacted(id) {
  try {
    const rows = (await tg.getReactionsList(id)).filter((r) => !F.isHiddenUser(r.id));
    const sheet = $('#sheet');
    sheet.classList.add('whopop');
    sheet.innerHTML = rows.map((r) => `<div class="row who"><span class="av" data-uid="${esc(r.id)}" style="background-color:${nameColor(r.id)}">${esc([...(r.name || '?')][0])}</span><span class="wt"><b>${esc(r.name)}</b><small><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.9a4.3 4.3 0 0 1 7.5 2.6c0 5.4-7.5 10-7.5 10z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>${esc(reactedAt(r.date))}</small></span><span class="r">${reactionIcon(r.key)}</span></div>`).join('');
    sheet.querySelectorAll('.av').forEach((av) => {
      avatarOf(av.dataset.uid, id).then((url) => { if (url) { av.textContent = ''; av.style.backgroundImage = `url("${url}")`; } });
    });
    $('#overlay').hidden = false;
    sheet.hidden = false;
    CE.hydrate(sheet);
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
    <div class="prof-name">${esc(name)}</div>${user ? `<div class="prof-user">@${esc(user)}</div>` : ''}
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
  h += `<div class="menu-items"><button data-a="reply"><span>↩</span>${esc(T.reply)}</button>`;
  if (m.message) h += `<button data-a="copy"><span>⧉</span>${esc(T.copy)}</button>`;
  h += '</div>';
  menu.innerHTML = h;
  menu.dataset.id = id;
  $('#overlay').hidden = false;
  menu.hidden = false;
  const rect = el.getBoundingClientRect();
  const top = Math.min(Math.max(rect.bottom + 6, 70), window.innerHeight - menu.offsetHeight - 10);
  menu.style.top = `${Math.max(10, top)}px`;
  CE.hydrate(menu);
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
  setPhotoAttachment(null);
}

function setReply(id) {
  replyToId = id;
  const bar = $('#reply-bar');
  if (!id) { bar.hidden = true; return; }
  const m = F.get(id);
  $('#reply-name').textContent = T.replyTo + (m.out ? tg.myName() : whoName(senderFor(m)));
  $('#reply-text').textContent = snippet(m);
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
  sending = true;
  $('#send').disabled = true;
  try {
    const m = pendingPhoto
      ? await tg.sendPhoto(pendingPhoto.bytes, text, entities, replyToId)
      : await tg.sendText(text, entities, replyToId);
    clearComposer();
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
  } catch {}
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
      if (tg.isOurPeer(u.message?.peerId)) queueFetch(u.message.id);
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
let syncing = false;
async function sync() {
  if (syncing) return;
  syncing = true;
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
      nodes.clear();
    }
    F.add(all);
    const rs = await tg.getReadState();
    F.state.readMax = Math.max(F.state.readMax, rs.readInboxMaxId);
    outReadMax = Math.max(outReadMax, rs.readOutboxMaxId);
    await loadUnreadReactions();
    await ensureParents();
    render();
  } catch {} finally {
    syncing = false;
  }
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
    updateFabs();
    scheduleRead();
  }, { passive: true });

  let clickTimer = null;
  msgsEl.addEventListener('click', (e) => {
    const t = e.target;
    if (t.closest('a')) return;
    const msgEl = t.closest('[data-id]');
    if (!msgEl) return;
    const id = Number(msgEl.dataset.id);
    const sp = t.closest('.spoiler');
    if (sp) { sp.classList.add('open'); return; }
    const who = t.closest('.av, .name');
    if (who) { if (who.dataset.uid !== tg.chatId() && !tg.isChannelId(who.dataset.uid)) openProfile(who.dataset.uid, e.clientX, e.clientY); return; }
    const chip = t.closest('.chip');
    if (chip) { toggleReaction(id, chip.dataset.r); return; }
    // A tap on the free part of the reactions row shows who reacted.
    if (t.closest('.rx')) { showWhoReacted(id); return; }
    const q = t.closest('.quote[data-jump]');
    if (q) { jumpTo(Number(q.dataset.jump)); return; }
    if (t.closest('.photo')) { openPhoto(id); return; }
    const doc = t.closest('.doc');
    if (doc) { openDoc(doc, id); return; }
    if (!t.closest('.bubble')) return;
    // Two or three quick taps select a word or the whole text, so no menu then.
    if (e.detail > 1) { clearTimeout(clickTimer); clickTimer = null; return; }
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => { clickTimer = null; if (String(window.getSelection()).trim()) return; openMenu(id); }, 260);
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
    closeFloating();
    if (a.dataset.a === 'reply') setReply(id);
    if (a.dataset.a === 'copy') navigator.clipboard?.writeText(F.get(id)?.message || '').catch(() => {});
  });
  $('#viewer').addEventListener('click', () => { $('#viewer').hidden = true; });

  // Counters
  $('#fab-mentions').addEventListener('click', () => {
    const next = F.counters().mentions[0];
    if (next) { F.markMentionsSeen([next]); jumpTo(next); }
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
    const r = e.target.closest('.pr');
    if (!r) return;
    closePinlist();
    jumpTo(Number(r.dataset.id));
  });
  // A tap anywhere else closes the list.
  document.addEventListener('click', () => { if (!$('#pinlist').hidden) closePinlist(); });
  $('#fab-down').addEventListener('click', () => {
    // From a jump stretch, back to the latest messages.
    if (F.state.view) { F.state.view = null; render({ stick: false }); scrollToBottom(); return; }
    const first = F.counters().unread[0];
    const el = first && nodes.get(first)?.el;
    if (el && el.getBoundingClientRect().top > list.getBoundingClientRect().bottom) jumpTo(first);
    else scrollToBottom();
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
  $('#fab-hidden').title = T.fabHidden;
  $('#fab-reactions').title = T.fabReactions;
  $('#fab-mentions').title = T.fabMentions;
  $('#fab-down').title = T.fabNew;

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
  input.addEventListener('paste', (e) => {
    e.preventDefault();
    document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
  });
  $('#send').addEventListener('click', send);
  $('#reply-x').addEventListener('click', () => setReply(null));
  $('#photo-x').addEventListener('click', () => setPhotoAttachment(null));
  $('#attach').addEventListener('click', () => $('#file').click());
  $('#file').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) setPhotoAttachment(await preparePhoto(f));
  });

  let panelReady = false;
  $('#emoji-btn').addEventListener('click', () => {
    const panel = $('#emoji-panel');
    if (!panelReady) {
      panelReady = true;
      createEmojiPanel(panel, {
        custom: tg.isPremium(),
        onPick: (p) => {
          if (p.e) insertAtCaret(document.createTextNode(p.e));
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

  $('#search-btn').addEventListener('click', openSearch);
  $('#search-x').addEventListener('click', closeSearch);
  $('#search-input').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 400); });
  $('#search-input').addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSearch(); });
  $('#search-from').addEventListener('click', pickSearchAuthor);
  $('#search-res').addEventListener('click', (e) => {
    if (e.target.closest('#from-x')) { searchFrom = null; runSearch(); return; }
    const r = e.target.closest('.sr');
    if (!r) return;
    const id = Number(r.dataset.id);
    closeSearch();
    jumpTo(id);
  });

  $('#gear').addEventListener('click', () => openSettings(async () => {
    await ensureParents();
    render();
  }));

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { sync(); scheduleRead(); shared.pull(); } else shared.flushNow();
  });
  window.addEventListener('online', () => { updateStatus(); sync(); });
  window.addEventListener('offline', updateStatus);
  setInterval(updateStatus, 1000);
  setInterval(() => { if (document.visibilityState === 'visible') sync(); }, 30000);
}

// REQUEST BUDGET EXCEPTION: opening the chat needs read state, available reactions, history down to
// the first unread message, reply parents and unread reactions; each is a single batched request.
export async function startChat(found) {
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
  try { avail = await tg.getAvailableReactions(); } catch {}
  svcStrings = await tg.serviceStrings();
  loadPinned();
  const rs = await tg.getReadState();
  F.state.readMax = rs.readInboxMaxId;
  outReadMax = rs.readOutboxMaxId;
  const first = await tg.getHistory({ limit: 50 });
  if (first.length < 50) F.state.reachedStart = true;
  F.add(first);
  let pages = 0;
  while (!F.state.reachedStart && F.state.minLoaded > F.state.readMax + 1 && pages++ < 10) await loadOlderRaw();
  await ensureParents();
  await loadUnreadReactions();
  const firstUnread = F.visibleIds().find((id) => id > F.state.readMax && !F.get(id).out);
  dividerId = firstUnread || null;
  render();
  const el = msgsEl.querySelector('.divider');
  if (el) el.scrollIntoView({ block: 'start' });
  else scrollToBottom();
  updateFabs();
  tg.onUpdate(handleUpdate);
  tg.getRanks().then((r) => { ranks = r; render(); }).catch(() => {});
  shared.pull(async () => { await ensureParents(); render(); });
}
