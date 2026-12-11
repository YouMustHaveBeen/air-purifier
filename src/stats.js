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
import * as Rec from './recs.js';

const FILE = 'stats.json';
const RFILE = 'reactions.json';
const RECFILE = 'recs.json';
const $ = (s) => document.querySelector(s);
const DAY = 86400000;
const WEEK = 7;
const SAVE_EVERY = 10 * 60000; // the reactions file is written to the channel at most this often while reading reactors
const PUSH_EVERY = 60 * 60000; // the tops are sent to the worker at most this often while reading reactors
const GAP_MIN = 500; // the pause between requests of a long read; doubled on every FLOOD_WAIT up to GAP_MAX, halved after 100 calm requests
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

// Usernames of the authors of the loaded messages (Telegram sends the author with the message): so people who have left the chat get theirs too
// (the worker keeps the ones it got before).
function seenUsernames(byId) {
  const out = {};
  for (const m of byId.values()) { const u = m.sender; if (u?.className === 'User' && u.username) out[u.id.toString()] = u.username; }
  return out;
}

// The file may list people who see the posts of the chat itself (the admin posts) as their own on the page: aliases { username: author id }.
async function pushStats(data, byId) {
  const alias = {};
  let now;
  for (const [username, author] of Object.entries(data.aliases || {})) {
    const id = await patient(() => tg.resolveUserId(username));
    if (id) alias[id] = author;
  }
  const r = await fetch('/api/stats-push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: { ...data, alias, usernames: { ...seenUsernames(byId), ...(now = await members()).usernames }, inChat: now.ids, channels: [...new Set([...(Array.isArray(data.channels) ? data.channels.map(String) : []), ...channelAuthors(byId)])], hidden: (store.get('hidden', []) || []).map((h) => h.id).filter(Boolean) } }) });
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

// A freshly imported file (fresh) sends nothing until all its reactors are read: till then the worker keeps the old tops, so tops 4-6 stay as they were.
// The weighted tops (7-9) go in a request of their own (the two together could pass the worker's 20 MB).
async function pushTops(file) {
  if (file.fresh && R.unknownIds(file).length) return;
  delete file.fresh;
  const t = R.tops(file);
  if (t.w) {
    const rw = await fetch('/api/stats-reactions-push-w', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: t.w }) });
    if (!rw.ok) throw new Error(`reactions push w ${rw.status}`);
  }
  const r = await fetch('/api/stats-reactions-push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: { chat: file.chat, lm: t.lm, ml: t.ml, co: t.co, liked: t.liked, names: t.names, posts: file.posts, plain: file.plain || {}, happy: file.happy || {}, happyPlain: file.happyPlain || {} } }) });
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
    const kind = mediaKind(m);
    R.addPost(file, author, m.id, k, total, R.postText(m.message, kind), kind, R.moodOf(m.reactions?.results));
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
  const clock = timer();
  clock.tick();
  for (let i = 0; i < ids.length; i++) {
    show(ids.length - i, gap, clock.left(ids.length - i));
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
    clock.tick();
    if (Date.now() - saved > SAVE_EVERY) { await patient(() => tg.writeDataFile(RFILE, file)); saved = Date.now(); }
    if (Date.now() - pushed > PUSH_EVERY) { await pushTops(file); pushed = Date.now(); }
  }
  show(0, gap, 0);
  return changed;
}

// How long the rest of a long read of /admin takes: the requests left times the average time of the last 50 requests (their pauses and FLOOD_WAITs included).
// left(n) gives milliseconds, or null before two requests are done. reset() starts anew for the next kind of request.
function timer() {
  let t = [];
  return {
    tick() { t.push(Date.now()); if (t.length > 51) t.shift(); },
    left: (n) => (t.length < 2 ? null : (n * (t[t.length - 1] - t[0])) / (t.length - 1)),
    reset() { t = []; },
  };
}

// Long reads of /admin are paced like the reading of reactors: half a second apart, doubling on every FLOOD_WAIT (waited out as Telegram says)
// up to 64 seconds, halving after 100 requests without one. call() gives the answer, or null after a FLOOD_WAIT (the same request is then made again).
// call.left and call.reset are its timer (see timer).
function pacer() {
  let gap = GAP_MIN;
  let fine = 0;
  const clock = timer();
  const call = async (fn) => {
    await sleep(gap);
    try {
      const r = await fn();
      if (++fine >= 100 && gap > GAP_MIN) { gap /= 2; fine = 0; }
      clock.tick();
      return r;
    } catch (e) {
      const wait = tg.floodSeconds(e);
      if (!wait) throw e;
      await sleep(wait * 1000 + 1000);
      gap = Math.min(GAP_MAX, gap * 2);
      fine = 0;
      return null;
    }
  };
  call.left = clock.left;
  call.reset = clock.reset;
  return call;
}

// The most liked posts made again from the whole history of the chat, once for a file whose posts do not know the kind of their media yet
// (made before `plain` existed), or whose posts were left out by the earlier rule of sad reactions (sadV, or a number in the mood field):
// the history is read page by page, a page is counted and dropped. The reactors are not touched.
// The place reached (rebuildAt, rebuildSeen) is written with the file every 10 minutes, so a reloaded page goes on from there.
// REQUEST BUDGET EXCEPTION: one request per 100 messages of the whole chat, once, only on /admin.
async function rebuildPosts(file, step, call, save) {
  if (file.postsV === 2 || file.postsV === 3) return;
  if (!('rebuildAt' in file)) {
    file.posts = {};
    file.plain = {};
    file.happy = {};
    file.happyPlain = {};
    file.rebuildAt = 0;
    file.rebuildSeen = 0;
  }
  call.reset();
  for (;;) {
    // The history is read from the newest message back; ids of the chat go up one by one, so about rebuildAt messages are left.
    step(file.rebuildSeen, file.rebuildAt ? call.left(Math.ceil(file.rebuildAt / 100)) : null);
    const page = await call(() => tg.rawHistory({ offsetId: file.rebuildAt, limit: 100 }));
    if (!page) continue;
    for (const m of page) {
      if (!m || m.className !== 'Message') continue;
      const total = (m.reactions?.results || []).reduce((n, r) => n + r.count, 0);
      if (!total) continue;
      const kind = mediaKind(m);
      R.addPost(file, authorOf(m), m.id, dayKey(m.date * 1000), total, R.postText(m.message, kind), kind, R.moodOf(m.reactions.results));
    }
    file.rebuildSeen += page.length;
    const last = page[page.length - 1];
    if (page.length < 100 || !last) break;
    file.rebuildAt = last.id;
    await save(false);
  }
  delete file.rebuildAt;
  delete file.rebuildSeen;
  file.postsV = 2;
  await save(true);
}

// The mood of the kept posts (see verdict in reactions.js): their reactions asked for by id when they are not known (100 per request),
// the plain emoji of the custom ones asked for once per emoji (200 per request, kept in ceAlt), and Gemini's answer for a post whose custom emoji
// stand for none of the lists (kept in aiSad). Then the sad posts leave `happy` and `happyPlain`. On /admin the counter shows how many posts are left.
// REQUEST BUDGET EXCEPTION: one request per 100 such posts and per 200 new custom emoji, only on /admin.
async function resolveMoods(file, step, call, save) {
  if (file.moodV !== R.MOOD_V) R.forgetMoods(file);
  file.ceAlt ||= {};
  file.aiSad ||= {};
  let need = R.moodNeeds(file);
  const ids = (what) => Object.keys(need).filter((id) => need[id][1] === what).map(Number).sort((a, b) => b - a);
  let fetchIds = ids('fetch');
  call.reset();
  for (let i = 0; i < fetchIds.length;) {
    step(fetchIds.length - i, call.left(Math.ceil((fetchIds.length - i) / 100)));
    const part = fetchIds.slice(i, i + 100);
    const got = await call(() => tg.rawByIds(part));
    if (!got) continue;
    const byId = new Map(got.filter((m) => m && m.className === 'Message').map((m) => [m.id, m]));
    // A deleted message counts as one without sad reactions.
    for (const id of part) R.setMood(file, need[id][0], id, R.moodOf(byId.get(id)?.reactions?.results));
    i += part.length;
    await save(false);
  }
  need = R.moodNeeds(file);
  const docs = [...new Set(ids('alt').flatMap((id) => need[id][2][5][2].map(([d]) => d)))].filter((d) => !(d in file.ceAlt));
  call.reset();
  for (let i = 0; i < docs.length;) {
    step(docs.length - i, call.left(Math.ceil((docs.length - i) / 200)));
    const part = docs.slice(i, i + 200);
    const alts = await call(() => tg.customEmojiAlts(part));
    if (!alts) continue;
    for (const d of part) file.ceAlt[d] = alts[d] || '';
    i += part.length;
  }
  need = R.moodNeeds(file);
  const ask = ids('ai');
  call.reset();
  for (let i = 0; i < ask.length; i += 100) {
    step(ask.length - i, call.left(Math.ceil((ask.length - i) / 100)));
    const part = ask.slice(i, i + 100);
    const got = await call(() => tg.rawByIds(part));
    if (!got) { i -= 100; continue; }
    const byId = new Map(got.filter((m) => m && m.className === 'Message').map((m) => [m.id, m]));
    for (const id of part) {
      const p = need[id][2];
      const emoji = p[5][2].map(([d, n]) => (file.ceAlt[d] || '?') + ' ×' + n).join(', ');
      const a = await askMood(String(byId.get(id)?.message || p[3]), p[5][0], p[5][1], emoji);
      if (a !== null) file.aiSad[id] = a;
    }
    await save(false);
  }
  R.dropSad(file);
  await save(true);
}

// Gemini (through the worker, the owner's key) says whether a post is sad, for a post whose custom emoji stand for no known mood. A failed answer (null) is asked again on the next run; till then the post stays in the happy lists.
async function askMood(text, sad, pos, custom) {
  const r = await fetch('/api/stats-mood', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: text.slice(0, 2000), sad, pos, custom: custom.slice(0, 300) }) }).catch(() => null);
  const d = r && r.ok ? await r.json().catch(() => null) : null;
  return d && typeof d.sad === 'boolean' ? (d.sad ? 1 : 0) : null;
}

async function syncReactions(byId, show, step) {
  const file = await patient(() => tg.readDataFile(RFILE));
  if (!R.valid(file)) return;
  const call = pacer();
  let saved = Date.now();
  const save = async (now) => {
    if (!now && Date.now() - saved < SAVE_EVERY) return;
    await patient(() => tg.writeDataFile(RFILE, file));
    saved = Date.now();
  };
  // Posts left out by the earlier rule of sad reactions (it dropped them from every list) cannot come back: the posts are made again.
  const kept = [file.posts, file.plain || {}, file.happy || {}, file.happyPlain || {}];
  if ('sadV' in file || kept.some((map) => Object.values(map).some((l) => l.some((p) => typeof p[5] === 'number')))) {
    delete file.sadV; delete file.rebuildAt; delete file.rebuildSeen; delete file.postsV;
  }
  // The posts kept so far get their mood first (a rebuild under way goes on after that), and again after a rebuild.
  if (file.postsV === 2 || file.postsV === 3 || 'rebuildAt' in file) await resolveMoods(file, step, call, save);
  if (file.postsV !== 2 && file.postsV !== 3) { await rebuildPosts(file, step, call, save); await resolveMoods(file, step, call, save); }
  file.postsV = 3;
  addLoaded(file, byId);
  await resolveMoods(file, step, call, save);
  await patient(() => tg.writeDataFile(RFILE, file));
  await pushTops(file);
  if (await readReactors(file, show)) {
    await patient(() => tg.writeDataFile(RFILE, file));
    await pushTops(file);
  }
}

// ----- Recommendations (see recs.js) -----

const REC_TRIES = [5000, 20000, 60000]; // pauses before asking Gemini again about the same whole page
const REC_CONTEXT = 15; // messages right before a page sent with it only so that Gemini understands the talk
const REC_SKIP_RUNS = 3; // runs that ask again about a message Gemini failed on, before it is given up

// Gemini (through the worker, the owner's key) names what the authors of the lines recommend or praise: [[message id, kind, title], ...], or null when it failed.
async function askRecs(lines) {
  const r = await fetch('/api/stats-recs-ai', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lines }) }).catch(() => null);
  const d = r && r.ok ? await r.json().catch(() => null) : null;
  return d && Array.isArray(d.found) ? d.found : null;
}

const recText = (m) => m && m.className === 'Message' && m.message && !F.asChannel(m, tg.chatId());

// Messages (oldest first) go to Gemini as one transcript after the context messages (oldest first, marked as context, their finds not counted);
// the authors are marked p1, p2... in the order they first appear. What Gemini finds is added to the author of the line.
// A whole batch that fails is asked again after 5, 20 and 60 seconds; then it is split in two halves, each asked once and split again on failure,
// down to one message, which is then skipped (kept in `skipped` and asked about again on the next runs). When no part of the batch worked at all,
// Gemini is taken as not working: the run stops and the next one goes on from the same place (not when `retry` is set: then every part is only skipped).
// Returns the ids skipped.
async function recsOf(file, msgs, context, retry = false) {
  const main = msgs.filter(recText);
  if (!main.length) return [];
  const tags = new Map();
  const line = (m, ctx) => {
    const a = authorOf(m);
    if (!tags.has(a)) tags.set(a, 'p' + (tags.size + 1));
    return { id: m.id, who: tags.get(a), reply: F.parentId(m) || 0, text: m.message.slice(0, 1000), ...(ctx ? { ctx: true } : {}) };
  };
  let worked = false;
  const skipped = [];
  const ask = async (part, ctx, whole) => {
    const lines = [...ctx.filter(recText).slice(-REC_CONTEXT).map((m) => line(m, true)), ...part.map((m) => line(m, false))];
    let found = await askRecs(lines);
    for (let i = 0; whole && !found && i < REC_TRIES.length; i++) { await sleep(REC_TRIES[i]); found = await askRecs(lines); }
    if (found) {
      worked = true;
      const byId = new Map(part.map((m) => [m.id, authorOf(m)]));
      for (const [id, kind, title] of found) if (byId.has(id)) Rec.add(file, byId.get(id), kind, title);
      return;
    }
    if (part.length === 1) { skipped.push(part[0].id); return; }
    const h = Math.ceil(part.length / 2);
    await ask(part.slice(0, h), ctx, false);
    await ask(part.slice(h), [...ctx, ...part.slice(0, h)], false);
  };
  await ask(main, context, true);
  if (!worked && !retry) throw new Error('Gemini');
  for (const id of skipped) if (!(id in file.skipped)) file.skipped[id] = 0;
  return skipped;
}

async function pushRecs(file) {
  const r = await fetch('/api/stats-recs-push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: { done: file.done, people: file.people } }) });
  if (!r.ok) throw new Error(`recs push ${r.status}`);
}

// The messages skipped on earlier runs are asked about again, without the pages around them (100 per request to Telegram and to Gemini).
// One that fails again waits for the next run; after REC_SKIP_RUNS such runs it is given up.
async function retrySkipped(file, call, save) {
  const ids = Object.keys(file.skipped).map(Number);
  for (let i = 0; i < ids.length;) {
    const part = ids.slice(i, i + 100);
    const got = await call(() => tg.rawByIds(part));
    if (!got) continue;
    const byId = new Map(got.filter((m) => m && m.className === 'Message').map((m) => [m.id, m]));
    const msgs = part.map((id) => byId.get(id)).filter(recText).sort((x, y) => x.id - y.id);
    const again = new Set(msgs.length ? await recsOf(file, msgs, [], true) : []);
    for (const id of part) {
      // A deleted message, or one without text now, has nothing to find.
      if (!again.has(id)) delete file.skipped[id];
      else if (++file.skipped[id] >= REC_SKIP_RUNS) delete file.skipped[id];
    }
    i += part.length;
    await save(false);
  }
}

// The whole history once, from the newest message back (the place reached, low, is written every 10 minutes, so a reloaded page goes on from there),
// then on every run the messages newer than the newest one read. A page is sent to Gemini once the page before it in time (the next one read) is loaded:
// its last messages go with it as context. A page read twice adds nothing new: a person keeps one entry per thing.
// REQUEST BUDGET EXCEPTION: one request per 100 messages of the whole chat once, then one per 100 new messages a day, only on /admin.
async function syncRecs(step, call) {
  const file = (await patient(() => tg.readDataFile(RECFILE))) || Rec.emptyFile();
  if (!Rec.valid(file)) return;
  file.skipped ||= {};
  let saved = Date.now();
  let seen = 0;
  const save = async (now) => {
    if (!now && Date.now() - saved < SAVE_EVERY) return;
    await patient(() => tg.writeDataFile(RECFILE, file));
    saved = Date.now();
  };
  const oldestFirst = (page) => [...page].filter(Boolean).reverse();
  await retrySkipped(file, call, save);
  call.reset();
  let pending = null;
  while (!file.done) {
    step(seen, file.low ? call.left(Math.ceil(file.low / 100)) : null);
    const page = await call(() => tg.rawHistory({ offsetId: pending ? pending[pending.length - 1].id : file.low, limit: 100 }));
    if (!page) continue;
    if (!file.top) file.top = Math.max(0, ...page.map((m) => m?.id || 0));
    seen += page.length;
    const last = page[page.length - 1];
    const end = page.length < 100 || !last;
    if (pending) {
      await recsOf(file, oldestFirst(pending), oldestFirst(page));
      file.low = pending[pending.length - 1].id;
    }
    pending = end ? null : page;
    if (end) {
      await recsOf(file, oldestFirst(page), []);
      file.done = true;
    }
    await save(false);
  }
  // The new messages (oldest first) and the ones right before them, read back from the newest.
  const fresh = [];
  let before = [];
  let offsetId = 0;
  for (;;) {
    step(seen);
    const page = await call(() => tg.rawHistory({ offsetId, limit: 100 }));
    if (!page) continue;
    seen += page.length;
    for (const m of page) if (m && m.id > file.top) fresh.push(m); else if (m) before.push(m);
    const last = page[page.length - 1];
    if (page.length < 100 || !last || before.length >= REC_CONTEXT) break;
    offsetId = last.id;
  }
  fresh.reverse();
  before = oldestFirst(before);
  for (let i = 0; i < fresh.length; i += 100) await recsOf(file, fresh.slice(i, i + 100), [...before, ...fresh.slice(0, i)]);
  if (fresh.length) file.top = Math.max(file.top, ...fresh.map((m) => m.id));
  await save(true);
  await pushRecs(file);
}

// One run of /admin: the history back to the first day any of the data needs, then the days, then the reactions, then the recommendations.
export async function run(show, step = () => {}) {
  const stats = await patient(() => tg.readDataFile(FILE));
  const reactions = await patient(() => tg.readDataFile(RFILE));
  const days = [dayKey(Date.now() - WEEK * DAY)];
  if (valid(stats)) days.push(nextDay(stats.to));
  if (R.valid(reactions)) days.push(nextDay(reactions.to));
  const byId = await loadHistory(days.sort()[0]);
  await syncDays(byId);
  await syncReactions(byId, show, step);
  await syncRecs(step, pacer());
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
