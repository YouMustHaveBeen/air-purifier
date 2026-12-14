// The only module that talks to Telegram (GramJS over WSS). Everything else gets plain data or GramJS messages from here.
import { TelegramClient, Api, errors } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { CustomFile } from 'telegram/client/uploads';
import { strippedPhotoToJpg } from 'telegram/Utils';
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
    langCode: 'en',
    systemLangCode: 'en',
  });
  client.setLogLevel('none');
  // Every request goes through invoke: a FLOOD_WAIT answer is noted there, so the optional requests wait as long as Telegram says.
  const invoke = client.invoke.bind(client);
  client.invoke = async (...args) => {
    try { return await invoke(...args); } catch (e) { noteFlood(e, args[0]); throw e; }
  };
  // The library reconnects silently; the last warning or error is kept so a failed start can say why.
  for (const level of ['warn', 'error']) client._log[level] = (m) => { lastLog = String(m?.message || m).slice(0, 200); };
}

export let lastLog = '';

// FLOOD_WAIT on loading (history, messages, files, profiles): Telegram asked to wait this long. Downloads, avatars,
// the catch-up and reading the shared file wait until then. GramJS itself waits out short ones (under a minute) and repeats the request.
let floodUntil = 0;
// A wait on looking up a username, searching or sending limits only that request (it can last hours), so loading goes on.
// (messages.Search is not here: it also loads the shared file and the pinned messages.)
const OWN_LIMIT = new Set(['contacts.ResolveUsername', 'channels.GetParticipants', 'messages.SendMessage', 'messages.SendMedia',
  'messages.EditMessage', 'messages.SendReaction', 'messages.ForwardMessages', 'messages.DeleteMessages', 'channels.DeleteMessages',
  'messages.ReadHistory', 'channels.ReadHistory', 'messages.ReadMentions', 'messages.ReadReactions', 'messages.GetMessageReactionsList',
  'messages.GetMessagesReactions']);
function noteFlood(e, request) {
  if (request && OWN_LIMIT.has(request.className)) return;
  // Only FLOOD_WAIT itself: the slow mode of a chat (SlowModeWaitError) is a FloodError too, but it limits only sending there.
  if (e instanceof errors.FloodWaitError && e.seconds) floodUntil = Math.max(floodUntil, Date.now() + e.seconds * 1000 + 1000);
}
// The seconds Telegram asked to wait in a FLOOD_WAIT error, 0 for any other error.
export const floodSeconds = (e) => (e instanceof errors.FloodWaitError ? e.seconds || 0 : 0);
export const floodLeft = () => Math.max(0, floodUntil - Date.now());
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

// Closes the connection for good (destroy also stops the update loop, which would connect again after a plain disconnect).
export async function disconnect() {
  await client?.destroy();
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
  try { await caches.delete(AV_CACHE); } catch {}
}

// The username of a user: the usual one, else the first active one of his collectible usernames (bought on Fragment, sent in another field).
export function handleOf(u) {
  if (!u) return '';
  if (u.username) return u.username;
  const c = (u.usernames || []).find((x) => x && x.active && x.username);
  return c ? c.username : '';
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
export const isKnown = (id) => entities.has(String(id));

// Name colors: the one the person chose in the profile, else Telegram's default for their id.
const BASE_COLORS = ['#cc5049', '#d67722', '#955cdb', '#40a920', '#309eba', '#368ad1', '#c7508b'];
const peerColors = new Map(Object.entries(store.get('peerColors', {}) || {}));
// REQUEST BUDGET EXCEPTION: one request per start to learn the colors of profile name styles; the stored hash makes the answer empty when nothing changed.
export async function loadPeerColors() {
  try {
    const r = await client.invoke(new Api.help.GetPeerColors({ hash: store.get('peerColorsHash', 0) || 0 }));
    if (r.className === 'help.PeerColorsNotModified') return;
    store.set('peerColorsHash', r.hash ?? 0);
    for (const o of r.colors || []) {
      const c = o.colors?.colors?.[0];
      if (o.colorId != null && c != null) peerColors.set(String(o.colorId), '#' + (c & 0xffffff).toString(16).padStart(6, '0'));
    }
    store.set('peerColors', Object.fromEntries(peerColors));
  } catch {}
}
export function colorOf(id) {
  const e = entities.get(String(id));
  if (!e || e.id == null) return '';
  const idx = e.color?.color ?? Number(String(e.id).replace('-', '')) % 7;
  return idx < 7 ? BASE_COLORS[idx] : peerColors.get(String(idx)) || '';
}

// Id of the custom emoji shown next to a person's name, or ''.
export const statusOf = (id) => {
  const s = entities.get(String(id))?.emojiStatus;
  if (!s?.documentId) return '';
  return s.until && s.until < Date.now() / 1000 ? '' : s.documentId.toString();
};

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

// A page of the history as Telegram sends it, without the parsing of getMessages: that one fails on a page that mentions a chat type
// GramJS does not know (a Community), and the rebuild of the most liked posts on /admin reads the whole history.
export async function rawHistory({ offsetId = 0, limit = 100 } = {}) {
  const r = await client.invoke(new Api.messages.GetHistory({ peer, offsetId, offsetDate: 0, addOffset: 0, limit, maxId: 0, minId: 0, hash: bigInt(0) }));
  return r.messages || [];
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
  'PollAddingActionYou', 'PollAddingActionOther', 'PollRemovedActionYou', 'PollRemovedActionOther',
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

// Pinned messages of the chat, newest first: a page of 100 older than offsetId, and how many there are in all.
export async function getPinned(offsetId = 0) {
  const r = await client.getMessages(peer, { filter: new Api.InputMessagesFilterPinned(), limit: 100, offsetId });
  remember(r);
  const list = [...r].filter(Boolean);
  return { list: list.filter((m) => m.className === 'Message').sort((a, b) => b.id - a.id), total: r.total ?? list.length, full: list.length === 100, lastId: list.length ? Math.min(...list.map((m) => m.id)) : 0 };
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

// A person picked as the author of a search who is not known in this session yet (someone who has left the chat and whose messages
// are not loaded): Telegram needs their access hash. It comes with one of their messages (msgId),
// else from their username. Without either the search goes on by id.
export async function knowAuthor(id, username, msgId) {
  if (entities.has(String(id)) || String(id) === info.id) return;
  try { if (msgId) await getByIds([Number(msgId)]); } catch {}
  if (entities.has(String(id)) || !username) return;
  try { rememberEntity(await client.invoke(new Api.contacts.ResolveUsername({ username })).then((r) => r.users?.find((u) => u.id.toString() === String(id)))); } catch {}
}

// Server-side search in the chat, newest first.
export async function searchMessages(q, { fromId = null, offsetId = 0, limit = 50 } = {}) {
  const opts = { search: q, limit, offsetId };
  // Messages sent in the name of the group (an anonymous admin) have the chat itself as the author.
  if (fromId) opts.fromUser = String(fromId) === info.id ? peer : entities.get(String(fromId)) || bigInt(fromId);
  const r = await client.getMessages(peer, opts);
  remember(r);
  const all = [...r].filter(Boolean);
  // rawCount and lastId come from the whole answer (service messages too), so a page that is full is told from one that is the last.
  return { total: r.total ?? r.length, list: all.filter((m) => m.className === 'Message'), rawCount: all.length, lastId: all.length ? all[all.length - 1].id : 0 };
}

// Chat members for the author picker: [{ id, name, username }], found by name when q is given.
export async function searchMembers(q) {
  if (info.t !== 'channel') return [];
  const r = await client.invoke(new Api.channels.GetParticipants({ channel: inputChannel(), filter: new Api.ChannelParticipantsSearch({ q: q || '' }), offset: 0, limit: 100, hash: bigInt(0) }));
  (r.users || []).forEach(rememberEntity);
  return (r.users || []).filter((u) => !u.deleted).map((u) => ({ id: u.id.toString(), name: displayName(u), username: u.username || '' }));
}

// Usernames of the chat members { userId: username } (only those who have one). REQUEST BUDGET EXCEPTION: ceil(members / 200) requests, at most once a day when the Statistics page data is sent.
// The people in the chat now: { usernames: { id: username }, ids: [every member id] }.
export async function chatMembers() {
  if (info.t !== 'channel') return { usernames: {}, ids: [] };
  const out = {};
  const ids = [];
  for (let offset = 0; offset < 20000; offset += 200) {
    const r = await client.invoke(new Api.channels.GetParticipants({ channel: inputChannel(), filter: new Api.ChannelParticipantsRecent(), offset, limit: 200, hash: bigInt(0) }));
    for (const u of r.users || []) {
      if (u.deleted) continue;
      ids.push(u.id.toString());
      const un = handleOf(u);
      if (un) out[u.id.toString()] = un;
    }
    if ((r.participants || []).length < 200) break;
  }
  return { usernames: out, ids };
}

// Who put reactions on a message: the ids of the reactors, one entry per reaction (more than one request only for a message with over 100 reactions).
// The popup list of reactions (getReactionsList) asks only the first page and keeps names; this one is for the Statistics data on /admin.
// `names` gets { id: name } of the people in the answer: Telegram sends them with it, also for people who have left the chat; `usernames` gets their usernames;
// `each` gets [id, reaction] for every reaction (an emoji, or 'c' and the id of a custom emoji).
export async function messageReactors(id, names = {}, usernames = {}, each = []) {
  const out = [];
  let offset;
  for (let i = 0; i < 20; i++) {
    const r = await client.invoke(new Api.messages.GetMessageReactionsList({ peer, id, limit: 100, offset }));
    for (const p of r.reactions || []) {
      const who = peerIdStr(p.peerId);
      if (!who) continue;
      out.push(who);
      const re = p.reaction;
      each.push([who, re?.emoticon || (re?.documentId != null ? 'c' + re.documentId.toString() : '?')]);
    }
    for (const u of r.users || []) {
      if (u?.id == null || u.deleted) continue;
      names[u.id.toString()] = displayName(u).slice(0, 80);
      const un = handleOf(u);
      if (un) usernames[u.id.toString()] = un;
    }
    if (!r.nextOffset) break;
    offset = r.nextOffset;
  }
  return out;
}

// Usernames of people found by one of their messages in the chat ({ userId: messageId }), also of people who have left it: { userId: username }.
// REQUEST BUDGET EXCEPTION: one request per 100 people, once for each person on /admin (see findUsernames in stats.js).
export async function usernamesByMessages(byUser) {
  const items = Object.entries(byUser).map(([userId, msgId]) => new Api.InputUserFromMessage({ peer, msgId: Number(msgId), userId: bigInt(userId) }));
  const out = {};
  for (const u of await client.invoke(new Api.users.GetUsers({ id: items }))) {
    const un = u && u.className === 'User' ? handleOf(u) : '';
    if (un) out[u.id.toString()] = un;
  }
  return out;
}

// GramJS waits out a FLOOD_WAIT shorter than this many seconds by itself and repeats the request. /admin sets 0: it waits on its own and slows down.
export function setFloodSleep(seconds) { client.floodSleepThreshold = seconds; }

// Numeric id of a user by @username, or '' when not found. REQUEST BUDGET EXCEPTION: one request when the Statistics page data is sent.
export async function resolveUserId(username) {
  try {
    const r = await client.invoke(new Api.contacts.ResolveUsername({ username }));
    return (r.users || [])[0]?.id.toString() || '';
  } catch { return ''; }
}

// The plain emoji that custom emoji stand for: { custom emoji id: emoji }, up to 200 per request.
export async function customEmojiAlts(ids) {
  const docs = await client.invoke(new Api.messages.GetCustomEmojiDocuments({ documentId: ids.map((d) => bigInt(d)) }));
  const out = {};
  for (const d of docs || []) {
    const a = (d.attributes || []).find((x) => x.className === 'DocumentAttributeCustomEmoji');
    if (a && d.id) out[d.id.toString()] = a.alt || '';
  }
  return out;
}

// Messages by their ids as Telegram sends them, without the parsing of getMessages (see rawHistory): up to 100 per request.
export async function rawByIds(ids) {
  const id = ids.map((n) => new Api.InputMessageID({ id: n }));
  const r = info.t === 'channel'
    ? await client.invoke(new Api.channels.GetMessages({ channel: inputChannel(), id }))
    : await client.invoke(new Api.messages.GetMessages({ id }));
  return r.messages || [];
}

export async function getByIds(ids) {
  const r = await client.getMessages(peer, { ids });
  remember(r);
  return [...r].filter((m) => m && m.className !== 'MessageEmpty');
}

export async function getReadState() {
  const r = await client.invoke(new Api.messages.GetPeerDialogs({ peers: [new Api.InputDialogPeer({ peer })] }));
  const d = r.dialogs[0];
  return { readInboxMaxId: d?.readInboxMaxId || 0, readOutboxMaxId: d?.readOutboxMaxId || 0, topMessage: d?.topMessage || 0 };
}

// A new message as it came in an update, when it can be shown as is: a plain message (not forwarded, not via a bot)
// whose author is already known here. Otherwise null, and the message is asked for by id (that answer brings the names).
export function fromUpdate(m) {
  if (m?.className !== 'Message' || m.fwdFrom || m.viaBotId) return null;
  const from = peerIdStr(m.fromId);
  if (from && !names.has(from)) return null;
  return m;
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

// REQUEST BUDGET EXCEPTION: fresh reactions of the messages on screen, one request for up to 100 of them, after the feed stops scrolling.
// Returns [{ id, reactions }].
export async function messagesReactions(ids) {
  const r = await client.invoke(new Api.messages.GetMessagesReactions({ peer, id: ids.slice(0, 100) }));
  return (r.updates || []).filter((u) => u.className === 'UpdateMessageReactions').map((u) => ({ id: u.msgId, reactions: u.reactions }));
}

export async function getReactionsList(msgId) {
  const r = await client.invoke(new Api.messages.GetMessageReactionsList({ peer, id: msgId, limit: 100 }));
  r.users.forEach(rememberEntity);
  r.chats.forEach(rememberEntity);
  return r.reactions.map((x) => ({ key: reactionKey(x.reaction), id: peerIdStr(x.peerId), name: nameOf(peerIdStr(x.peerId)), date: x.date }));
}

// Custom emoji come from the composer as { offset, length, docId }; entities kept from an edited message are already Telegram objects.
function toEntities(list) {
  return list.map((e) => e.className ? e : new Api.MessageEntityCustomEmoji({ offset: e.offset, length: e.length, documentId: bigInt(e.docId) }));
}

// REQUEST BUDGET: a reply with a quote is the same one message request as a plain reply, the quote travels inside it.
export async function sendText(text, entities, replyTo, quote) {
  if (replyTo && quote?.text) {
    const request = new Api.messages.SendMessage({
      peer,
      message: text,
      entities: toEntities(entities),
      replyTo: new Api.InputReplyToMessage({ replyToMsgId: replyTo, quoteText: quote.text, quoteOffset: quote.offset }),
    });
    const result = await client.invoke(request);
    const sent = client._getResponseMessage(request, result, peer);
    if (sent) remember([sent]);
    return sent;
  }
  const m = await client.sendMessage(peer, { message: text, formattingEntities: toEntities(entities), replyTo: replyTo || undefined, parseMode: false });
  if (m) remember([m]);
  return m;
}

// Changes the text (or the caption of a photo) of one of our own messages.
export async function editText(msgId, text, entities) {
  const m = await client.editMessage(peer, { message: msgId, text, formattingEntities: toEntities(entities), parseMode: false });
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
let pumpTimer = null;
function pump() {
  const wait = floodLeft();
  if (wait) {
    if (!pumpTimer) pumpTimer = setTimeout(() => { pumpTimer = null; pump(); }, wait);
    return;
  }
  while (active < 4 && queue.length) {
    const { fn, resolve, reject } = queue.shift();
    active++;
    // Downloads go to Telegram past invoke, so their FLOOD_WAIT is noted here.
    fn().then(resolve, (e) => { noteFlood(e); reject(e); }).finally(() => { active--; pump(); });
  }
}

// The tiny preview that comes inside a message (PhotoStrippedSize) as JPEG bytes, without a request.
export const strippedJpg = (bytes) => strippedPhotoToJpg(bytes);

// A FILE_REFERENCE_* answer: the message is asked again, its media replaces the old one and the file is downloaded once more.
// Messages asked within 50 ms go in one request (up to 100 per request); a message asked in the last minute is not asked again.
// An error without an answer from Telegram (the connection): the connection to the file's data center is closed, at most once per
// data center in 10 seconds, its unfinished requests end with an error, and each file is downloaded once more over a new one.
const refetched = new Map(); // message id -> promise of the fresh message (or null)
let refetchList = [];
let refetchTimer = null;
function freshMessage(id) {
  if (refetched.has(id)) return refetched.get(id);
  const p = new Promise((resolve, reject) => {
    refetchList.push({ id, resolve, reject });
    if (!refetchTimer) refetchTimer = setTimeout(flushRefetch, 50);
  });
  refetched.set(id, p);
  setTimeout(() => refetched.delete(id), 60000);
  return p;
}
async function flushRefetch() {
  refetchTimer = null;
  const all = refetchList;
  refetchList = [];
  for (let i = 0; i < all.length; i += 100) {
    const part = all.slice(i, i + 100);
    try {
      const got = await enqueue(() => getByIds(part.map((x) => x.id)));
      const byId = new Map(got.map((m) => [m.id, m]));
      part.forEach((x) => x.resolve(byId.get(x.id) || null));
    } catch (e) {
      part.forEach((x) => x.reject(e));
    }
  }
}
const dcResets = new Map(); // data center -> { at, done }
function resetDc(dcId) {
  const r = dcResets.get(dcId);
  if (r && Date.now() - r.at < 10000) return r.done;
  const done = (async () => {
    const sender = await client._exportedSenderPromises.get(dcId)?.catch(() => null);
    await client._cleanupExportedSender(dcId).catch(() => {});
    if (!sender) return;
    // Do not remove: GramJS leaves the requests of a closed connection waiting forever, and they hold the download queue.
    const states = new Set([...sender._pendingState.values(), ...sender._sendQueue._queue, ...sender._sendQueue._pendingStates]);
    sender._pendingState.clear();
    sender._sendQueue.clear();
    for (const st of states) {
      st?.promise?.catch(() => {});
      st?.reject?.(new Error('Connection closed'));
    }
  })();
  dcResets.set(dcId, { at: Date.now(), done });
  return done;
}
const dcOf = (media) => media?.photo?.dcId || media?.document?.dcId;
async function download(make, m) {
  try {
    return await enqueue(make);
  } catch (e) {
    const msg = e?.errorMessage || '';
    if (/^FILE_REFERENCE_/.test(msg) && m?.id) {
      console.warn(`Download of message ${m.id} failed (${msg}), asking the message again:`, e);
      const fresh = await freshMessage(m.id);
      if (!fresh?.media) throw e;
      m.media = fresh.media;
      return enqueue(make);
    }
    const dcId = dcOf(m?.media);
    if (msg || !dcId) throw e;
    console.warn(`Download from data center ${dcId} failed, trying again over a new connection:`, e);
    await resetDc(dcId);
    return enqueue(make);
  }
}

// The size goes by its type letter: GramJS finds progressive sizes only that way (it returns an empty file for the object).
export const downloadPhoto = (m, size) => download(() => client.downloadMedia(m, { thumb: size }), m);
export const downloadFull = (m) => download(() => client.downloadMedia(m, {}), m);
export const downloadDocument = (doc) => download(() => client.downloadMedia(new Api.MessageMediaDocument({ document: doc }), {}), { media: { document: doc } });

// Small profile photo as a data URL, or null when there is none. Kept on the device per photo, so each is downloaded once.
const avatars = new Map();
const avFailed = new Map(); // id -> time of the last failed lookup, so a failure is retried later, not on every redraw
const RETRY_MS = 60000;

// The photos are kept in the browser's file cache, not in localStorage: its few megabytes hold the session and the settings.
// At most AV_MAX people; above that the photos of those shown longest ago are dropped (downloaded again when needed).
const AV_CACHE = 'air-purifier-avatars';
const AV_MAX = 400;
const avIndex = new Map(Object.entries(store.get('avIndex', {}) || {})); // id -> [photo id, time last shown]
let avIndexTimer = null;
const saveAvIndex = () => {
  clearTimeout(avIndexTimer);
  avIndexTimer = setTimeout(() => store.set('avIndex', Object.fromEntries(avIndex)), 2000);
};
const avUrl = (id, photoId) => `/avatar-cache/${id}/${photoId}`;
// Photos that were kept in localStorage before are dropped once: they are downloaded again into the file cache.
try { for (const k of Object.keys(localStorage)) if (/^bc_av_\d+_-?\d+$/.test(k)) localStorage.removeItem(k); } catch {}

const toDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

async function avRead(id, photoId) {
  try {
    const res = await (await caches.open(AV_CACHE)).match(avUrl(id, photoId));
    if (!res) return null;
    avIndex.set(id, [photoId, Date.now()]);
    saveAvIndex();
    return await toDataUrl(await res.blob());
  } catch { return null; }
}

async function avWrite(id, photoId, buf) {
  try {
    const c = await caches.open(AV_CACHE);
    const old = avIndex.get(id);
    if (old && old[0] !== photoId) await c.delete(avUrl(id, old[0]));
    await c.put(avUrl(id, photoId), new Response(new Blob([buf], { type: 'image/jpeg' })));
    avIndex.set(id, [photoId, Date.now()]);
    if (avIndex.size > AV_MAX) {
      const oldest = [...avIndex].sort((a, b) => a[1][1] - b[1][1]).slice(0, avIndex.size - AV_MAX);
      for (const [k, [p]] of oldest) { avIndex.delete(k); await c.delete(avUrl(k, p)); }
    }
    // A new photo is listed at once (a phone may close the app within seconds); only the time last shown is saved later.
    store.set('avIndex', Object.fromEntries(avIndex));
  } catch {}
}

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
    // A photo kept on the device is shown at once for people known only from a reaction.
    const kept = avIndex.get(id);
    const p = (kept ? avRead(id, kept[0]) : Promise.resolve(null)).then((url) => url
      || enqueue(() => lookupUser(id, msgId)).then((ok) => { avatars.delete(id); return ok ? avatar(id) : fail(); }))
      .catch(fail);
    avatars.set(id, p);
    return p;
  }
  const e = entities.get(id);
  const photoId = e?.photo?.photoId?.toString();
  if (!photoId) return Promise.resolve(null);
  const p = (avIndex.get(id)?.[0] === photoId ? avRead(id, photoId) : Promise.resolve(null))
    .then((url) => url || enqueue(() => client.downloadProfilePhoto(e, { isBig: false })).then((buf) => {
      if (!buf || !buf.length) return fail();
      avWrite(id, photoId, buf);
      return 'data:image/jpeg;base64,' + Buffer.from(buf).toString('base64');
    }))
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
    fileMsgIds.clear();
    return fn(await ensureDataChannel());
  }
}

const isDataFile = (m, name) => m?.media?.document?.attributes?.some((a) => a.fileName === name);

// Returns the stored object, or null when nothing is stored yet.
export const readSharedData = () => readDataFile(DATA_FILE);
export const writeSharedData = (obj) => writeDataFile(DATA_FILE, obj);

// Other files of the same channel; each file keeps its own message number.
const fileMsgIds = new Map();
const fileCopies = new Map(); // name -> { id, edit, text }: the last downloaded copy, so an unchanged file is not downloaded again
export function readDataFile(name) {
  return withDataChannel(async (p) => {
    // Searched by the file name, so it is found however many files came after it; the newest files are the fallback.
    let m = [...await client.getMessages(p, { search: name, filter: new Api.InputMessagesFilterDocument(), limit: 20 })].find((x) => isDataFile(x, name));
    if (!m) m = [...await client.getMessages(p, { filter: new Api.InputMessagesFilterDocument(), limit: 50 })].find((x) => isDataFile(x, name));
    if (!m) { fileMsgIds.set(name, 0); return null; }
    fileMsgIds.set(name, m.id);
    const edit = m.editDate || m.date;
    const copy = fileCopies.get(name);
    if (copy && copy.id === m.id && copy.edit === edit) return JSON.parse(copy.text);
    // The download goes past invoke: its FLOOD_WAIT is noted here.
    const buf = await client.downloadMedia(m, {}).catch((e) => { noteFlood(e); throw e; });
    const text = new TextDecoder().decode(buf);
    fileCopies.set(name, { id: m.id, edit, text });
    return JSON.parse(text);
  });
}

export function writeDataFile(name, obj) {
  return withDataChannel(async (p) => {
    const buf = Buffer.from(new TextEncoder().encode(JSON.stringify(obj)));
    const file = () => new CustomFile(name, buf.length, '', buf);
    const id = fileMsgIds.get(name);
    fileCopies.delete(name);
    if (id) {
      try { await client.editMessage(p, { message: id, file: file(), forceDocument: true }); return; } catch (e) {
        if (e?.errorMessage !== 'MESSAGE_ID_INVALID') throw e;
      }
    }
    const m = await client.sendFile(p, { file: file(), forceDocument: true, workers: 1 });
    fileMsgIds.set(name, m.id);
  });
}

// ---------- links ----------

const chatUsername = () => {
  const e = entities.get(String(info?.id));
  return e?.username || e?.usernames?.find((u) => u.active)?.username || '';
};

// Link to a message of this chat, the same one Telegram gives for "Copy Message Link".
export function messageLink(id) {
  const u = chatUsername();
  return u ? `https://t.me/${u}/${id}` : `https://t.me/c/${info.id}/${id}`;
}

// Message number when a link points into this chat, otherwise 0.
export function chatMessageOf(url) {
  let m = /^https?:\/\/t\.me\/c\/(\d+)\/(?:\d+\/)?(\d+)/i.exec(url);
  if (m) return m[1] === info?.id ? Number(m[2]) : 0;
  m = /^https?:\/\/t\.me\/([A-Za-z0-9_]{4,})\/(?:\d+\/)?(\d+)\/?(?:[?#].*)?$/i.exec(url);
  const u = chatUsername();
  return m && u && m[1].toLowerCase() === u.toLowerCase() ? Number(m[2]) : 0;
}

// The tg:// address for a t.me link, so that it opens in the Telegram app; null for any other link.
export function appLink(url) {
  let m = /^https?:\/\/t\.me\/c\/(\d+)\/(?:\d+\/)?(\d+)/i.exec(url);
  if (m) return `tg://privatepost?channel=${m[1]}&post=${m[2]}`;
  m = /^https?:\/\/t\.me\/(?:\+|joinchat\/)([\w-]+)/i.exec(url);
  if (m) return `tg://join?invite=${m[1]}`;
  m = /^https?:\/\/t\.me\/addstickers\/([\w]+)/i.exec(url);
  if (m) return `tg://addstickers?set=${m[1]}`;
  m = /^https?:\/\/t\.me\/([A-Za-z0-9_]{4,})\/(\d+)/i.exec(url);
  if (m) return `tg://resolve?domain=${m[1]}&post=${m[2]}`;
  m = /^https?:\/\/t\.me\/([A-Za-z0-9_]{4,})\/?(?:[?#].*)?$/i.exec(url);
  if (m) return `tg://resolve?domain=${m[1]}`;
  return null;
}

// Forwards messages of this chat to the private channel (DATA_CHANNEL).
export async function saveMessages(ids) {
  await withDataChannel((p) => client.forwardMessages(p, { messages: ids, fromPeer: peer }));
}

export async function deleteMessages(ids) {
  await client.deleteMessages(peer, ids, { revoke: true });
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

// The user's recent reactions (up to 20), the same list Telegram shows first in its own emoji panel.
export async function getRecentReactions() {
  const r = await client.invoke(new Api.messages.GetRecentReactions({ limit: 20, hash: bigInt(0) }));
  return (r.reactions || []).map((x) => (x.className === 'ReactionEmoji' ? { e: x.emoticon } : x.className === 'ReactionCustomEmoji' ? { c: x.documentId.toString() } : null)).filter(Boolean);
}

// Telegram's English emoji keywords: keyword -> emoji list (for the search in the emoji panel). Loaded once.
let keywordsPromise = null;
export function getEmojiKeywords() {
  if (!keywordsPromise) {
    keywordsPromise = client.invoke(new Api.messages.GetEmojiKeywords({ langCode: 'en' })).then((r) => {
      const map = new Map();
      for (const k of r.keywords || []) if (k.className === 'EmojiKeyword') map.set(k.keyword.toLowerCase(), k.emoticons);
      return map;
    }).catch(() => { keywordsPromise = null; return new Map(); });
  }
  return keywordsPromise;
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
