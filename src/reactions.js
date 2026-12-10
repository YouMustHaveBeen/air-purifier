// Reaction data of the chat for the Statistics page: who put reactions on whose messages, who liked the same messages, and the most liked messages of each person.
// File reactions.json of the private channel (made from a Telegram export by scripts/reactions-from-export.mjs, it holds chat data, so it is not part of the repository).
// Shape: { v: 3, to: 'YYYY-MM-DD' (messages up to this day are final), chat: chat id, skip: [ids of channels whose posts are forwarded in],
//   pairs: { authorId: { reactorId: count } },
//   co: { personId: { personId: messages both of them reacted to } } (both directions; the posts of the channels in `skip` are not counted),
//   names: { personId: name } (from Telegram's lists of reactors, also of people who have left the chat; the page uses them where stats.json has no name),
//   liked: { personId: messages the person reacted to } (the same messages as in `co`: not the own ones, not the posts of the channels in `skip`),
//   posts: { authorId: [[messageId, 'YYYY-MM-DD', reactions, start of the text], ...] } (the 33 with most reactions),
//   open: { messageId: [day, authorId, [reactorId, ...], unknown, reactions] } }.
// A message in `open` is counted with what is known so far and can still change: a message whose reactors Telegram has not all named yet
// (the export and the message itself give only the last three per reaction, the rest is `unknown`), and every message of the last week.
// When its full list is read, its old part of `pairs` and `co` is taken out and the new one put in.

export const TOP_POSTS = 33;
const TEXT = 100;

export const valid = (d) => !!d && d.v === 3 && typeof d.to === 'string' && typeof d.chat === 'string' && Array.isArray(d.skip)
  && [d.pairs, d.co, d.posts, d.open].every((x) => !!x && typeof x === 'object');

export const emptyFile = (to, chat) => ({ v: 3, to, chat: String(chat), skip: [], pairs: {}, co: {}, liked: {}, names: {}, posts: {}, open: {} });

const add = (map, a, b, n) => {
  const A = (map[a] ||= {});
  A[b] = (A[b] || 0) + n;
  if (A[b] <= 0) delete A[b];
  if (!Object.keys(A).length) delete map[a];
};

const count = (map, a, n) => {
  map[a] = (map[a] || 0) + n;
  if (map[a] <= 0) delete map[a];
};

// One message's part: every person who reacted to it (once, however many reactions they put) counted for the author,
// and every two different people who reacted to it liked the same message once. The author's reaction on the own message counts nowhere.
function part(file, author, reactors, n) {
  const people = [...new Set(reactors)].filter((p) => p !== author);
  for (const r of people) add(file.pairs, author, r, n);
  if (file.skip.includes(author)) return;
  file.liked ||= {};
  for (const a of people) count(file.liked, a, n);
  for (const a of people) for (const b of people) if (a !== b) add(file.co, a, b, n);
}

// A message: its part is counted; it is kept in `open` when not all reactors are known or when it may still get reactions.
export function addMessage(file, id, day, author, reactors, unknown, reactions, keep) {
  const old = file.open[id];
  if (old) part(file, old[1], old[2], -1);
  part(file, author, reactors, 1);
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

// A message among the most liked of its author: kept when it is in the first 33 by the number of reactions.
export function addPost(file, author, id, day, reactions, text) {
  const list = (file.posts[author] || []).filter((p) => p[0] !== id);
  if (reactions > 0) list.push([id, day, reactions, String(text || '').replace(/\s+/g, ' ').trim().slice(0, TEXT)]);
  list.sort((a, b) => b[2] - a[2] || b[0] - a[0]);
  if (list.length) file.posts[author] = list.slice(0, TOP_POSTS);
  else delete file.posts[author];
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
  return { lm, ml, co: file.co, liked: file.liked || {}, names: file.names || {} };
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
  for (const r of m.reactions || []) {
    const who = (r.recent || []).map((p) => plainId(p.from_id)).filter(Boolean);
    known.push(...who);
    unknown += Math.max(0, r.count - who.length);
    total += r.count;
  }
  if (!total) return;
  addMessage(file, m.id, day, author, known, unknown, total, false);
  addPost(file, author, m.id, day, total, postText(exportText(m.text), exportKind(m)));
}
