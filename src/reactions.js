// Reaction data of the chat for the Statistics page: who put reactions on whose messages, who liked the same messages, and the most liked messages of each person.
// File reactions.json of the private channel (made from a Telegram export by scripts/reactions-from-export.mjs, it holds chat data, so it is not part of the repository).
// Shape: { v: 3, to: 'YYYY-MM-DD' (messages up to this day are final), chat: chat id, skip: [ids of channels whose posts are forwarded in],
//   pairs: { authorId: { reactorId: count } },
//   co: { personId: { personId: messages both of them reacted to } } (both directions; the posts of the channels in `skip` are not counted),
//   names: { personId: name } (from Telegram's lists of reactors, also of people who have left the chat; the page uses them where stats.json has no name),
//   liked: { personId: messages the person reacted to } (the same messages as in `co`: not the own ones, not the posts of the channels in `skip`),
//   posts: { authorId: [[messageId, 'YYYY-MM-DD', reactions, start of the text, kind of media, mood: [sad, positive, [[custom emoji id, count], ...]] or null when not known yet], ...] } (the 33 with most reactions),
//   plain: the same without the posts with a photo or a video (PICTURE), happy and happyPlain: posts and plain without the sad posts (see verdict),
//   postsV: 3 once the posts know the kind of their media, moodV: the version of the mood lists (MOOD_V), ceAlt: { custom emoji id: plain emoji },
//   aiSad: { messageId: 1 or 0 } (Gemini's answer for a post whose custom emoji stand for none of the lists),
//   open: { messageId: [day, authorId, [reactorId, ...], unknown, reactions] } ,
//   w: the same counts weighted by rarity (tops 7-9): a reaction on a message with N reactors (known and unknown) counts W(N) = 1/log2(N + 1) instead of 1:
//     { pairs, co, liked as above, auth: { authorId: sum of W over the author's messages with reactions }, authN: { authorId: those messages } },
//   fresh: true while a new file has reactors it does not know yet (the tops are not sent until they are all read, so the old tops stay) }.
// A message in `open` is counted with what is known so far and can still change: a message whose reactors Telegram has not all named yet
// (the export and the message itself give only the last three per reaction, the rest is `unknown`), and every message of the last week.
// When its full list is read, its old part of `pairs` and `co` is taken out and the new one put in.

export const TOP_POSTS = 33;
const TEXT = 100;

export const valid = (d) => !!d && d.v === 3 && typeof d.to === 'string' && typeof d.chat === 'string' && Array.isArray(d.skip)
  && [d.pairs, d.co, d.posts, d.open].every((x) => !!x && typeof x === 'object');

export const emptyFile = (to, chat) => ({ v: 3, to, chat: String(chat), skip: [], pairs: {}, co: {}, liked: {}, names: {}, posts: {}, plain: {}, happy: {}, happyPlain: {}, postsV: 3, moodV: MOOD_V, ceAlt: {}, aiSad: {}, open: {}, w: emptyW(), fresh: true });

// The weighted counts for tops 7-9: the same as pairs, co and liked, but each message counts with the weight of a reaction on it, rare reactions more:
// W(n) = 1 / log2(n + 1), n = how many people reacted to the message (3 people: 0.5, 50 people: 0.18). auth: the sum of the weights of each author's
// messages that have reactions, authN: how many such messages (the others weigh 1 each, as W(1)). A file made before them has no `w`:
// it gets them only from a new import of the export (`fresh` until all reactors are read, see pushTops in stats.js).
export const emptyW = () => ({ pairs: {}, co: {}, liked: {}, auth: {}, authN: {} });
export const W = (n) => 1 / Math.log2(Math.max(1, n) + 1);

const add = (map, a, b, n) => {
  const A = (map[a] ||= {});
  A[b] = (A[b] || 0) + n;
  if (A[b] <= 0) delete A[b];
  if (!Object.keys(A).length) delete map[a];
};

const count = (map, a, n) => {
  map[a] = (map[a] || 0) + n;
  if (map[a] <= 1e-9) delete map[a];
};

// The same for weights: what is taken out again leaves no tiny remainder of the float sums.
const addW = (map, a, b, n) => {
  const A = (map[a] ||= {});
  A[b] = (A[b] || 0) + n;
  if (A[b] <= 1e-9) delete A[b];
  if (!Object.keys(A).length) delete map[a];
};

// One message's part: every person who reacted to it (once, however many reactions they put) counted for the author,
// and every two different people who reacted to it liked the same message once. The author's reaction on the own message counts nowhere.
// With weights (file.w) the same is counted with the message's weight; the people not named yet (unknown) count in n but get no pair.
function part(file, author, reactors, n, unknown = 0) {
  const people = [...new Set(reactors)].filter((p) => p !== author);
  for (const r of people) add(file.pairs, author, r, n);
  const w = file.w;
  const N = people.length + unknown;
  const x = w && N ? n * W(N) : 0;
  if (x) {
    for (const r of people) addW(w.pairs, author, r, x);
    count(w.auth, author, x);
    count(w.authN, author, n);
  }
  if (file.skip.includes(author)) return;
  file.liked ||= {};
  for (const a of people) count(file.liked, a, n);
  for (const a of people) for (const b of people) if (a !== b) add(file.co, a, b, n);
  if (x) {
    for (const a of people) count(w.liked, a, x);
    for (const a of people) for (const b of people) if (a !== b) addW(w.co, a, b, x);
  }
}

// A message: its part is counted; it is kept in `open` when not all reactors are known or when it may still get reactions.
export function addMessage(file, id, day, author, reactors, unknown, reactions, keep) {
  const old = file.open[id];
  if (old) part(file, old[1], old[2], -1, old[3]);
  part(file, author, reactors, 1, unknown);
  if (unknown || keep) file.open[id] = [day, author, reactors, unknown, reactions];
  else delete file.open[id];
}

// The full list of reactors of an open message is read.
export function settle(file, id, reactors, keep) {
  const o = file.open[id];
  if (o) addMessage(file, id, o[0], o[1], reactors, 0, Math.max(o[4], reactors.length), keep);
}

// Open messages of days up to `day` that are fully known stop being open: they do not change any more.
export function close(file, day) {
  for (const [id, o] of Object.entries(file.open)) if (o[0] <= day && !o[3]) delete file.open[id];
  if (day > file.to) file.to = day;
}

// Open messages whose reactors are not all known, the newest first.
export const unknownIds = (file) => Object.keys(file.open).filter((id) => file.open[id][3] > 0).map(Number).sort((a, b) => b - a);

// What stands in the Top 10 of the Statistics page for a post with no text: the kind of its media.
export const MEDIA = { photo: '(фото)', video: '(видео)', round: '(видеосообщение)', voice: '(голосовое)', audio: '(аудио)', sticker: '(стикер)', gif: '(GIF)', file: '(файл)', poll: '(опрос)' };
export const postText = (text, kind) => String(text || '').trim() || MEDIA[kind] || '';

// The kinds of media that the «with photos» checkbox of the Statistics page shows or leaves out.
export const PICTURE = new Set(['photo', 'video']);

// The mood of the reactions (the owner's lists). A post is sad when it has two sad reactions or more and no positive one,
// or, when it has positive ones, when more than a quarter of all its reactions are sad. Neutral and negative reactions decide nothing.
export const SAD = new Set(['💔', '😢', '😭', '😨', '😰', '🫂']);
export const POSITIVE = new Set(['😁', '🔥', '🤣', '😂', '😄', '😃', '😀', '😆', '😊', '😍', '🥰', '🤩', '😎', '🎉', '🥳', '💯', '👍', '🤝', '❤‍🔥', '👏', '🏆', '👌', '💅', '🍾', '🎄', '👻', '🦄', '☃', '🫡', '⚡', '🤡', '🐳', '🎃', '💘', '🍓', '😇', '😘', '🤓', '👾']);
export const NEUTRAL = new Set(['❤', '👀', '✍', '🙈', '🤔', '🤷‍♀', '🥴', '🗿', '🤷‍♂', '🤨', '🤷', '😱', '🤯', '🙏', '🤗', '🕊', '😐']);
export const NEGATIVE = new Set(['😈', '🌚', '🤬', '🤮']);
// The version of these lists: the posts counted with other lists (moodV of the file) are counted again.
export const MOOD_V = 1;
const bare = (e) => String(e || '').replace(/\uFE0F/g, '');
const moodOfEmoji = (e) => { const b = bare(e); return SAD.has(b) ? 'sad' : POSITIVE.has(b) ? 'pos' : NEUTRAL.has(b) || NEGATIVE.has(b) ? 'known' : ''; };

// The mood counts of a message as Telegram sends its reactions (reactions.results): [sad, positive, [[custom emoji id, count], ...]].
export function moodOf(results) {
  let sad = 0;
  let pos = 0;
  const custom = [];
  for (const r of results || []) {
    const c = r.reaction?.className;
    if (c === 'ReactionEmoji') { const m = moodOfEmoji(r.reaction.emoticon); if (m === 'sad') sad += r.count; else if (m === 'pos') pos += r.count; }
    else if (c === 'ReactionCustomEmoji') custom.push([String(r.reaction.documentId), r.count]);
  }
  return [sad, pos, custom];
}

// Whether a kept post is sad: true, false, or what is still needed to know it: 'fetch' (its reactions, a post from the export or counted with other lists),
// 'alt' (which plain emoji its custom emoji stand for, file.ceAlt), 'ai' (Gemini's answer, file.aiSad, when a custom emoji stands for none of the lists).
// Custom emoji count as not sad on a post with positive reactions and no sad one.
export function verdict(file, p) {
  const m = p[5];
  if (!Array.isArray(m)) return 'fetch';
  let [sad, pos] = m;
  if (m[2].length && !(pos > 0 && sad === 0)) {
    let unclear = false;
    for (const [doc, n] of m[2]) {
      const alt = (file.ceAlt || {})[doc];
      if (alt === undefined) return 'alt';
      const k = moodOfEmoji(alt);
      if (k === 'sad') sad += n; else if (k === 'pos') pos += n; else if (!k) unclear = true;
    }
    if (unclear) { const a = (file.aiSad || {})[p[0]]; return a === undefined ? 'ai' : !!a; }
  }
  return pos > 0 ? sad * 4 > p[2] : sad >= 2;
}

// A message among the most liked of its author: in `posts` when it is in the first 33 by the number of reactions, in `plain` the same for the
// posts without a photo or a video; `happy` and `happyPlain` the same without the sad posts (a post whose mood is not known yet stays in them
// until it is). mood is from moodOf, or null when it is not known (an export message with custom emoji: the export does not name them).
export function addPost(file, author, id, day, reactions, text, kind = '', mood = null) {
  const ok = reactions > 0;
  const entry = [id, day, reactions, String(text || '').replace(/\s+/g, ' ').trim().slice(0, TEXT), kind || '', mood];
  const happy = ok && verdict(file, entry) !== true;
  put(file.posts, author, id, ok && entry);
  put((file.plain ||= {}), author, id, ok && !PICTURE.has(kind) && entry);
  put((file.happy ||= {}), author, id, happy && entry);
  put((file.happyPlain ||= {}), author, id, happy && !PICTURE.has(kind) && entry);
}

const lists = (file) => [file.posts, file.plain ||= {}, file.happy ||= {}, file.happyPlain ||= {}];

// The kept posts whose mood is not known yet: { id: [author, what is needed] } (see verdict).
export function moodNeeds(file) {
  const out = {};
  for (const map of lists(file)) for (const [a, list] of Object.entries(map)) for (const p of list) { const v = verdict(file, p); if (typeof v === 'string') out[p[0]] = [a, v, p]; }
  return out;
}

// The lists changed (moodV of the file): every kept post is counted again from its reactions.
export function forgetMoods(file) {
  for (const map of lists(file)) for (const list of Object.values(map)) for (const p of list) p[5] = null;
  file.moodV = MOOD_V;
}

// A kept post got its reactions counted again.
export function setMood(file, author, id, mood) {
  for (const map of lists(file)) { const p = (map[author] || []).find((x) => x[0] === id); if (p) p[5] = mood; }
}

// The sad posts leave `happy` and `happyPlain` once their mood is known.
export function dropSad(file) {
  for (const map of [file.happy ||= {}, file.happyPlain ||= {}]) for (const [a, list] of Object.entries(map)) for (const p of list) if (verdict(file, p) === true) put(map, a, p[0], false);
}
function put(map, author, id, entry) {
  const list = (map[author] || []).filter((p) => p[0] !== id);
  if (entry) list.push(entry);
  list.sort((a, b) => b[2] - a[2] || b[0] - a[0]);
  if (list.length) map[author] = list.slice(0, TOP_POSTS);
  else delete map[author];
}

// The tops of every person, made from the file for the Statistics page: put on his messages per reactor (lm), put by him per author (ml), liked the same messages (co).
export function tops(file) {
  const lm = {};
  const ml = {};
  for (const [author, who] of Object.entries(file.pairs)) {
    for (const [reactor, n] of Object.entries(who)) {
      add(lm, author, reactor, n);
      add(ml, reactor, author, n);
    }
  }
  const out = { lm, ml, co: file.co, liked: file.liked || {}, names: file.names || {} };
  // The weighted tops, rounded to 3 decimals (smaller to send), when the file has them.
  if (file.w) {
    const r3 = (x) => Math.round(x * 1000) / 1000;
    const lmW = {};
    const mlW = {};
    for (const [author, who] of Object.entries(file.w.pairs)) {
      for (const [reactor, x] of Object.entries(who)) {
        (lmW[author] ||= {})[reactor] = r3(x);
        (mlW[reactor] ||= {})[author] = r3(x);
      }
    }
    const coW = {};
    for (const [a, who] of Object.entries(file.w.co)) for (const [b, x] of Object.entries(who)) (coW[a] ||= {})[b] = r3(x);
    const round = (m) => Object.fromEntries(Object.entries(m).map(([k, x]) => [k, r3(x)]));
    out.w = { lm: lmW, ml: mlW, co: coW, liked: round(file.w.liked), auth: round(file.w.auth), authN: file.w.authN };
  }
  return out;
}

// The text of an export message: a string, or parts that are strings or { text }.
const exportText = (t) => (Array.isArray(t) ? t.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('') : String(t || ''));
const plainId = (s) => String(s || '').replace(/^(user|channel|chat)/, '');

// The kind of media of an export message (see MEDIA).
const EXPORT_KINDS = { video_file: 'video', animation: 'gif', video_message: 'round', voice_message: 'voice', audio_file: 'audio', sticker: 'sticker' };
const exportKind = (m) => (m.photo ? 'photo' : EXPORT_KINDS[m.media_type] || (m.poll ? 'poll' : m.file ? 'file' : ''));

// One message of a Telegram export: { id, from_id, forwarded_from_id?, text, reactions: [{ count, recent?: [{ from_id }] }] } and its day.
export function addExportMessage(file, m, day) {
  const author = plainId(m.from_id);
  // A post of another channel forwarded into the chat by Telegram itself (the linked channel): its likes are not common likes.
  if (/^channel/.test(m.from_id) && author !== file.chat && m.forwarded_from_id && !file.skip.includes(author)) file.skip.push(author);
  const known = [];
  let unknown = 0;
  let total = 0;
  let sad = 0;
  let pos = 0;
  let custom = false;
  for (const r of m.reactions || []) {
    if (r.type === 'emoji') { const k = moodOfEmoji(r.emoji); if (k === 'sad') sad += r.count; else if (k === 'pos') pos += r.count; } else custom = true;
    const who = (r.recent || []).map((p) => plainId(p.from_id)).filter(Boolean);
    // The export names the people it lists: the name of a person who only reacted (never wrote) comes from here too (later messages win).
    for (const p of r.recent || []) { const id = plainId(p.from_id); if (id && typeof p.from === 'string' && p.from) (file.names ||= {})[id] = p.from; }
    known.push(...who);
    unknown += Math.max(0, r.count - who.length);
    total += r.count;
  }
  if (!total) return;
  addMessage(file, m.id, day, author, known, unknown, total, false);
  const kind = exportKind(m);
  // The export does not name custom emoji: such a message gets its mood from Telegram later (see moodNeeds).
  addPost(file, author, m.id, day, total, postText(exportText(m.text), kind), kind, custom ? null : [sad, pos, []]);
}
