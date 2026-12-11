// Recommendations under tops 4-6 of the Statistics page: books, films, series and music that a person recommended or praised in the chat.
// Gemini finds them on the owner's page /admin (stats.js); the worker keeps them per person and gives a viewer the lists of the first ten people of a top.
// recs.json of the private channel: { v: 1, low: id of the oldest message read so far (0 before the first page), done: the whole history is read,
// top: id of the newest message read, people: { author id: [[kind, title], ...] } (one entry per thing and person, the first title found),
// skipped: { message id: runs that asked about it again } (messages Gemini failed on) }.

export const KINDS = ['book', 'film', 'series', 'music'];
// The tabs of the page: films and series are one tab.
export const TABS = ['read', 'watch', 'listen'];
const TAB = { book: 'read', film: 'watch', series: 'watch', music: 'listen' };
export const TITLE_MAX = 120;

export const emptyFile = () => ({ v: 1, low: 0, top: 0, done: false, people: {}, skipped: {} });
export const valid = (f) => !!f && f.v === 1 && Number.isInteger(f.low) && Number.isInteger(f.top) && !!f.people && typeof f.people === 'object';

// One thing written in different ways is one row: case, the letter yo and punctuation do not matter.
const norm = (title) => title.toLowerCase().replace(/\u0451/g, '\u0435').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const keyOf = (kind, title) => TAB[kind] + '|' + norm(title);

// Adds what Gemini found in one message; a thing the person already has is not added again. Returns whether anything was added.
export function add(file, person, kind, title) {
  const t = String(title || '').trim().slice(0, TITLE_MAX);
  if (!KINDS.includes(kind) || !norm(t)) return false;
  const list = file.people[person] || (file.people[person] = []);
  const key = keyOf(kind, t);
  if (list.some(([k, x]) => keyOf(k, x) === key)) return false;
  list.push([kind, t]);
  return true;
}

// The three lists for a group of people: { read: [[title, how many of them], ...], watch, listen }, the most mentioned first, equal ones by title.
export function lists(people, ids) {
  const rows = {};
  for (const id of new Set(ids.map(String))) {
    const seen = new Set();
    for (const [kind, title] of (Object.prototype.hasOwnProperty.call(people, id) && Array.isArray(people[id]) ? people[id] : [])) {
      if (!KINDS.includes(kind) || typeof title !== 'string') continue;
      const key = keyOf(kind, title);
      if (seen.has(key)) continue;
      seen.add(key);
      (rows[key] ||= [TAB[kind], title, 0])[2]++;
    }
  }
  const out = { read: [], watch: [], listen: [] };
  for (const [tab, title, n] of Object.values(rows)) out[tab].push([title, n]);
  for (const tab of TABS) out[tab].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ru'));
  return out;
}
