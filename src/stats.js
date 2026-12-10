// Statistics data of the chat for the Statistics page the worker serves to the chat members. All of it is made on the owner's page /admin (admin.js), never in the app.
// stats.json of the private channel: counted messages per day and member.
// Shape: { v: 1, to: 'YYYY-MM-DD' (last whole day in the file), members: { id: name }, days: { 'YYYY-MM-DD': { t: all messages, m: { id: [messages, replies to them from others] } } } }.
// reactions.json of the private channel: who reacted to whose messages (see reactions.js).
// Both are made once from a Telegram export and imported on /admin (they hold chat data, so they are not part of the repository).
// Every run of /admin loads the chat history back to the first day it needs, adds the whole days to stats.json, updates the reactions of the last week
// and then reads, one message at a time, the reactors that Telegram did not name yet.
import * as tg from './telegram.js';
import * as F from './filter.js';
import { T } from './texts.js';
import { store } from './store.js';
import * as R from './reactions.js';

const FILE = 'stats.json';
const RFILE = 'reactions.json';
const $ = (s) => document.querySelector(s);
const DAY = 86400000;
const WEEK = 7;
const SAVE_EVERY = 10 * 60000; // the reactions file is written to the channel at most this often while reading reactors
const PUSH_EVERY = 60 * 60000; // the tops are sent to the worker at most this often while reading reactors
const GAP_MIN = 1000;
const GAP_MAX = 64000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dayKey = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const parseDay = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
const nextDay = (k) => dayKey(parseDay(k) + DAY + 3600000);
const valid = (d) => d && typeof d.to === 'string' && d.days && typeof d.days === 'object' && d.members && typeof d.members === 'object';

// The page's client does not wait out a FLOOD_WAIT by itself (see admin.js): a request that got one waits as long as Telegram says and is sent again.
async function patient(fn) {
  for (;;) {
    try { return await fn(); } catch (e) {
      const wait = tg.floodSeconds(e);
      if (!wait) throw e;
      await sleep(wait * 1000 + 1000);
    }
  }
}

// The chat history back to the start of a day: { 'YYYY-MM-DD' of each message, messages by id }.
// REQUEST BUDGET EXCEPTION: pages of 100, back to the first day that stats.json, reactions.json or the last week need (about 20 pages for a week of this chat), once per run.
async function loadHistory(fromDay) {
  const byId = new Map();
  const ts = parseDay(fromDay) / 1000;
  let offsetId = 0;
  for (;;) {
    const page = await patient(() => tg.getHistory({ offsetId, limit: 100 }));
    for (const m of page) if (m && m.className !== 'MessageEmpty') byId.set(m.id, m);
    const last = page[page.length - 1];
    if (page.length < 100 || !last || last.date < ts) break;
    offsetId = last.id;
  }
  return byId;
}

const authorOf = (m) => (m.out ? tg.myId() : F.senderOf(m)) || tg.chatId();

// Counts the loaded messages of the days after `from`: { 'YYYY-MM-DD': { t, m: { id: [messages, replies] } } }.
function countDays(byId, from) {
  const out = {};
  for (const m of byId.values()) {
    if (m.className !== 'Message') continue;
    const k = dayKey(m.date * 1000);
    if (k <= from) continue;
    const D = out[k] || (out[k] = { t: 0, m: {} });
    const a = authorOf(m);
    D.t++;
    (D.m[a] || (D.m[a] = [0, 0]))[0]++;
    const pid = F.parentId(m);
    const parent = pid && byId.get(pid);
    if (parent && parent.className === 'Message') {
      const pa = authorOf(parent);
      if (pa !== a) (D.m[pa] || (D.m[pa] = [0, 0]))[1]++;
    }
  }
  return out;
}

// Channels whose posts are forwarded into the chat automatically (the linked channel): the Statistics page keeps them out of the tops, and their likes are not common likes.
function channelAuthors(byId) {
  const out = new Set();
  for (const m of byId.values()) if (F.asChannel(m, tg.chatId())) out.add(String(m.fromId.channelId));
  return [...out];
}

// The chat members now (usernames for the links on the page, ids for «only those in the chat now»; the chat itself, that is the admin, is always one):
// read from Telegram once a day, otherwise the saved ones are sent.
async function members() {
  const at = store.get('statsMembersAt', 0);
  if (Date.now() - at > DAY || !store.get('statsMembers')) {
    try { const m = await patient(() => tg.chatMembers()); m.ids.push(tg.chatId()); store.set('statsMembers', m); store.set('statsMembersAt', Date.now()); } catch {}
  }
  return store.get('statsMembers', null) || { usernames: {}, ids: [] };
}

// The file may list people who see the posts of the chat itself (the admin posts) as their own on the page: aliases { username: author id }.
async function pushStats(data, byId) {
  const alias = {};
  let now;
  for (const [username, author] of Object.entries(data.aliases || {})) {
    const id = await patient(() => tg.resolveUserId(username));
    if (id) alias[id] = author;
  }
  const r = await fetch('/api/stats-push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: { ...data, alias, usernames: (now = await members()).usernames, inChat: now.ids, channels: [...new Set([...(Array.isArray(data.channels) ? data.channels.map(String) : []), ...channelAuthors(byId)])], hidden: (store.get('hidden', []) || []).map((h) => h.id).filter(Boolean) } }) });
  if (!r.ok) throw new Error(`push ${r.status}`);
}

// The whole days after the file's last day are added (today is not counted until it has ended). The file is read again right before writing.
async function syncDays(byId) {
  let data = await patient(() => tg.readDataFile(FILE));
  if (!valid(data)) return;
  const counted = countDays(byId, data.to);
  for (const D of Object.values(counted)) for (const id of Object.keys(D.m)) if (!data.members[id]) data.members[id] = tg.nameOf(id) || id;
  const whole = Object.keys(counted).filter((k) => k < dayKey(Date.now())).sort();
  if (whole.length) {
    const remote = (await patient(() => tg.readDataFile(FILE))) || data;
    if (valid(remote)) {
      for (const k of whole) if (!remote.days[k]) remote.days[k] = counted[k];
      for (const [id, name] of Object.entries(data.members)) if (!remote.members[id]) remote.members[id] = name;
      if (whole[whole.length - 1] > remote.to) remote.to = whole[whole.length - 1];
      await patient(() => tg.writeDataFile(FILE, remote));
      data = remote;
    }
  }
  await pushStats(data, byId);
}

// ----- Reactions -----

async function pushTops(file) {
  const t = R.tops(file);
  const r = await fetch('/api/stats-reactions-push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: { chat: file.chat, lm: t.lm, ml: t.ml, co: t.co, liked: t.liked, names: t.names, posts: file.posts } }) });
  if (!r.ok) throw new Error(`reactions push ${r.status}`);
}

// The kind of media of a loaded message (see MEDIA in reactions.js).
function mediaKind(m) {
  const md = m.media;
  if (md?.className === 'MessageMediaPhoto') return 'photo';
  if (md?.className === 'MessageMediaPoll') return 'poll';
  const d = md?.className === 'MessageMediaDocument' && md.document;
  if (!d) return '';
  const has = (name) => d.attributes?.find((a) => a.className === name);
  if (has('DocumentAttributeSticker')) return 'sticker';
  if (has('DocumentAttributeAnimated')) return 'gif';
  const video = has('DocumentAttributeVideo');
  if (video) return video.roundMessage ? 'round' : 'video';
  const audio = has('DocumentAttributeAudio');
  if (audio) return audio.voice ? 'voice' : 'audio';
  return 'file';
}

// The messages after the file's last final day: their reactions as the message shows them. Telegram names up to three reactors per reaction there;
// a message whose reactors are not all named waits for its full list, unless it was already counted with the same number of reactions.
// Messages of the last week stay open (they may still get reactions); older ones become final.
function addLoaded(file, byId) {
  const weekAgo = dayKey(Date.now() - WEEK * DAY);
  for (const a of channelAuthors(byId)) if (!file.skip.includes(a)) file.skip.push(a);
  for (const m of byId.values()) {
    if (m.className !== 'Message') continue;
    const k = dayKey(m.date * 1000);
    if (k <= file.to) continue;
    const author = authorOf(m);
    const total = (m.reactions?.results || []).reduce((n, r) => n + r.count, 0);
    const known = (m.reactions?.recentReactions || []).map((p) => tg.peerIdStr(p.peerId)).filter(Boolean);
    const keep = k > weekAgo;
    const old = file.open[m.id];
    if (old && old[4] === total) continue;
    if (!total && !old) continue;
    R.addMessage(file, m.id, k, author, total ? known : [], total > known.length ? total - known.length : 0, total, keep);
    R.addPost(file, author, m.id, k, total, R.postText(m.message, mediaKind(m)));
  }
  R.close(file, dayKey(Date.now() - (WEEK + 1) * DAY));
}

// Reads the full list of reactors of the open messages whose reactors are not all named, the newest first: one request per message.
// At first one a second; after a FLOOD_WAIT (waited out as long as Telegram says) the interval doubles, up to 64 seconds, and after 100 requests in a row without one it halves again.
// The file is written to the channel every 10 minutes and the tops are sent every hour, both again at the end.
// REQUEST BUDGET EXCEPTION: one request per such message (about 60 thousand once after the export, then a few a day), only on /admin.
async function readReactors(file, show) {
  let gap = GAP_MIN;
  let fine = 0;
  let saved = Date.now();
  let pushed = Date.now();
  let changed = false;
  const ids = R.unknownIds(file);
  const weekAgo = dayKey(Date.now() - WEEK * DAY);
  for (let i = 0; i < ids.length; i++) {
    show(ids.length - i, gap);
    await sleep(gap);
    const id = ids[i];
    try {
      R.settle(file, id, await tg.messageReactors(id, (file.names ||= {})), file.open[id]?.[0] > weekAgo);
      changed = true;
      if (++fine >= 100 && gap > GAP_MIN) { gap /= 2; fine = 0; }
    } catch (e) {
      const wait = tg.floodSeconds(e);
      if (wait) {
        await sleep(wait * 1000 + 1000);
        gap = Math.min(GAP_MAX, gap * 2);
        fine = 0;
        i--;
        continue;
      }
      // A deleted message has no reactions any more.
      if (!/ID_INVALID/.test(e?.errorMessage || '')) throw e;
      R.settle(file, id, [], false);
      changed = true;
    }
    if (Date.now() - saved > SAVE_EVERY) { await patient(() => tg.writeDataFile(RFILE, file)); saved = Date.now(); }
    if (Date.now() - pushed > PUSH_EVERY) { await pushTops(file); pushed = Date.now(); }
  }
  show(0, gap);
  return changed;
}

async function syncReactions(byId, show) {
  const file = await patient(() => tg.readDataFile(RFILE));
  if (!R.valid(file)) return;
  addLoaded(file, byId);
  await patient(() => tg.writeDataFile(RFILE, file));
  await pushTops(file);
  if (await readReactors(file, show)) {
    await patient(() => tg.writeDataFile(RFILE, file));
    await pushTops(file);
  }
}

// One run of /admin: the history back to the first day any of the data needs, then the days, then the reactions.
export async function run(show) {
  const stats = await patient(() => tg.readDataFile(FILE));
  const reactions = await patient(() => tg.readDataFile(RFILE));
  const days = [dayKey(Date.now() - WEEK * DAY)];
  if (valid(stats)) days.push(nextDay(stats.to));
  if (R.valid(reactions)) days.push(nextDay(reactions.to));
  const byId = await loadHistory(days.sort()[0]);
  await syncDays(byId);
  await syncReactions(byId, show);
}

// A file made from the export of the chat (stats.json or reactions.json) replaces the one in the channel; the page then runs again.
// `ready` connects a finished /admin to Telegram again before the file is written.
export function wireImport(again, ready, failed) {
  $('#stats-import').textContent = T.statsImport;
  $('#stats-import').addEventListener('click', () => $('#stats-file').click());
  $('#stats-file').addEventListener('change', async () => {
    const input = $('#stats-file');
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      await ready();
      const d = JSON.parse(await file.text());
      const reactions = R.valid(d);
      if (!reactions && !valid(d)) throw new Error('shape');
      await patient(() => tg.writeDataFile(reactions ? RFILE : FILE, d));
      $('#stats-info').textContent = '✓';
      again();
    } catch {
      $('#stats-info').textContent = T.badFile;
      failed();
    }
  });
}
