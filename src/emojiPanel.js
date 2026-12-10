// Emoji panel: a search field, tabs (recent, standard emoji groups or the chat's reaction set, the user's custom emoji packs) and a grid.
import { EMOJI_GROUPS } from './emoji.js';
import * as tg from './telegram.js';
import * as CE from './customEmoji.js';
import { esc } from './render.js';

let setsPromise = null;
const setDocs = new Map();

function mySets() {
  if (!setsPromise) setsPromise = tg.getMyEmojiSets().catch(() => { setsPromise = null; return []; });
  return setsPromise;
}

// One request per pack, remembered together with the request that is still running.
// REQUEST BUDGET EXCEPTION: a pack's emoji are requested when its tab is opened, when a search needs them or when the tab has no cover picture (the first emoji is shown).
function docsOf(set) {
  const k = set.id.toString();
  if (!setDocs.has(k)) {
    setDocs.set(k, tg.getEmojiSetDocs(set).then((docs) => { CE.addDocs(docs); return docs; }).catch((e) => { setDocs.delete(k); throw e; }));
  }
  return setDocs.get(k);
}

// The recent reactions are requested once and then kept up to date locally.
let recentPromise = null;
function recentReactions() {
  if (!recentPromise) recentPromise = tg.getRecentReactions().catch(() => { recentPromise = null; return []; });
  return recentPromise;
}
async function rememberRecent(pick) {
  const list = await recentReactions();
  const same = (r) => (pick.e ? r.e && bare(r.e) === bare(pick.e) : r.c === pick.c);
  recentPromise = Promise.resolve([pick.e ? { e: pick.e } : { c: pick.c }, ...list.filter((r) => !same(r))].slice(0, 20));
}

// A lone symbol such as the heart arrives without the emoji marker and a phone draws it as black text: the marker is added for display only.
const bare = (e) => e.replace(/️/g, '');
export const vis = (e) => (e.length === 1 && /[☀-➿]/.test(e) ? e + '️' : e);

const customButton = (id, alt) => `<button class="em" data-c="${id}" data-alt="${esc(alt)}"><span class="ce" data-still="1" data-ce="${id}" data-alt="${esc(alt)}"></span></button>`;
const emojiButton = (e) => `<button class="em" data-e="${esc(e)}">${esc(vis(e))}</button>`;

/**
 * opts.standard: arrays of emoji per tab; opts.custom: show custom packs; opts.restrict: only the emoji of `standard` may be picked
 * (the reactions of a chat); opts.onPick({ e } | { c, alt })
 */
export function createEmojiPanel(container, { standard = EMOJI_GROUPS, custom = true, restrict = false, onPick }) {
  container.innerHTML = '<div class="ep-search"><span>🔍</span><input type="text" autocomplete="off" spellcheck="false"></div><div class="ep-tabs"></div><div class="ep-grid"></div>';
  const tabs = container.querySelector('.ep-tabs');
  const grid = container.querySelector('.ep-grid');
  const field = container.querySelector('.ep-search input');
  const allowed = new Map(standard.flat().map((e) => [bare(e), e])); // bare emoji -> the symbol the chat uses for the reaction
  const own = (e) => (restrict ? allowed.get(bare(e)) || e : e);
  let cur = 0;
  let seq = 0;

  // The recent tab: the last reactions of the user from Telegram (emoji and custom emoji).
  const recent = {
    icon: '🕘',
    fill: async () => {
      const list = (await recentReactions()).filter((r) => (r.e ? !restrict || allowed.has(bare(r.e)) : custom));
      // REQUEST BUDGET EXCEPTION: one request for the custom recent emoji that are not known yet, once (they are known afterwards).
      const ids = list.filter((r) => r.c && !CE.hasDoc(r.c)).map((r) => r.c);
      if (ids.length) { try { CE.addDocs(await tg.getCustomEmojiDocs(ids)); } catch {} }
      return list.map((r) => (r.e ? emojiButton(own(r.e)) : customButton(r.c, CE.altOfId(r.c)))).join('');
    },
  };
  const tabList = [recent, ...standard.map((list) => ({ icon: esc(vis(list[0])), fill: () => list.map(emojiButton).join('') }))];

  function renderTabs() {
    tabs.innerHTML = tabList.map((t, i) => `<button class="ep-tab${i === cur ? ' on' : ''}" data-i="${i}">${t.icon}</button>`).join('');
    CE.hydrate(tabs);
  }

  async function open(i) {
    cur = i;
    const n = ++seq;
    tabs.querySelectorAll('.ep-tab').forEach((b) => b.classList.toggle('on', Number(b.dataset.i) === i));
    grid.innerHTML = '';
    const html = await tabList[i].fill();
    if (n !== seq) return;
    grid.innerHTML = html;
    grid.scrollTop = 0;
    CE.hydrate(grid);
  }

  // Search by Telegram's English keywords: standard emoji, and the emoji of the user's packs whose picture is that emoji.
  async function search(q) {
    const n = ++seq;
    const words = await tg.getEmojiKeywords();
    const found = [];
    const seen = new Set();
    for (const [k, list] of words) {
      if (!k.startsWith(q) && !k.split(/\s+/).some((w) => w.startsWith(q))) continue;
      for (const e of list) if (!seen.has(bare(e))) { seen.add(bare(e)); found.push(e); }
      if (found.length > 150) break;
    }
    let html = found.filter((e) => !restrict || allowed.has(bare(e))).map((e) => emojiButton(own(e))).join('');
    if (custom) {
      const sets = await mySets();
      for (const s of sets) {
        for (const d of await docsOf(s).catch(() => [])) {
          if (seen.has(bare(CE.altOf(d)))) html += customButton(d.id.toString(), CE.altOf(d));
        }
      }
    }
    if (n !== seq) return;
    grid.innerHTML = html;
    grid.scrollTop = 0;
    CE.hydrate(grid);
  }

  // The search waits for a pause in typing, so a word is not searched letter by letter.
  let typing = null;
  field.addEventListener('input', () => {
    clearTimeout(typing);
    typing = setTimeout(() => {
      const q = field.value.trim().toLowerCase();
      if (q) { tabs.querySelectorAll('.ep-tab').forEach((b) => b.classList.remove('on')); search(q); } else open(cur);
    }, 200);
  });
  tabs.addEventListener('click', (ev) => {
    const b = ev.target.closest('.ep-tab');
    if (!b) return;
    clearTimeout(typing);
    field.value = '';
    open(Number(b.dataset.i));
  });
  grid.addEventListener('click', (ev) => {
    const b = ev.target.closest('.em');
    if (!b) return;
    const pick = b.dataset.e ? { e: b.dataset.e } : { c: b.dataset.c, alt: b.dataset.alt };
    if (restrict) rememberRecent(pick);
    onPick(pick);
  });

  renderTabs();
  open(0);
  if (custom) {
    mySets().then(async (sets) => {
      for (const s of sets) {
        const tab = {
          icon: s.thumbId ? `<span class="ce" data-still="1" data-ce="${s.thumbId}"></span>` : '★',
          fill: async () => (await docsOf(s)).map((d) => customButton(d.id.toString(), CE.altOf(d))).join(''),
        };
        tabList.push(tab);
        // A pack without a cover emoji shows its first emoji on the tab.
        if (!s.thumbId) {
          docsOf(s).then((docs) => {
            if (!docs.length) return;
            tab.icon = `<span class="ce" data-still="1" data-ce="${docs[0].id.toString()}"></span>`;
            renderTabs();
          }).catch(() => {});
        }
      }
      renderTabs();
    });
  }
}
