// Builds message DOM from GramJS messages. No Telegram calls here.
import { T } from './texts.js';
import { strippedJpg } from './telegram.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const NAME_COLORS = ['#e17076', '#eda86c', '#a695e7', '#7bc862', '#6ec9cb', '#65aadd', '#ee7aae'];
let colorSource = () => '';
export const setColorSource = (f) => { colorSource = f; };
// The first letter of a name, for an avatar without a photo.
export const initial = (name) => ([...String(name || '?').trim()][0] || '?').toUpperCase();

export function nameColor(id) {
  const real = colorSource(id);
  if (real) return real;
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return NAME_COLORS[h % NAME_COLORS.length];
}

function safeUrl(u) {
  try {
    const x = new URL(u);
    if (['http:', 'https:', 'tg:', 'mailto:'].includes(x.protocol)) return u;
  } catch {}
  return null;
}

const URL_RE = /\bhttps?:\/\/[^\s<]+[^\s<.,:;"')\]!?]/g;
const linkify = (escaped) => escaped.replace(URL_RE, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);

function wrap(seg, e, raw) {
  switch (e.className) {
    case 'MessageEntityBold': return `<b>${seg}</b>`;
    case 'MessageEntityItalic': return `<i>${seg}</i>`;
    case 'MessageEntityUnderline': return `<u>${seg}</u>`;
    case 'MessageEntityStrike': return `<s>${seg}</s>`;
    case 'MessageEntityCode': return `<code>${seg}</code>`;
    case 'MessageEntityPre': return `<pre>${seg}</pre>`;
    case 'MessageEntitySpoiler': return `<span class="spoiler">${seg}</span>`;
    case 'MessageEntityBlockquote': return `<blockquote>${seg}</blockquote>`;
    case 'MessageEntityUrl': {
      const href = safeUrl(/^[a-z]+:/i.test(raw) ? raw : 'https://' + raw);
      return href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${seg}</a>` : seg;
    }
    case 'MessageEntityTextUrl': {
      const href = safeUrl(e.url);
      return href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${seg}</a>` : seg;
    }
    case 'MessageEntityEmail': return `<a href="mailto:${esc(raw)}">${seg}</a>`;
    case 'MessageEntityMention':
      return /^@\w+$/.test(raw) ? `<a class="mention" href="https://t.me/${esc(raw.slice(1))}" target="_blank" rel="noopener noreferrer">${seg}</a>` : `<span class="mention">${seg}</span>`;
    case 'MessageEntityMentionName':
      return `<a class="mention" href="tg://user?id=${esc(String(e.userId))}">${seg}</a>`;
    case 'MessageEntityHashtag':
    case 'MessageEntityCashtag':
    case 'MessageEntityBotCommand':
      return `<span class="mention">${seg}</span>`;
    case 'MessageEntityCustomEmoji':
      return `<span class="ce" data-ce="${e.documentId.toString()}" data-alt="${esc(raw)}">${seg}</span>`;
    default: return seg;
  }
}

// Telegram entity offsets are UTF-16 code units, the same as JS string indexes.
export function renderText(text, entities) {
  if (!text) return '';
  let out = '';
  if (!entities || !entities.length) {
    out = linkify(esc(text));
  } else {
    const points = new Set([0, text.length]);
    for (const e of entities) {
      points.add(Math.min(text.length, e.offset));
      points.add(Math.min(text.length, e.offset + e.length));
    }
    const p = [...points].sort((a, b) => a - b);
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i];
      const b = p[i + 1];
      let seg = esc(text.slice(a, b));
      // Outer entities (longer ones) wrap last, so nesting stays valid.
      const active = entities.filter((e) => e.offset <= a && e.offset + e.length >= b).sort((x, y) => x.length - y.length);
      for (const e of active) seg = wrap(seg, e, text.slice(e.offset, e.offset + e.length));
      out += seg;
    }
  }
  return out.replace(/\n/g, '<br>');
}

const attr = (doc, name) => doc?.attributes?.find((a) => a.className === name);

// Kind of media for display: photo, sticker, video, voice, file, poll, or null.
export function mediaKind(m) {
  const md = m.media;
  if (!md) return null;
  if (md.className === 'MessageMediaPhoto' && md.photo) return 'photo';
  if (md.className === 'MessageMediaPoll') return 'poll';
  if (md.className === 'MessageMediaDocument' && md.document) {
    const d = md.document;
    if (attr(d, 'DocumentAttributeSticker')) return 'sticker';
    const audio = attr(d, 'DocumentAttributeAudio');
    if (audio?.voice) return 'voice';
    if (attr(d, 'DocumentAttributeVideo') || d.mimeType?.startsWith('video/')) return 'video';
    return 'file';
  }
  return null;
}

export function mediaLabel(kind) {
  return { photo: T.photo, sticker: T.sticker, video: T.video, voice: T.voice, file: T.file, poll: T.poll }[kind] || '';
}

export function fileName(m) {
  return attr(m.media?.document, 'DocumentAttributeFilename')?.fileName || T.file;
}

// The medium photo size for the feed: the largest that is still at most 800px.
export function feedPhotoSize(photo) {
  const sizes = (photo.sizes || []).filter((s) => s.className === 'PhotoSize' || s.className === 'PhotoSizeProgressive');
  if (!sizes.length) return null;
  sizes.sort((a, b) => a.w - b.w);
  return sizes.filter((s) => Math.max(s.w, s.h) <= 800).pop() || sizes[0];
}

// Tiny preview that comes inside the message itself (no download), for the quote of a reply to a photo.
const thumbCache = new Map();
function quoteThumb(m) {
  const md = m.media;
  const sizes = md?.photo?.sizes || md?.document?.thumbs || [];
  const st = sizes.find((x) => x.className === 'PhotoStrippedSize');
  if (!st) return '';
  const key = (md.photo || md.document).id.toString();
  if (!thumbCache.has(key)) thumbCache.set(key, URL.createObjectURL(new Blob([strippedJpg(st.bytes)], { type: 'image/jpeg' })));
  return thumbCache.get(key);
}

// The small blurred picture Telegram sends with a video (no extra request).
export function videoThumb(m) {
  const d = m.media?.document;
  const st = d?.thumbs?.find((x) => x.className === 'PhotoStrippedSize');
  if (!st) return '';
  const key = 'v' + d.id.toString();
  if (!thumbCache.has(key)) thumbCache.set(key, URL.createObjectURL(new Blob([strippedJpg(st.bytes)], { type: 'image/jpeg' })));
  return thumbCache.get(key);
}

// Duration of a video as m:ss (h:mm:ss from an hour).
const clock = (sec) => {
  const t = Math.round(sec);
  const s = String(t % 60).padStart(2, '0');
  const m = Math.floor(t / 60);
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${s}` : `${m}:${s}`;
};

// The line of a message in the lists (search, pinned, my messages, the windows of the counters): a small picture before the text for a photo,
// a video, a file with a preview or a link with a picture (taken from the message itself, no request), and the text of the message.
// The word Video is shown only when there is no picture and no text; the word Photo never.
export function rowThumb(m) {
  const md = m.media;
  const holder = md?.photo || md?.document || (md?.className === 'MessageMediaWebPage' ? md.webpage?.photo : null);
  const sizes = holder?.sizes || holder?.thumbs || [];
  const st = sizes.find((x) => x.className === 'PhotoStrippedSize');
  if (!st || !holder.id) return '';
  const key = 'r' + holder.id.toString();
  if (!thumbCache.has(key)) thumbCache.set(key, URL.createObjectURL(new Blob([strippedJpg(st.bytes)], { type: 'image/jpeg' })));
  return thumbCache.get(key);
}

export function rowContent(m, full = false) {
  const thumb = rowThumb(m);
  const kind = mediaKind(m);
  const own = (m.message || '').replace(/\s+/g, ' ');
  // full (the windows): the whole text of the message; without full: one line of it.
  const body = full ? m.message || '' : own.slice(0, 120);
  let text;
  if (kind === 'file') text = `📄 ${fileName(m)}${body ? ', ' + body : ''}`; // a file always keeps its name
  else if (thumb) text = body;
  // Without a picture the word Video (never Photo) stays only when the message has no text of its own.
  else text = m.message && (!kind || kind === 'photo' || kind === 'video') ? body : full && m.message ? m.message : snippet(m);
  const round = kind === 'video' && attr(m.media.document, 'DocumentAttributeVideo')?.roundMessage;
  return `<span class="rt">${thumb ? `<img class="rthumb${round ? ' round' : ''}" src="${thumb}" alt="">` : ''}<span class="rtx">${esc(text)}</span></span>`;
}

function pollQuestion(m) {
  const q = m.media.poll?.question;
  return typeof q === 'string' ? q : q?.text || '';
}

export function snippet(m) {
  if (!m) return '';
  const kind = mediaKind(m);
  const text = (m.message || '').replace(/\s+/g, ' ').slice(0, 120);
  if (kind === 'poll') return `${T.poll}: ${pollQuestion(m)}`;
  if (kind === 'file') return `📄 ${fileName(m)}${text ? ', ' + text : ''}`;
  // A photo is never named by the word Photo: only its text (a picture stands beside it where there is room).
  if (kind === 'photo') return text;
  if (kind) return text ? `${mediaLabel(kind)}, ${text}` : mediaLabel(kind);
  return text;
}

const time = (date) => new Date(date * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

export function dayKey(date) {
  const d = new Date(date * 1000);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

export function dayLabel(date) {
  const d = new Date(date * 1000);
  const opts = { day: 'numeric', month: 'long' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString('en-US', opts);
}

export function reactionIcon(key) {
  // A lone symbol such as the heart arrives without the emoji marker and would be drawn as a coloured text glyph.
  if (key.startsWith('e:')) { const em = key.slice(2); return esc(em.length === 1 && /[\u2600-\u27BF]/.test(em) ? em + '\uFE0F' : em); }
  if (key.startsWith('c:')) return `<span class="ce" data-ce="${esc(key.slice(2))}"></span>`;
  return '⭐';
}

// Builds the line the way Telegram Android does (MessageObject), with its own strings.
function serviceText(m, ctx) {
  const L = ctx.lang || {};
  const a = m.action;
  const sender = ctx.senderId;
  const actor = ctx.nameOf(sender);
  const me = ctx.myId;
  const s = (key, un1 = '', un2 = '') => (L[key] ? L[key].replace('un1', un1).replace('un2', un2) : null);
  let out = null;
  switch (a?.className) {
    case 'MessageActionChatAddUser': {
      const users = (a.users || []).map(String);
      const names = users.map((u) => ctx.nameOf(u)).join(', ');
      if (users.length === 1) {
        const who = users[0];
        if (who === sender) {
          if (ctx.supergroup) out = who === me ? s('ChannelMegaJoined') : s('ActionAddUserSelfMega', actor);
          else out = m.out ? s('ActionAddUserSelfYou') : s('ActionAddUserSelf', actor);
        } else if (m.out) out = s('ActionYouAddUser', '', names);
        else if (who === me) out = ctx.supergroup ? s('MegaAddedBy', actor) : s('ActionAddUserYou', actor);
        else out = s('ActionAddUser', actor, names);
      } else out = m.out ? s('ActionYouAddUser', '', names) : s('ActionAddUser', actor, names);
      break;
    }
    case 'MessageActionChatJoinedByLink':
      out = m.out ? s('ActionInviteYou') : s('ActionInviteUser', actor);
      break;
    case 'MessageActionChatJoinedByRequest':
      out = sender === me ? s('RequestToJoinGroupApproved') : s('UserAcceptedToGroupAction', actor);
      break;
    case 'MessageActionChatDeleteUser': {
      const who = a.userId.toString();
      if (who === sender) out = m.out ? s('ActionYouLeftUser') : s('ActionLeftUser', actor);
      else if (m.out) out = s('ActionYouKickUser', '', ctx.nameOf(who));
      else if (who === me) out = s('ActionKickUserYou', actor);
      else out = s('ActionKickUser', actor, ctx.nameOf(who));
      break;
    }
    case 'MessageActionPollAppendAnswer':
    case 'MessageActionPollDeleteAnswer': {
      const added = a.className === 'MessageActionPollAppendAnswer';
      const text = a.answer?.text?.text || '';
      const keyYou = added ? 'PollAddingActionYou' : 'PollRemovedActionYou';
      const keyOther = added ? 'PollAddingActionOther' : 'PollRemovedActionOther';
      const line = m.out ? L[keyYou] : L[keyOther];
      if (line) out = line.replace(/\\/g, '').replace('%1$s', actor).replace('%2$s', text).replace('%s', text);
      break;
    }
    case 'MessageActionPinMessage':
      out = pinnedText(ctx.parent, actor, s, L);
      break;
  }
  return out || T.service;
}

function pinnedText(p, actor, s, L) {
  if (!p) return s('ActionPinnedNoText', actor);
  const kind = mediaKind(p);
  if (kind === 'poll') return s(p.media.poll?.quiz ? 'ActionPinnedQuiz' : 'ActionPinnedPoll', actor);
  const key = { photo: 'ActionPinnedPhoto', video: 'ActionPinnedVideo', voice: 'ActionPinnedVoice', sticker: 'ActionPinnedSticker', file: 'ActionPinnedFile' }[kind];
  if (key) return s(key, actor);
  const text = p.message || '';
  if (!text || !L.ActionPinnedText) return s('ActionPinnedNoText', actor);
  const cut = [...text].length > 20 ? [...text].slice(0, 20).join('') + '...' : text;
  return L.ActionPinnedText.replace('%1$s', cut).replace('un1', actor);
}

// Reaction chips under a message or a service line: reactor avatars when only a few, else the count.
function reactionsRow(ctx) {
  if (!ctx.reactions.length) return '';
  return '<div class="rx">' + ctx.reactions.map((r) => `<button class="chip${r.mine ? ' me' : ''}" data-r="${esc(r.key)}">${reactionIcon(r.key)} ${r.peers ? `<span class="ravs">${r.peers.map((u) => `<span class="rav" data-uid="${esc(u)}" style="background-color:${nameColor(u)}">${esc(initial(ctx.nameOf(u)))}</span>`).join('')}</span>` : r.count}</button>`).join('') + '</div>';
}

// The rows of an album's tiles, as Telegram lays them out: 2 side by side, 3 as one wide over two, 4 as two rows of two,
// more in rows of three with the shorter rows first (5: 2+3, 7: 2+2+3, 10: 2+2+3+3).
export function albumRows(n) {
  if (n <= 2) return [n];
  if (n === 3) return [1, 2];
  if (n === 4) return [2, 2];
  const rows = [];
  let left = n;
  while (left % 3 && left > 4) { rows.push(2); left -= 2; }
  while (left > 0) { const k = left === 4 ? 2 : 3; rows.push(k); left -= k; }
  return rows;
}

// The tiles of an album (photos and videos of messages sent together): each tile is one message, data-mid names it.
function albumGrid(list) {
  let h = '<div class="album">';
  let i = 0;
  for (const k of albumRows(list.length)) {
    h += `<div class="arow" style="aspect-ratio:${k === 1 ? '2 / 1' : k + ' / ' + (k === 2 ? 1 : 1.2)}">`;
    for (const x of list.slice(i, i + k)) {
      if (mediaKind(x) === 'photo') h += `<div class="photo" data-kind="photo" data-mid="${x.id}"></div>`;
      else {
        const v = attr(x.media.document, 'DocumentAttributeVideo');
        const thumb = videoThumb(x);
        h += `<div class="doc vid" data-kind="video" data-mid="${x.id}">${thumb ? `<img src="${thumb}" alt="">` : ''}<span class="doc-ic">▶</span>${v?.duration ? `<span class="vlen">${clock(v.duration)}</span>` : ''}<small class="vst"></small></div>`;
      }
    }
    h += '</div>';
    i += k;
  }
  return h + '</div>';
}

/**
 * ctx: { senderId, nameOf(id), parentId, parent, parentMissing, parentHidden, quoteText, reactions: [{key,count,mine}] }
 */
export function buildMessage(m, ctx) {
  const el = document.createElement('div');
  el.dataset.id = m.id;
  if (m.className === 'MessageService') {
    el.className = 'svc';
    el.innerHTML = `<span>${esc(serviceText(m, ctx))}</span>${reactionsRow(ctx)}`;
    return el;
  }
  el.className = 'msg ' + (m.out ? 'out' : 'in');
  let h = '';
  if (!m.out) {
    const letter = [...(ctx.nameOf(ctx.senderId) || '?').trim()][0] || '?';
    h += `<div class="av" data-uid="${esc(ctx.senderId)}" style="background-color:${nameColor(ctx.senderId)}">${esc(letter.toUpperCase())}</div>`;
  }
  // A reply with a photo or an album is as wide as the photo, as in Telegram: the photo fills the bubble edge to edge, a long quote is cut.
  const wideKind = ctx.parentId && (ctx.album ? 'album' : mediaKind(m) === 'photo' ? 'photo' : '');
  const wideSize = wideKind === 'photo' ? feedPhotoSize(m.media.photo) : null;
  const wideR = wideSize ? (wideSize.w / wideSize.h).toFixed(4) : '1.3333';
  h += wideKind ? `<div class="bubble wide w-${wideKind}" style="--r:${wideR}">` : '<div class="bubble">';
  if (!m.out) {
    const tag = !ctx.rank ? '' : ctx.rankPlain ? `<span class="rank plain">${esc(ctx.rank)}</span>` : `<span class="rank" style="color:${nameColor(ctx.senderId)}">${esc(ctx.rank)}</span>`;
    h += `<div class="name-row"><div class="name" data-uid="${esc(ctx.senderId)}" style="color:${nameColor(ctx.senderId)}">${esc(ctx.nameOf(ctx.senderId))}</div>${ctx.status ? `<span class="ce est" data-ce="${esc(ctx.status)}"></span>` : ''}${tag}</div>`;
  }
  if (ctx.fwd?.hidden) {
    h += `<div class="fwd">${esc(T.forwardedFrom)} 🗑️</div>`;
  } else if (ctx.fwd) {
    const f = ctx.fwd;
    const c = nameColor(f.id || f.name);
    h += `<div class="fwd${f.link ? ' go' : ''}"${f.link ? ` data-link="${esc(f.link)}"` : ''}>${esc(T.forwardedFrom)} <span class="fav"${f.id ? ` data-uid="${esc(f.id)}"` : ''} style="background-color:${c}">${esc(initial(f.name))}</span><b style="color:${c}">${esc(f.name)}</b></div>`;
  }
  if (ctx.parentId) {
    if (ctx.parentHidden) {
      h += '<div class="quote hid">🗑️</div>';
    } else if (ctx.parent) {
      const pn = ctx.parent.out ? ctx.myName : ctx.nameOf(ctx.parentSender);
      const svc = ctx.parent.className === 'MessageService';
      const thumb = svc || ctx.parentMasked ? '' : quoteThumb(ctx.parent);
      const line = ctx.parentMasked ? '🔒' : ctx.quoteText ? ctx.quoteText.replace(/\s+/g, ' ').slice(0, 120) : svc ? serviceText(ctx.parent, { ...ctx, senderId: ctx.parentSender, parent: null })
        : thumb && mediaKind(ctx.parent) === 'photo' ? (ctx.parent.message || '').replace(/\s+/g, ' ').slice(0, 120)
        : snippet(ctx.parent);
      h += `<div class="quote${thumb ? ' has-thumb' : ''}" data-jump="${ctx.parentId}">${thumb ? `<img class="qthumb" src="${thumb}" alt="">` : ''}<div class="qt"><b>${esc(pn)}</b><span>${esc(line)}</span></div></div>`;
    } else if (ctx.parentMissing) {
      h += `<div class="quote deleted"><span>${esc(T.deleted)}</span></div>`;
    }
  }
  const kind = mediaKind(m);
  if (ctx.album) {
    h += albumGrid(ctx.album);
  } else if (kind === 'photo') {
    const size = feedPhotoSize(m.media.photo);
    const ratio = size ? `${size.w} / ${size.h}` : '4 / 3';
    h += `<div class="photo" data-kind="photo" style="aspect-ratio:${ratio}"></div>`;
  } else if (kind === 'sticker') {
    h += `<div class="sticker ce" data-ce="${m.media.document.id.toString()}"></div>`;
  } else if (kind === 'poll') {
    const answers = (m.media.poll?.answers || []).map((x) => `<li>${esc(typeof x.text === 'string' ? x.text : x.text?.text || '')}</li>`).join('');
    h += `<div class="poll"><small>📊 ${esc(T.poll)}</small><b>${esc(pollQuestion(m))}</b><ul>${answers}</ul></div>`;
  } else if (kind === 'video' && videoThumb(m)) {
    const v = attr(m.media.document, 'DocumentAttributeVideo');
    const round = !!v?.roundMessage;
    const ratio = round ? '1 / 1' : v?.w && v?.h ? `${v.w} / ${v.h}` : '16 / 9';
    const r = round ? 1 : v?.w && v?.h ? (v.w / v.h).toFixed(4) : 1.7778;
    const len = v?.duration ? `<span class="vlen">${clock(v.duration)}</span>` : '';
    h += `<div class="doc vid${round ? ' round' : ''}" data-kind="video" style="aspect-ratio:${ratio};--r:${r}"><img src="${videoThumb(m)}" alt=""><span class="doc-ic">▶</span>${len}<small class="vst"></small></div>`;
  } else if (kind) {
    const label = kind === 'file' ? fileName(m) : mediaLabel(kind);
    const icon = { video: '▶', voice: '🎤', file: '📄' }[kind];
    h += `<div class="doc" data-kind="${kind}"><span class="doc-ic">${icon}</span><span class="doc-t"><b>${esc(label)}</b><small>${esc(T.tapToLoad)}</small></span></div>`;
  }
  const meta = `<span class="meta">${ctx.replies ? `<button class="rpl" data-replies="${m.id}">@ ${ctx.replies}</button>` : ''}${m.editDate && !m.editHide ? esc(T.edited) + ' ' : ''}${time(m.date)}${m.out ? `<span class="ck${ctx.read ? ' rd' : ''}">${ctx.read ? '✓✓' : '✓'}</span>` : ''}</span>`;
  h += `<div class="text">${renderText(m.message, m.entities)}${meta}</div>`;
  h += reactionsRow(ctx);
  h += '</div>';
  el.innerHTML = h;
  return el;
}
