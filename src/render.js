// Builds message DOM from GramJS messages. No Telegram calls here.
import { T } from './texts.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const NAME_COLORS = ['#e17076', '#eda86c', '#a695e7', '#7bc862', '#6ec9cb', '#65aadd', '#ee7aae'];
export function nameColor(id) {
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
    case 'MessageEntityMentionName':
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

// The largest photo size that is still at most 1280px, for the feed.
export function feedPhotoSize(photo) {
  const sizes = (photo.sizes || []).filter((s) => s.className === 'PhotoSize' || s.className === 'PhotoSizeProgressive');
  if (!sizes.length) return null;
  sizes.sort((a, b) => a.w - b.w);
  return sizes.filter((s) => Math.max(s.w, s.h) <= 1280).pop() || sizes[0];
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
  if (kind) return text ? `${mediaLabel(kind)}, ${text}` : mediaLabel(kind);
  return text;
}

const time = (date) => new Date(date * 1000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

export function dayKey(date) {
  const d = new Date(date * 1000);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

export function dayLabel(date) {
  const d = new Date(date * 1000);
  const opts = { day: 'numeric', month: 'long' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString('ru-RU', opts);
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
  return '<div class="rx">' + ctx.reactions.map((r) => `<button class="chip${r.mine ? ' me' : ''}" data-r="${esc(r.key)}">${reactionIcon(r.key)} ${r.peers ? `<span class="ravs">${r.peers.map((u) => `<span class="rav" data-uid="${esc(u)}" style="background-color:${nameColor(u)}"></span>`).join('')}</span>` : r.count}</button>`).join('') + '</div>';
}

/**
 * ctx: { senderId, nameOf(id), parentId, parent, parentMissing, reactions: [{key,count,mine}] }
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
  h += '<div class="bubble">';
  if (!m.out) {
    const tag = ctx.rank ? `<span class="rank" style="color:${nameColor(ctx.senderId)}">${esc(ctx.rank)}</span>` : '';
    h += `<div class="name-row"><div class="name" data-uid="${esc(ctx.senderId)}" style="color:${nameColor(ctx.senderId)}">${esc(ctx.nameOf(ctx.senderId))}</div>${tag}</div>`;
  }
  if (ctx.parentId) {
    if (ctx.parent) {
      const pn = ctx.parent.out ? ctx.myName : ctx.nameOf(ctx.parentSender);
      h += `<div class="quote" data-jump="${ctx.parentId}"><b>${esc(pn)}</b><span>${esc(snippet(ctx.parent))}</span></div>`;
    } else if (ctx.parentMissing) {
      h += `<div class="quote deleted"><span>${esc(T.deleted)}</span></div>`;
    }
  }
  const kind = mediaKind(m);
  if (kind === 'photo') {
    const size = feedPhotoSize(m.media.photo);
    const ratio = size ? `${size.w} / ${size.h}` : '4 / 3';
    h += `<div class="photo" data-kind="photo" style="aspect-ratio:${ratio}"></div>`;
  } else if (kind === 'sticker') {
    h += `<div class="sticker ce" data-ce="${m.media.document.id.toString()}"></div>`;
  } else if (kind === 'poll') {
    h += `<div class="poll">📊 ${esc(T.poll)}: ${esc(pollQuestion(m))}</div>`;
  } else if (kind) {
    const label = kind === 'file' ? fileName(m) : mediaLabel(kind);
    const icon = { video: '▶', voice: '🎤', file: '📄' }[kind];
    h += `<div class="doc" data-kind="${kind}"><span class="doc-ic">${icon}</span><span class="doc-t"><b>${esc(label)}</b><small>${esc(T.tapToLoad)}</small></span></div>`;
  }
  const meta = `<span class="meta">${m.editDate && !m.editHide ? esc(T.edited) + ' ' : ''}${time(m.date)}${m.out ? `<span class="ck${ctx.read ? ' rd' : ''}">${ctx.read ? '✓✓' : '✓'}</span>` : ''}</span>`;
  h += `<div class="text">${renderText(m.message, m.entities)}${meta}</div>`;
  h += reactionsRow(ctx);
  h += '</div>';
  el.innerHTML = h;
  return el;
}
