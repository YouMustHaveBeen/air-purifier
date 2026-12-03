// The only module that talks to Telegram (GramJS over WSS). Everything else gets plain data or GramJS messages from here.
import { TelegramClient, Api } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { CustomFile } from 'telegram/client/uploads';
import bigInt from 'big-integer';
import { API_ID, API_HASH, CHAT_KEY, DATA_CHANNEL } from './config.js';
import { DEFAULT_REACTIONS } from './emoji.js';
import { store } from './store.js';

let client = null;
let me = null;
let info = null; // stored chat: { t: 'channel' | 'chat', id, h }
let peer = null;
const names = new Map();

export function init() {
  client = new TelegramClient(new StringSession(store.get('session', '')), API_ID, API_HASH, {
    connectionRetries: 1e9,
    autoReconnect: true,
    // A page served over https may only open secure websockets.
    useWSS: true,
    deviceModel: 'Air purifier',
    systemVersion: navigator.platform || 'Web',
    appVersion: '1.0',
    langCode: 'ru',
    systemLangCode: 'ru',
  });
  client.setLogLevel('none');
}

export const isConnected = () => !!client?.connected;
export const myId = () => (me ? me.id.toString() : '');
export const myName = () => (me ? displayName(me) : '');
export const isPremium = () => !!me?.premium;

function saveSession() {
  store.set('session', client.session.save());
}

export async function connect() {
  await client.connect();
}

export async function isAuthorized() {
  return client.checkAuthorization();
}

export async function loadMe() {
  me = await client.getMe();
  rememberEntity(me);
  saveSession();
}

function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// QR login: the phone app scans tg://login?token=…; a cloud password is asked only if one is set.
// Written here instead of GramJS's helper, which fails when the account lives on another data center
// or has a cloud password, and when the token is re-exported after a successful scan.
export async function loginWithQr({ onQr, password, onError }) {
  const creds = { apiId: API_ID, apiHash: API_HASH };
  let wake = null;
  let active = true;
  client.addEventHandler((u) => { if (active && u.className === 'UpdateLoginToken' && wake) wake(); });
  const passwordStep = () => client.signInWithPassword(creds, { password, onError });
  try {
    for (;;) {
      let r;
      try {
        r = await client.invoke(new Api.auth.ExportLoginToken({ ...creds, exceptIds: [] }));
      } catch (e) {
        if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') { await passwordStep(); break; }
        throw e;
      }
      if (r.className === 'auth.LoginToken') {
        await onQr(`tg://login?token=${b64url(r.token)}`);
        // Wait for the scan, or refresh the code shortly before it expires.
        const ms = Math.max(5, r.expires - Math.floor(Date.now() / 1000) - 2) * 1000;
        await new Promise((res) => { wake = res; setTimeout(res, ms); });
        wake = null;
        continue;
      }
      if (r.className === 'auth.LoginTokenMigrateTo') {
        await client._switchDC(r.dcId);
        try {
          await client.invoke(new Api.auth.ImportLoginToken({ token: r.token }));
        } catch (e) {
          if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') { await passwordStep(); break; }
          throw e;
        }
        break;
      }
      if (r.className === 'auth.LoginTokenSuccess') break;
    }
  } finally {
    active = false;
  }
  saveSession();
}

export async function loginWithPhone({ phone, code, password, onError }) {
  await client.start({
    phoneNumber: phone,
    phoneCode: code,
    password,
    onError,
    // The app never signs up new accounts.
    firstAndLastNames: async () => { throw new Error('NOT_REGISTERED'); },
  });
  saveSession();
}

export async function logout() {
  try { await client.invoke(new Api.auth.LogOut()); } catch {}
}

export function displayName(e) {
  if (!e) return '';
  if (e.className === 'User') return [e.firstName, e.lastName].filter(Boolean).join(' ') || (e.username ? '@' + e.username : '');
  return e.title || '';
}

const entities = new Map(); // id -> User or Chat, for profile photos
function rememberEntity(e) {
  if (e && e.id != null) { names.set(e.id.toString(), displayName(e)); entities.set(e.id.toString(), e); }
}

function remember(msgs) {
  for (const m of msgs) {
    if (!m) continue;
    rememberEntity(m.sender);
    const ae = m.actionEntities;
    if (Array.isArray(ae)) ae.forEach(rememberEntity);
  }
}

export const nameOf = (id) => names.get(String(id)) || '';

export function peerIdStr(p) {
  if (!p) return '';
  return String(p.userId ?? p.channelId ?? p.chatId ?? '');
}

function inputChannel() {
  return new Api.InputChannel({ channelId: bigInt(info.id), accessHash: bigInt(info.h) });
}

function toInputPeer(s) {
  if (s.t === 'channel') return new Api.InputPeerChannel({ channelId: bigInt(s.id), accessHash: bigInt(s.h) });
  return new Api.InputPeerChat({ chatId: bigInt(s.id) });
}

// Finds the chat by its exact title once and keeps its id on the device.
export async function openChat({ forceSearch = false } = {}) {
  info = forceSearch ? null : store.get('peer');
  // A chat remembered for another title (the chat setting changed) is searched again.
  if (info && info.key !== CHAT_KEY) info = null;
  if (!info) {
    const dialogs = await client.getDialogs({ limit: 500 });
    const d = dialogs.find((x) => (x.title || '').trim().toLowerCase() === CHAT_KEY && x.entity);
    if (!d) return false;
    const e = d.entity;
    info = e.className === 'Channel'
      ? { t: 'channel', id: e.id.toString(), h: e.accessHash.toString() }
      : { t: 'chat', id: e.id.toString() };
    info.key = CHAT_KEY;
    info.title = (d.title || '').trim();
    store.set('peer', info);
  }
  peer = toInputPeer(info);
  return true;
}

export function chatTitle() {
  return (info && info.title) || '';
}

export function isOurPeer(p) {
  if (!p || !info) return false;
  if (info.t === 'channel') return p.className === 'PeerChannel' && p.channelId.toString() === info.id;
  return p.className === 'PeerChat' && p.chatId.toString() === info.id;
}
export const isOurChannelId = (id) => info?.t === 'channel' && String(id) === info.id;
export const isOurChatId = (id) => info?.t === 'chat' && String(id) === info.id;

export async function getHistory({ offsetId = 0, limit = 50 } = {}) {
  const r = await client.getMessages(peer, { limit, offsetId });
  remember(r);
  return [...r];
}

export const isSupergroup = () => info?.t === 'channel';
export const chatId = () => (info ? info.id : '');
export const isChannelId = (id) => entities.get(String(id))?.className === 'Channel';

// Service message texts come from Telegram's own English Android language pack, not from us.
export const SERVICE_KEYS = [
  'ActionAddUser', 'ActionAddUserSelf', 'ActionAddUserSelfMega', 'ActionAddUserSelfYou', 'ActionAddUserYou',
  'ActionYouAddUser', 'ChannelMegaJoined', 'MegaAddedBy', 'ActionInviteUser', 'ActionInviteYou',
  'UserAcceptedToGroupAction', 'RequestToJoinGroupApproved', 'ActionLeftUser', 'ActionYouLeftUser',
  'ActionKickUser', 'ActionKickUserYou', 'ActionYouKickUser', 'ActionPinnedNoText', 'ActionPinnedText',
  'ActionPinnedPhoto', 'ActionPinnedVideo', 'ActionPinnedVoice', 'ActionPinnedSticker', 'ActionPinnedFile',
  'ActionPinnedPoll', 'ActionPinnedQuiz', 'PinnedMessage', 'PreviousPinnedMessage', 'PinnedMessages',
  'TodayAtFormattedWithToday', 'YesterdayAtFormatted', 'formatDateAtTime',
];

// One request per start; the last copy on the device is used when Telegram cannot be reached.
export async function serviceStrings() {
  const cached = store.get('svcStrings', {}) || {};
  try {
    const r = await client.invoke(new Api.langpack.GetStrings({ langPack: 'android', langCode: 'en', keys: SERVICE_KEYS }));
    const out = {};
    for (const x of r) if (x.className === 'LangPackString') out[x.key] = x.value;
    store.set('svcStrings', out);
    return out;
  } catch {
    return cached;
  }
}

// Pinned messages of the chat, newest first.
export async function getPinned() {
  const r = await client.getMessages(peer, { filter: new Api.InputMessagesFilterPinned(), limit: 100 });
  remember(r);
  return [...r].sort((a, b) => b.id - a.id);
}

// Messages newer than offsetId, oldest first.
export async function getNewer({ offsetId, limit = 50 }) {
  const r = await client.getMessages(peer, { limit, offsetId, reverse: true });
  remember(r);
  return [...r];
}

// Titles shown next to names: { userId: rank or '' (admin) / null (owner without a title) }.
export async function getRanks() {
  if (info.t !== 'channel') return {};
  const r = await client.invoke(new Api.channels.GetParticipants({ channel: inputChannel(), filter: new Api.ChannelParticipantsAdmins(), offset: 0, limit: 200, hash: bigInt(0) }));
  r.users?.forEach(rememberEntity);
  const out = {};
  for (const p of r.participants || []) {
    const id = peerIdStr(p.peer) || p.userId?.toString();
    if (!id) continue;
    out[id] = { owner: p.className === 'ChannelParticipantCreator', rank: p.rank || '' };
  }
  return out;
}

// Server-side search in the chat, newest first.
export async function searchMessages(q, { fromId = null, offsetId = 0, limit = 50 } = {}) {
  const opts = { search: q, limit, offsetId };
  if (fromId) opts.fromUser = entities.get(String(fromId)) || bigInt(fromId);
  const r = await client.getMessages(peer, opts);
  remember(r);
  return { total: r.total ?? r.length, list: [...r].filter((m) => m && m.className === 'Message') };
}

// Chat members for the author picker: [{ id, name, username }], found by name when q is given.
export async function searchMembers(q) {
  if (info.t !== 'channel') return [];
  const r = await client.invoke(new Api.channels.GetParticipants({ channel: inputChannel(), filter: new Api.ChannelParticipantsSearch({ q: q || '' }), offset: 0, limit: 100, hash: bigInt(0) }));
  (r.users || []).forEach(rememberEntity);
  return (r.users || []).filter((u) => !u.deleted).map((u) => ({ id: u.id.toString(), name: displayName(u), username: u.username || '' }));
}

export async function getByIds(ids) {
  const r = await client.getMessages(peer, { ids });
  remember(r);
  return [...r].filter((m) => m && m.className !== 'MessageEmpty');
}

export async function getReadState() {
  const r = await client.invoke(new Api.messages.GetPeerDialogs({ peers: [new Api.InputDialogPeer({ peer })] }));
  return { readInboxMaxId: r.dialogs[0]?.readInboxMaxId || 0, readOutboxMaxId: r.dialogs[0]?.readOutboxMaxId || 0 };
}

export async function readHistory(maxId) {
  if (info.t === 'channel') await client.invoke(new Api.channels.ReadHistory({ channel: inputChannel(), maxId }));
  else await client.invoke(new Api.messages.ReadHistory({ peer, maxId }));
}

export async function readMentions() {
  await client.invoke(new Api.messages.ReadMentions({ peer }));
}

export async function readReactions() {
  await client.invoke(new Api.messages.ReadReactions({ peer }));
}

export function reactionKey(r) {
  if (!r) return '';
  if (r.className === 'ReactionEmoji') return 'e:' + r.emoticon;
  if (r.className === 'ReactionCustomEmoji') return 'c:' + r.documentId.toString();
  return 'p';
}

// Reactions summary of a message as plain data: [{ key, count, mine, order }].
export function reactionsOf(m) {
  const res = m?.reactions?.results || [];
  // With only a few reactions Telegram shows who reacted instead of a number.
  const recent = m?.reactions?.recentReactions || [];
  const total = res.reduce((n, r) => n + r.count, 0);
  const showPeers = total <= 3 && recent.length === total;
  return res.map((r) => {
    const key = reactionKey(r.reaction);
    const peers = showPeers ? recent.filter((x) => reactionKey(x.reaction) === key).map((x) => peerIdStr(x.peerId)) : null;
    return { key, count: r.count, mine: r.chosenOrder != null, order: r.chosenOrder ?? 0, peers };
  });
}

// Unread reactions to my message: [{ peer, key }].
export function unreadReactionsOf(reactions) {
  return (reactions?.recentReactions || []).filter((r) => r.unread).map((r) => ({ peer: peerIdStr(r.peerId), key: reactionKey(r.reaction) }));
}

export async function getUnreadReactions() {
  const r = await client.invoke(new Api.messages.GetUnreadReactions({ peer, offsetId: 0, addOffset: 0, limit: 100, maxId: 0, minId: 0 }));
  return r.messages.map((m) => ({ id: m.id, unread: unreadReactionsOf(m.reactions) }));
}

export async function getAvailableReactions() {
  const full = info.t === 'channel'
    ? (await client.invoke(new Api.channels.GetFullChannel({ channel: inputChannel() }))).fullChat
    : (await client.invoke(new Api.messages.GetFullChat({ chatId: bigInt(info.id) }))).fullChat;
  const ar = full.availableReactions;
  if (!ar || ar.className === 'ChatReactionsNone') return { list: [], custom: false };
  if (ar.className === 'ChatReactionsSome') {
    return {
      list: ar.reactions.filter((r) => r.className === 'ReactionEmoji').map((r) => r.emoticon),
      customIds: ar.reactions.filter((r) => r.className === 'ReactionCustomEmoji').map((r) => r.documentId.toString()),
      custom: false,
    };
  }
  return { list: DEFAULT_REACTIONS, custom: !!ar.allowCustom && isPremium() };
}

export async function setReactions(msgId, keys) {
  const reaction = keys.map((k) => (k.startsWith('e:')
    ? new Api.ReactionEmoji({ emoticon: k.slice(2) })
    : new Api.ReactionCustomEmoji({ documentId: bigInt(k.slice(2)) })));
  const res = await client.invoke(new Api.messages.SendReaction({ peer, msgId, reaction, addToRecent: true }));
  const u = (res.updates || []).find((x) => x.className === 'UpdateMessageReactions');
  return u ? u.reactions : null;
}

export async function getReactionsList(msgId) {
  const r = await client.invoke(new Api.messages.GetMessageReactionsList({ peer, id: msgId, limit: 100 }));
  r.users.forEach(rememberEntity);
  r.chats.forEach(rememberEntity);
  return r.reactions.map((x) => ({ key: reactionKey(x.reaction), id: peerIdStr(x.peerId), name: nameOf(peerIdStr(x.peerId)), date: x.date }));
}

function toEntities(list) {
  return list.map((e) => new Api.MessageEntityCustomEmoji({ offset: e.offset, length: e.length, documentId: bigInt(e.docId) }));
}

export async function sendText(text, entities, replyTo) {
  const m = await client.sendMessage(peer, { message: text, formattingEntities: toEntities(entities), replyTo: replyTo || undefined, parseMode: false });
  if (m) remember([m]);
  return m;
}

export async function sendPhoto(bytes, caption, entities, replyTo) {
  const buf = Buffer.from(bytes);
  const m = await client.sendFile(peer, {
    file: new CustomFile('photo.jpg', buf.length, '', buf),
    caption,
    formattingEntities: toEntities(entities),
    replyTo: replyTo || undefined,
    forceDocument: false,
    parseMode: false,
    workers: 1,
  });
  if (m) remember([m]);
  return m;
}

// Downloads go through a small queue so a long chat does not open dozens of transfers at once.
const queue = [];
let active = 0;
function enqueue(fn) {
  return new Promise((resolve, reject) => {
    queue.push({ fn, resolve, reject });
    pump();
  });
}
function pump() {
  while (active < 4 && queue.length) {
    const { fn, resolve, reject } = queue.shift();
    active++;
    fn().then(resolve, reject).finally(() => { active--; pump(); });
  }
}

// The size goes by its type letter: GramJS finds progressive sizes only that way (it returns an empty file for the object).
export const downloadPhoto = (m, size) => enqueue(() => client.downloadMedia(m, { thumb: size }));
export const downloadFull = (m) => enqueue(() => client.downloadMedia(m, {}));
export const downloadDocument = (doc) => enqueue(() => client.downloadMedia(new Api.MessageMediaDocument({ document: doc }), {}));

// Small profile photo as a data URL, or null when there is none. Kept on the device per photo, so each is downloaded once.
const avatars = new Map();
const avFailed = new Map(); // id -> time of the last failed lookup, so a failure is retried later, not on every redraw
const RETRY_MS = 60000;

// Photos already kept on the device, by user: shown at once for people known only from a reaction.
const savedAv = new Map(); // id -> store key of a saved copy
try {
  for (const k of Object.keys(localStorage)) {
    const m = /^bc_(av_(\d+)_\d+)$/.exec(k);
    if (m) savedAv.set(m[2], m[1]);
  }
} catch {}

// A user known only from a reaction: ask for them by id, then through the reactions of that message.
async function lookupUser(id, msgId) {
  try {
    const e = await client.getEntity(bigInt(id));
    rememberEntity(e);
    return true;
  } catch {}
  if (msgId) {
    try {
      const r = await client.invoke(new Api.messages.GetMessageReactionsList({ peer, id: Number(msgId), limit: 100 }));
      r.users.forEach(rememberEntity);
      return entities.has(id);
    } catch {}
  }
  return false;
}

export function avatar(id, msgId) {
  id = String(id);
  if (avatars.has(id)) return avatars.get(id);
  if (Date.now() - (avFailed.get(id) || 0) < RETRY_MS) return Promise.resolve(null);
  const fail = () => { avFailed.set(id, Date.now()); avatars.delete(id); return null; };
  if (!entities.has(id)) {
    const kept = savedAv.has(id) ? store.get(savedAv.get(id)) : null;
    if (kept) {
      const p = Promise.resolve(kept);
      avatars.set(id, p);
      return p;
    }
    const p = enqueue(() => lookupUser(id, msgId)).then((ok) => { avatars.delete(id); return ok ? avatar(id) : fail(); }).catch(fail);
    avatars.set(id, p);
    return p;
  }
  const e = entities.get(id);
  const photoId = e?.photo?.photoId?.toString();
  if (!photoId) return Promise.resolve(null);
  const key = `av_${id}_${photoId}`;
  const saved = store.get(key);
  const p = saved ? Promise.resolve(saved) : enqueue(() => client.downloadProfilePhoto(e, { isBig: false }))
    .then((buf) => {
      if (!buf || !buf.length) return fail();
      const url = 'data:image/jpeg;base64,' + Buffer.from(buf).toString('base64');
      store.set(key, url);
      savedAv.set(id, key);
      return url;
    })
    .catch(fail);
  avatars.set(id, p);
  return p;
}

// The group's own photo, kept on the device like the other avatars.
export async function chatAvatar() {
  if (!info) return null;
  if (!entities.has(info.id)) {
    try { rememberEntity(await enqueue(() => client.getEntity(peer))); } catch { return null; }
  }
  return avatar(info.id);
}

// ---------- shared data (notes, hidden users) in a private channel of the account ----------
// One JSON file in a private channel (DATA_CHANNEL), so every device of the account sees the same data.
const DATA_TITLE = DATA_CHANNEL;
const DATA_FILE = 'air-purifier.json';
let dataPeer = null;
let dataMsgId = 0;

// REQUEST BUDGET EXCEPTION: only on the first run on a device: the dialog list, and creating the channel if it is missing.
async function ensureDataChannel() {
  if (dataPeer) return dataPeer;
  let s = store.get('dataPeer');
  if (!s) {
    const dialogs = await client.getDialogs({ limit: 500 });
    const d = dialogs.find((x) => x.entity?.className === 'Channel' && x.entity.creator && x.entity.broadcast && (x.title || '').trim() === DATA_TITLE);
    let e = d?.entity;
    if (!e) {
      const r = await client.invoke(new Api.channels.CreateChannel({ title: DATA_TITLE, about: '', broadcast: true }));
      e = r.chats[0];
    }
    s = { t: 'channel', id: e.id.toString(), h: e.accessHash.toString() };
    store.set('dataPeer', s);
  }
  dataPeer = toInputPeer(s);
  return dataPeer;
}

const CHANNEL_GONE = ['CHANNEL_INVALID', 'CHANNEL_PRIVATE', 'CHAT_ADMIN_REQUIRED'];
async function withDataChannel(fn) {
  try { return await fn(await ensureDataChannel()); } catch (e) {
    if (!CHANNEL_GONE.includes(e?.errorMessage)) throw e;
    // The stored channel was deleted: find or create it again, once.
    store.set('dataPeer', null);
    dataPeer = null;
    dataMsgId = 0;
    return fn(await ensureDataChannel());
  }
}

const isDataFile = (m) => m?.media?.document?.attributes?.some((a) => a.fileName === DATA_FILE);

// Returns the stored object, or null when nothing is stored yet.
export function readSharedData() {
  return withDataChannel(async (p) => {
    const msgs = await client.getMessages(p, { limit: 20 });
    const m = [...msgs].find(isDataFile);
    if (!m) { dataMsgId = 0; return null; }
    dataMsgId = m.id;
    const buf = await client.downloadMedia(m, {});
    return JSON.parse(new TextDecoder().decode(buf));
  });
}

export function writeSharedData(obj) {
  return withDataChannel(async (p) => {
    const buf = Buffer.from(new TextEncoder().encode(JSON.stringify(obj)));
    const file = () => new CustomFile(DATA_FILE, buf.length, '', buf);
    if (dataMsgId) {
      try { await client.editMessage(p, { message: dataMsgId, file: file(), forceDocument: true }); return; } catch (e) {
        if (e?.errorMessage !== 'MESSAGE_ID_INVALID') throw e;
      }
    }
    const m = await client.sendFile(p, { file: file(), forceDocument: true, workers: 1 });
    dataMsgId = m.id;
  });
}

export const usernameOf = (id) => {
  const e = entities.get(String(id));
  return e?.username || e?.usernames?.find((u) => u.active)?.username || '';
};

// Large profile photo for the profile card, kept in memory for this run.
const bigAvatars = new Map();
export function bigAvatar(id) {
  id = String(id);
  const e = entities.get(id);
  if (!e?.photo?.photoId) return Promise.resolve(null);
  if (!bigAvatars.has(id)) {
    bigAvatars.set(id, enqueue(() => client.downloadProfilePhoto(e, { isBig: true }))
      .then((buf) => (buf && buf.length ? URL.createObjectURL(new Blob([buf], { type: 'image/jpeg' })) : null))
      .catch(() => { bigAvatars.delete(id); return null; }));
  }
  return bigAvatars.get(id);
}

export async function getCustomEmojiDocs(ids) {
  return client.invoke(new Api.messages.GetCustomEmojiDocuments({ documentId: ids.map((i) => bigInt(i)) }));
}

// The user's installed custom emoji packs.
export async function getMyEmojiSets() {
  const r = await client.invoke(new Api.messages.GetEmojiStickers({ hash: bigInt(0) }));
  return (r.sets || []).map((s) => ({ id: s.id, accessHash: s.accessHash, thumbId: s.thumbDocumentId ? s.thumbDocumentId.toString() : null }));
}

export async function getEmojiSetDocs(set) {
  const r = await client.invoke(new Api.messages.GetStickerSet({
    stickerset: new Api.InputStickerSetID({ id: set.id, accessHash: set.accessHash }),
    hash: 0,
  }));
  return r.documents || [];
}

export async function resolveUser(username) {
  const e = await client.getEntity(username);
  rememberEntity(e);
  return { id: e.id.toString(), name: displayName(e) };
}

export function onUpdate(fn) {
  client.addEventHandler(fn);
}
