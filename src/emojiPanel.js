// Emoji panel with tabs: standard emoji groups (or the chat's reaction set) and the user's custom emoji packs.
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

async function docsOf(set) {
  const k = set.id.toString();
  if (!setDocs.has(k)) {
    const docs = await tg.getEmojiSetDocs(set);
    CE.addDocs(docs);
    setDocs.set(k, docs);
  }
  return setDocs.get(k);
}

/**
 * opts.standard: arrays of emoji per tab; opts.custom: show custom packs; opts.onPick({ e } | { c, alt })
 */
export function createEmojiPanel(container, { standard = EMOJI_GROUPS, custom = true, onPick }) {
  container.innerHTML = '<div class="ep-tabs"></div><div class="ep-grid"></div>';
  const tabs = container.querySelector('.ep-tabs');
  const grid = container.querySelector('.ep-grid');
  const tabList = standard.map((list) => ({ icon: esc(list[0]), fill: () => list.map((e) => `<button class="em" data-e="${esc(e)}">${esc(e)}</button>`).join('') }));

  function renderTabs() {
    tabs.innerHTML = tabList.map((t, i) => `<button class="ep-tab" data-i="${i}">${t.icon}</button>`).join('');
    CE.hydrate(tabs);
  }

  async function open(i) {
    tabs.querySelectorAll('.ep-tab').forEach((b) => b.classList.toggle('on', Number(b.dataset.i) === i));
    grid.innerHTML = '';
    grid.innerHTML = await tabList[i].fill();
    grid.scrollTop = 0;
    CE.hydrate(grid);
  }

  tabs.addEventListener('click', (ev) => {
    const b = ev.target.closest('.ep-tab');
    if (b) open(Number(b.dataset.i));
  });
  grid.addEventListener('click', (ev) => {
    const b = ev.target.closest('.em');
    if (!b) return;
    if (b.dataset.e) onPick({ e: b.dataset.e });
    else onPick({ c: b.dataset.c, alt: b.dataset.alt });
  });

  renderTabs();
  open(0);
  if (custom) {
    mySets().then((sets) => {
      for (const s of sets) {
        tabList.push({
          icon: s.thumbId ? `<span class="ce" data-still="1" data-ce="${s.thumbId}"></span>` : '★',
          fill: async () => (await docsOf(s)).map((d) => {
            const id = d.id.toString();
            const alt = esc(CE.altOf(d));
            return `<button class="em" data-c="${id}" data-alt="${alt}"><span class="ce" data-still="1" data-ce="${id}" data-alt="${alt}"></span></button>`;
          }).join(''),
        });
      }
      renderTabs();
      tabs.querySelector('.ep-tab')?.classList.add('on');
    });
  }
}
