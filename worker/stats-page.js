// The Statistics page, served by the worker to chat members who came through a /stats link (see index.js).
// It is plain HTML with one inline script (no template literals inside, so the whole page can sit in one string).
// Data comes from /api/stats-data: { members: {id: name}, days: {'YYYY-MM-DD': {t, m: {id: [messages, replies]}}}, me: author id of the viewer,
// hidden: ids the viewer himself hides, channels: ids of channels that posted (never counted in a top),
// rx: the viewer's reaction tops (lm, ml, co) and liked: { id: messages the person reacted to }; rx.w: the same weighted by rarity, with auth/authN (tops 7-9) }.
// The name search shares nameKey and nameMatches with the app (src/translit.js): they are put into the script as text (by the names the bundler gives them).
// The chat's own posts (the admin, who posts and reacts as the chat) are a person like everyone else.

import { nameKey, nameMatches } from '../src/translit.js';

export const STATS_CSS = `
*{box-sizing:border-box}
body{margin:0;background:#f2f3f5;color:#222;font-family:Roboto,-apple-system,"Segoe UI",Arial,sans-serif;font-size:13px}
main{padding:12px 16px 40px}
.tops{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;align-items:stretch}
@media(min-width:1100px){.tops{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(max-width:760px){.tops{grid-template-columns:1fr}}
h1{font-size:18px;font-weight:500;margin:8px 0 4px}
.row.hid{margin:0 0 12px;flex-direction:column;align-items:flex-start;gap:4px}.hid input{margin-left:0}
.box{min-width:0;background:#fff;border:1px solid #6b7178;border-radius:10px;padding:12px 14px;margin:0}
h2{font-size:14px;font-weight:500;margin:4px 0 10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.chips{display:flex;flex-wrap:wrap;gap:8px}
.chip{border:1px solid #d5dade;border-radius:16px;padding:3px 9px;background:#fff;color:#222;font:inherit;font-size:12px;cursor:pointer}
.chip.on{background:#4a90d9;border-color:#4a90d9;color:#fff}
input[type=date]{border:1px solid #d5dade;border-radius:8px;padding:8px 10px;font:inherit;font-size:12px;background:#fff}
.dates{display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;margin-top:8px}
.dates label{display:flex;gap:6px;align-items:center;font-size:12px}
.row{display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin:10px 0 6px}
.row label{display:flex;gap:5px;align-items:center;font-size:12px}
.r{margin:7px 0}
.rh{display:flex;align-items:baseline;gap:8px;font-size:13px;line-height:18px;height:18px;overflow:hidden}
.th{cursor:pointer}.it{margin:0 0 8px;font-size:12px;line-height:1.4;color:#444}.tip{margin:-4px 0 8px;padding:6px 8px;background:#f6f7f9;border-radius:8px;font-size:12px;line-height:1.4;color:#444}
.pq{width:100%;border:1px solid #d5dade;border-radius:8px;padding:8px 10px;font:inherit;font-size:13px}.pl{margin-top:8px}.posts{margin:0;padding:0;padding:6px 8px;background:#f6f7f9;border-radius:8px}.ph{font-weight:500;margin-bottom:4px}.p{display:flex;gap:8px;padding:3px 0;color:inherit;text-decoration:none;border-top:1px solid #eceef1}.p:first-of-type{border-top:0}.pd{color:#888;flex:none}.pt{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.pn{flex:none;font-weight:500}.rn a{color:inherit;text-decoration:none}.rn a:hover{text-decoration:underline}.rn a.rq{color:#8a9399}.rn{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rp{width:40px;text-align:right;color:#8a9399;font-size:11px}
.rv{min-width:48px;text-align:right;font-weight:500;white-space:nowrap}
.rq{color:#8a9399;font-size:11px;font-weight:400}
.bt{height:6px;background:#e8eaed;border-radius:4px;margin-top:3px}
.bf{height:100%;background:#4a90d9;border-radius:5px}.bf.me{background:#9b6bd6}.bf.mk{background:#9ccc3d}.box .r{cursor:pointer}.box .bt{position:relative}.box .bt::before{content:'';position:absolute;left:0;right:0;top:-8px;bottom:-8px}
.col{display:flex;flex-direction:column;gap:12px;min-width:0}.rec{display:flex;flex-direction:column}.rec .chips{margin-bottom:8px}.rl{flex:1;min-height:0;overflow-y:auto;padding:6px 8px;background:#f6f7f9;border-radius:8px}.re{color:#888;padding:3px 0}
.pq::placeholder{color:#a0a7ad}.nw{position:relative}.nl{position:absolute;left:0;right:0;top:100%;margin-top:2px;max-height:320px;overflow-y:auto;background:#fff;border:1px solid #d5dade;border-radius:8px;box-shadow:0 6px 18px rgba(0,0,0,.12);z-index:5}.ni{padding:7px 10px;cursor:pointer;font-size:13px}.ni:hover{background:#eef3fb}
`;

export const STATS_JS = `
${nameKey}
${nameMatches}
const nameMatch = ${nameMatches.name};
(async () => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const DAY = 86400000;
  const T = { title: 'Статистика', from: 'С', to: 'По', showHidden: 'Показывать скрытых (только для Air purifier)', onlyNow: 'Показывать только тех, кто в чате сейчас', topMsgs: '1. Всего сообщений в чате', topAvg: '2. В среднем сообщений в день', topMine: '4. Ваши реакции', topOnMe: '5. Реакции на ваши сообщения', topCommon: '6. Общие реакции', topPosts: '3. Топ-20 постов по реакциям', topMineW: '7. Ваши реакции с учетом редкости', topOnMeW: '8. Реакции на ваши сообщения с учетом редкости', topCommonW: '9. Общие реакции с учетом редкости',
    tipMineW: 'То же, что топ 4, но реакция на сообщение, где мало реакций, весит больше: вес 1/log₂(число реакций + 1).', tipOnMeW: 'То же, что топ 5, с тем же весом.', tipCommonW: 'То же, что топ 6, с тем же весом.', namePrompt: 'введите имя', withPhotos: 'Показывать мне сообщения с картинками/фото/видео', shareSad: 'Показывать всем мои посты с печальными эмодзи', mine46: (n) => 'Ваша статистика в топах 4–6 генерируется лично для вас, ' + n + ', и доступна только вам.',
    all: 'За все время', y1: '365 дней', d31: '31 день', d7: '7 дней', yest: 'Вчера', custom: 'Свой период',
    // What the window under a top's title says about how the top is counted.
    tipMsgs: 'Сколько сообщений человек написал за выбранный период. Процент: доля от всех сообщений чата за этот период.',
    tipAvg: 'Сообщения человека за период, деленные на число дней, когда этот человек писал. Дни без сообщений этого человека не считаются.',
    tipMine: 'Доля сообщений каждого человека, отмеченных вашей реакцией. Учитываются люди, у которых не меньше 50 сообщений и не меньше 10 ваших реакций.',
    tipOnMe: 'Какая доля реакций каждого человека досталась вашим сообщениям. Учитываются люди, которые поставили не меньше 50 реакций, из них не меньше 10 на ваши сообщения.',
    tipPosts: '20 позитивных сообщений @username с наибольшим числом реакций за все время. Справа число реакций, клик по сообщению открывает его в Telegram. Имена для поиска отсортированы по числу сообщений в чате.',
    recMine: 'Рекомендации из топа по вашим реакциям', recOnMe: 'Рекомендации из топа по реакциям на ваши сообщения', recCommon: 'Рекомендации из топа по общим реакциям',
    recRead: 'читать', recWatch: 'смотреть', recListen: 'слушать', recNone: 'Пока ничего нет', recWait: 'Рекомендации еще собираются',
    tipCommon: 'Сообщения, на которые реагировали и вы, и этот человек, из всех сообщений, на которые реагировал хотя бы один из вас двоих. Посты канала и реакции на свои сообщения не считаются. Учитываются люди, с которыми у вас не меньше 10 общих реакций.' };
  // 0.4537 → «45,4%».
  const pct = (x) => (x * 100).toFixed(1).replace('.', ',') + '%';
  const r = await fetch('/api/stats-data', { credentials: 'same-origin' }).catch(() => null);
  if (!r || !r.ok) { document.body.textContent = ''; return; }
  const D = await r.json();
  const days = D.days;
  const hidden = new Set((D.hidden || []).map(String));
  // Posts sent as a channel are not an author of their own: they are never in a top.
  const channels = new Set((D.channels || []).map(String));
  const key = (ms) => { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const parse = (k) => { const p = k.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]).getTime(); };
  const dayKeys = Object.keys(days).sort();
  // The first day of the data to yesterday: today is not counted yet.
  const last = key(Date.now() - DAY);
  const first = dayKeys.length && dayKeys[0] < last ? dayKeys[0] : last;
  const back = (n) => { const k = key(parse(last) - (n - 1) * DAY); return k < first ? first : k; };
  const PERIODS = [['all', T.all], ['y1', T.y1], ['d31', T.d31], ['d7', T.d7], ['yest', T.yest], ['custom', T.custom]];
  const range = (p) => (p === 'all' ? [first, last] : p === 'y1' ? [back(365), last] : p === 'd31' ? [back(31), last] : p === 'd7' ? [back(7), last] : [last, last]);
  const rx = D.rx || { lm: {}, ml: {}, co: {}, liked: {} }; // reaction tops of the viewer, all time: put on his messages per reactor, put by him per author, messages liked by both him and a person
  const liked = rx.liked || {};
  // All messages of each person, all time (the base of My likes).
  const written = {};
  for (const k of dayKeys) for (const id of Object.keys(days[k].m)) written[id] = (written[id] || 0) + days[k].m[id][0];
  // A reaction top ranks by a share, not by a count: [count, base] (see render for the order).
  const SMOOTH = 10;
  const MIN_BASE = 50;
  const MIN_LIKES = 10; // a reaction top leaves out people whose first number is smaller
  const shares = (src, base) => {
    const out = {};
    for (const id of Object.keys(src)) { const n = src[id]; out[id] = [n, Math.max(n, base(id, n))]; }
    return out;
  };
  // Tops 7-9: the same as 4-6, but a reaction on a message with N reactors weighs 1/log2(N + 1) (a message without reactions weighs 1).
  // [weighted count, weighted base, count, base]: the people are chosen by the plain numbers, as in tops 4-6, and ordered by the weighted share.
  const w = rx.w || { lm: {}, ml: {}, co: {}, liked: {}, auth: {}, authN: {} };
  const weighted = (plain, src, baseW, base) => {
    const out = {};
    for (const id of Object.keys(src)) {
      const n = (plain || {})[id] || 0;
      const x = src[id];
      out[id] = [x, Math.max(x, baseW(id, x)), n, Math.max(n, base(id, n))];
    }
    return out;
  };
  // 12.345 → «12,3».
  const one = (x) => x.toFixed(1).replace('.', ',');
  const names = D.usernames || {};
  // A person who never wrote in the chat is named from the lists of reactors.
  const name = (id) => D.members[id] || (D.rx && D.rx.names && D.rx.names[id]) || id;
  // «Name (@username)»: only «(@username)» is a link to the Telegram profile (a tap on the rest of the row marks the person, see top).
  const who = (id) => esc(name(id)) + (/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(names[id] || '') ? ' <a class="rq" href="https://t.me/' + names[id] + '" target="_blank" rel="noopener noreferrer">(@' + names[id] + ')</a>' : '');

  function figures(from, to) {
    const msgs = {};
    const active = {};
    let all = 0;
    for (const k of dayKeys) {
      if (k < from || k > to) continue;
      const d = days[k];
      all += d.t;
      for (const id of Object.keys(d.m)) {
        if (left(id)) continue;
        const n = d.m[id][0];
        if (!n) continue;
        msgs[id] = (msgs[id] || 0) + n;
        active[id] = (active[id] || 0) + 1;
      }
    }
    // Reaction tops (all time): the people are left out by the same rules as in the other tops.
    const pick = (src) => {
      const out = {};
      for (const id of Object.keys(src || {})) if (!(id === '?' || left(id))) out[id] = src[id];
      return out;
    };
    // My likes: of all messages of the person, how many the viewer liked. Likes on my messages: of all messages the person liked, how many were the viewer's.
    // Common likes: of all messages that either of the two liked, how many both liked.
    const mine = liked[D.me] || 0;
    return { msgs: msgs, active: active, all: all,
      mine: shares(pick(rx.ml), (id) => written[id] || 0),
      onme: shares(pick(rx.lm), (id) => liked[id] || 0),
      common: shares(pick(rx.co), (id, n) => mine + (liked[id] || 0) - n),
      mineW: weighted(rx.ml, pick(w.ml), (id) => (w.auth[id] || 0) + Math.max(0, (written[id] || 0) - (w.authN[id] || 0)), (id) => written[id] || 0),
      onmeW: weighted(rx.lm, pick(w.lm), (id) => w.liked[id] || 0, (id) => liked[id] || 0),
      commonW: weighted(rx.co, pick(w.co), (id, x) => (w.liked[D.me] || 0) + (w.liked[id] || 0) - x, (id, n) => mine + (liked[id] || 0) - n) };
  }

  // The most liked messages of a person (all, and without a photo or a video), loaded once when the person is chosen.
  const posts = {};
  let postLink = '';
  // Where a post opens: in Air purifier for a person signed in to it on this device (one second tab, reused: the next posts are sent to it),
  // else in Telegram (t.me).
  const inApp = await fetch('/api/me', { credentials: 'same-origin' }).then((r) => r.ok).catch(() => false);
  const jump = 'BroadcastChannel' in window ? new BroadcastChannel('air-purifier-jump') : null;
  let appTab = null;
  const postHref = (id) => (inApp ? '/#m=' + id : postLink + id);
  const openPost = (id) => {
    if (appTab && !appTab.closed && jump) { jump.postMessage({ m: id }); appTab.focus(); return; }
    appTab = window.open('/#m=' + id, 'air-purifier-app');
  };
  let withPhotos = false;
  async function loadPosts(id) {
    if (posts[id]) return;
    const r = await fetch('/api/stats-posts?a=' + encodeURIComponent(id), { credentials: 'same-origin' }).catch(() => null);
    const p = r && r.ok ? await r.json() : { posts: [] };
    postLink = p.link || postLink;
    posts[id] = { all: Array.isArray(p.posts) ? p.posts : [], plain: Array.isArray(p.plain) ? p.plain : [] };
  }
  function postsHtml(id) {
    let h = '<div class="posts">';
    for (const p of (posts[id] && posts[id][withPhotos ? 'all' : 'plain']) || []) {
      const d = p[1].split('-');
      const line = '<span class="pd">' + d[2] + '.' + d[1] + '.' + d[0] + '</span><span class="pt">' + esc(p[3]) + '</span><span class="pn">' + p[2] + '</span>';
      const ok = postLink && /^[0-9]+$/.test(String(p[0]));
      const target = inApp ? ' data-m="' + p[0] + '"' : ' target="_blank" rel="noopener noreferrer"';
      h += ok ? '<a class="p" href="' + esc(postHref(p[0])) + '"' + target + '>' + line + '</a>' : '<div class="p">' + line + '</div>';
    }
    return h + '</div>';
  }

  // The most liked messages of anyone in the chat (hidden people only with «show hidden»): a name field with the members as suggestions, then the person's posts.
  // A name that two people share gets the username in brackets, so every suggestion is one person.
  function postsBox(box) {
    const seen = {};
    for (const id of Object.keys(D.members)) seen[name(id)] = (seen[name(id)] || 0) + 1;
    const label = (id) => (seen[name(id)] > 1 && names[id] ? name(id) + ' (@' + names[id] + ')' : name(id));
    let byLabel = {};
    box.innerHTML = '<h2 class="th">' + esc(T.topPosts) + '</h2><div class="tip">' + esc(T.tipPosts) + '</div><div class="row"><label><input class="wp" type="checkbox">' + esc(T.withPhotos) + '</label></div><div class="row"><label><input class="ss" type="checkbox"' + (D.sadShare ? ' checked' : '') + '>' + esc(T.shareSad) + '</label></div><div class="nw"><input class="pq" autocomplete="off" placeholder="' + esc(T.namePrompt) + '"><div class="nl" hidden></div></div><div class="pl"></div>';
    // The names to choose from: the same people as in the other tops (the two checkboxes above work here too).
    // A tap on the field opens the whole list (also when a name is chosen); typing narrows it (by name or username, with or without @); a tap on a name shows the posts.
    const q = box.querySelector('.pq');
    const list = box.querySelector('.nl');
    let labels = [];
    const open = (part) => {
      const p = part.trim().toLowerCase();
      let h = '';
      for (const l of labels) if (!p || nameMatch(l, p) || nameMatch(names[byLabel[l]] || '', p)) h += '<div class="ni">' + esc(l) + '</div>';
      list.innerHTML = h;
      list.hidden = !h;
    };
    const choose = async (l) => {
      q.value = l;
      list.hidden = true;
      q.blur();
      const id = byLabel[l];
      const out = box.querySelector('.pl');
      if (!id) { out.innerHTML = ''; return; }
      await loadPosts(id);
      if (byLabel[q.value] === id) out.innerHTML = postsHtml(id);
    };
    const fill = () => {
      byLabel = {};
      for (const id of Object.keys(D.members)) if (!left(id)) byLabel[label(id)] = id;
      // The most writing people first (all time); equal counts by name.
      labels = Object.keys(byLabel).sort((a, b) => (written[byLabel[b]] || 0) - (written[byLabel[a]] || 0) || a.localeCompare(b));
      if (q.value && !byLabel[q.value]) { q.value = ''; box.querySelector('.pl').innerHTML = ''; }
    };
    q.addEventListener('focus', () => open(''));
    q.addEventListener('click', () => { if (list.hidden) open(''); });
    q.addEventListener('input', () => open(q.value));
    q.addEventListener('keydown', (e) => { if (e.key === 'Escape') { list.hidden = true; q.blur(); } });
    q.addEventListener('blur', () => setTimeout(() => { list.hidden = true; }, 150));
    // mousedown keeps the field from losing focus before the tap on a name is seen.
    list.addEventListener('mousedown', (e) => e.preventDefault());
    list.addEventListener('click', (e) => { const it = e.target.closest('.ni'); if (it) choose(it.textContent); });
    box.querySelector('.pl').addEventListener('click', (e) => {
      const a = e.target.closest('a[data-m]');
      if (!a) return;
      e.preventDefault();
      openPost(Number(a.dataset.m));
    });
    fill();
    renders.push(fill);
    box.querySelector('.th').addEventListener('click', () => { const t = box.querySelector('.tip'); t.hidden = !t.hidden; });
    // Without the checkbox the posts with a photo or a video are left out.
    // The viewer's own permission: with it his posts with sad reactions are shown to everyone, him too. The server keeps it.
    box.querySelector('.ss').addEventListener('change', async (e) => {
      const want = e.target.checked;
      const r = await fetch('/api/stats-sad-share', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on: want }) }).catch(() => null);
      const d = r && r.ok ? await r.json().catch(() => null) : null;
      e.target.checked = d ? !!d.on : !want;
      delete posts[String(D.me)];
      const id = byLabel[q.value];
      if (id === String(D.me)) { await loadPosts(id); if (byLabel[q.value] === id) box.querySelector('.pl').innerHTML = postsHtml(id); }
    });
    box.querySelector('.wp').addEventListener('change', (e) => {
      withPhotos = e.target.checked;
      const id = byLabel[q.value];
      if (id && posts[id]) box.querySelector('.pl').innerHTML = postsHtml(id);
    });
  }

  // The checkboxes above all the tops: the first adds the viewer's hidden people to every top.
  let showHidden = false;
  // The second one leaves only the people in the chat now (the list comes from /admin; without it the checkbox changes nothing).
  let onlyNow = false;
  const inChat = Array.isArray(D.inChat) ? new Set(D.inChat.map(String)) : null;
  const left = (id) => channels.has(id) || (hidden.has(id) && !showHidden) || (onlyNow && inChat && !inChat.has(id));
  const renders = [];
  // A tap on a bar marks the person lime in all the tops (one person at a time; a second tap takes the mark off; the viewer's own purple bar is not marked).
  // At first the first person of top 1 is marked (the next one when that is the viewer).
  let marked = null;
  let markedSet = false;

  // Under tops 4-6: what the first ten people of the top recommended or praised in the chat (hidden people never), in three tabs.
  // The worker counts it for the ids the page sends; the lists are asked for again only when the ten change.
  const RECS = {};
  const REC_TABS = [['read', T.recRead], ['watch', T.recWatch], ['listen', T.recListen]];
  function recBox(box, title, kind) {
    let tab = 'read';
    let lists = null; // null: not loaded; false: the history is still being read
    let asked = null;
    const draw = () => {
      let h = '<h2>' + esc(title) + '</h2><div class="chips">';
      for (const t of REC_TABS) h += '<button class="chip' + (t[0] === tab ? ' on' : '') + '" data-t="' + t[0] + '">' + esc(t[1]) + '</button>';
      h += '</div><div class="rl">';
      if (lists === false) h += '<div class="re">' + esc(T.recWait) + '</div>';
      else if (lists) {
        const l = Array.isArray(lists[tab]) ? lists[tab] : [];
        if (!l.length) h += '<div class="re">' + esc(T.recNone) + '</div>';
        for (const x of l) h += '<div class="p"><span class="pt" title="' + esc(x[0]) + '">' + esc(x[0]) + '</span><span class="pn">' + esc(x[1]) + '</span></div>';
      }
      box.innerHTML = h + '</div>';
    };
    box.addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (!b) return; tab = b.dataset.t; draw(); });
    draw();
    RECS[kind] = async (ids) => {
      const k = ids.join(',');
      if (k === asked) return;
      asked = k;
      lists = null;
      draw();
      const get = async () => {
        const r = await fetch('/api/stats-recs', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: kind, ids: ids }) }).catch(() => null);
        return r && r.ok ? await r.json().catch(() => null) : null;
      };
      // A failed request is sent again after 5, 20 and 60 seconds; then the window stays empty.
      let d = await get();
      for (const wait of [5000, 20000, 60000]) {
        if (d || asked !== k) break;
        await new Promise((res) => setTimeout(res, wait));
        if (asked === k) d = await get();
      }
      if (asked !== k) return;
      lists = d ? (d.done ? d.lists || {} : false) : null;
      draw();
    };
  }

  // One top: its own period and its own date fields.
  function top(box, title, kind) {
    const perDay = kind === 'avg';
    const dated = kind === 'msgs' || kind === 'avg'; // the reaction tops are always for all time
    let tip = true; // the window under the title that says how the top is counted (open at first, a tap on the title closes it)
    let period = 'all';
    let from = first;
    let to = last;
    function render() {
      const f = figures(from, to);
      const o = {};
      if (kind === 'msgs' || kind === 'avg') for (const id of Object.keys(f.msgs)) o[id] = perDay ? f.msgs[id] / f.active[id] : f.msgs[id];
      // My likes and Likes on my messages: only people with at least 50 messages (likes), in the order of the share shown.
      // Common likes: the order adds 10 to the base, so that 1 of 1 does not come first.
      // Tops 7-9 check the plain numbers (the last two) and order by the weighted ones.
      else for (const id of Object.keys(f[kind])) {
        const s = f[kind][id];
        const pl = s.length > 2 ? s.slice(2) : s;
        if (pl[0] < MIN_LIKES) continue;
        if (kind === 'common' || kind === 'commonW') o[id] = s[0] / (s[1] + SMOOTH);
        else if (pl[1] >= MIN_BASE) o[id] = s[0] / s[1];
      }
      const order = Object.keys(o).sort((a, b) => o[b] - o[a]);
      const ids = order.slice(0, 20);
      if (RECS[kind]) RECS[kind](order.filter((id) => !hidden.has(id)).slice(0, 10));
      if (!markedSet && kind === 'msgs') { markedSet = true; marked = ids.find((id) => String(id) !== String(D.me)) ?? null; if (marked !== null) marked = String(marked); }
      const max = ids.length ? o[ids[0]] : 1;
      let h = '<h2 class="th">' + esc(title) + '</h2>' + (tip ? '<div class="tip">' + esc(TIPS[kind]) + '</div>' : '');
      if (dated) {
        h += '<div class="chips">';
        for (const p of PERIODS) h += '<button class="chip' + (p[0] === period ? ' on' : '') + '" data-p="' + p[0] + '">' + esc(p[1]) + '</button>';
        h += '</div>';
      }
      if (dated && period === 'custom') {
        h += '<div class="dates"><label>' + esc(T.from) + '<input class="df" type="date" min="' + first + '" max="' + last + '" value="' + from + '"></label>';
        h += '<label>' + esc(T.to) + '<input class="dt" type="date" min="' + first + '" max="' + last + '" value="' + to + '"></label></div>';
      }
      ids.forEach((id, i) => {
        const s = dated ? null : f[kind][id];
        // A reaction top shows the share itself and what it is made of: «66,7% (20/30)».
        // Tops 7-9: the weighted sums with one decimal, «20,3% (12,4/61,0)».
        const v = s ? pct(s[0] / s[1]) + ' <span class="rq">(' + (s.length > 2 ? one(s[0]) + '/' + one(s[1]) : s[0] + '/' + s[1]) + ')</span>' : perDay ? Math.round(o[id]) : o[id];
        const pc = kind === 'msgs' && f.all ? pct(o[id] / f.all) : '';
        h += '<div class="r" data-id="' + esc(id) + '"><div class="rh"><span class="rn">' + (i + 1) + '. ' + who(id) + '</span><span class="rp">' + pc + '</span><span class="rv">' + v + '</span></div>';
        h += '<div class="bt"><div class="bf' + (String(id) === String(D.me) ? ' me' : String(id) === marked ? ' mk' : '') + '" style="width:' + Math.max(1, Math.round((o[id] / max) * 100)) + '%"></div></div></div>';
      });
      box.innerHTML = h;
    }
    box.addEventListener('click', (e) => {
      if (e.target.closest('.th')) { tip = !tip; render(); return; }
      // A tap on a row (its number, name, figures or bar), but not on «(@username)», marks the person.
      const row = !e.target.closest('a') && e.target.closest('.r');
      if (row) {
        const id = row.dataset.id;
        if (id === String(D.me)) return;
        marked = marked === id ? null : id;
        for (const r of renders) r();
        return;
      }
      const b = e.target.closest('.chip');
      if (!b) return;
      period = b.dataset.p;
      // Custom starts from the first message to yesterday; the other periods set both dates.
      if (period === 'custom') { from = first; to = last; } else { const rg = range(period); from = rg[0]; to = rg[1]; }
      render();
    });
    box.addEventListener('change', (e) => {
      const t = e.target;
      if (t.classList.contains('df') || t.classList.contains('dt')) {
        // The start is not before the first message and the end not after yesterday; the start is not after the end.
        const isFrom = t.classList.contains('df');
        let v = t.value || (isFrom ? first : last);
        if (v < first) v = first;
        if (v > last) v = last;
        if (isFrom) { from = v; if (from > to) to = from; } else { to = v; if (from > to) from = to; }
      } else return;
      render();
    });
    renders.push(render);
    render();
  }

  const TIPS = { msgs: T.tipMsgs, avg: T.tipAvg, mine: T.tipMine, onme: T.tipOnMe, common: T.tipCommon, mineW: T.tipMineW, onmeW: T.tipOnMeW, commonW: T.tipCommonW };
  document.title = T.title;
  $('#h').textContent = T.title;
  // Tops 4-6 are made for the viewer alone (only his rows come from the worker): said under the title, with his name.
  if (D.rx) $('#hid').insertAdjacentHTML('beforebegin', '<div class="it">' + esc(T.mine46(name(D.me))) + '</div>');
  $('#hid').innerHTML = '<label><input class="sh" type="checkbox">' + esc(T.showHidden) + '</label><label><input class="on" type="checkbox">' + esc(T.onlyNow) + '</label>';
  $('#hid .sh').addEventListener('change', (e) => { showHidden = e.target.checked; for (const r of renders) r(); });
  $('#hid .on').addEventListener('change', (e) => { onlyNow = e.target.checked; for (const r of renders) r(); });
  top($('#top1'), T.topMsgs, 'msgs');
  top($('#top2'), T.topAvg, 'avg');
  if (D.rx) {
    recBox($('#rec3'), T.recMine, 'mine');
    recBox($('#rec4'), T.recOnMe, 'onme');
    recBox($('#rec5'), T.recCommon, 'common');
    top($('#top3'), T.topMine, 'mine');
    top($('#top4'), T.topOnMe, 'onme');
    top($('#top5'), T.topCommon, 'common');
    postsBox($('#top6'));
  }
  // Tops 7-9 are shown once the weighted reactions are collected.
  if (D.rx && D.rx.w) {
    top($('#top7'), T.topMineW, 'mineW');
    top($('#top8'), T.topOnMeW, 'onmeW');
    top($('#top9'), T.topCommonW, 'commonW');
  } else for (const n of [7, 8, 9]) $('#top' + n).remove();
  if (!D.rx) for (const n of [3, 4, 5, 6]) { const b = $('#top' + n); (b.parentElement.classList.contains('col') ? b.parentElement : b).remove(); }
  // The open explanations of one row are as tall as the tallest of them, so the bars of the row start at one height.
  // Done again after every change of the tops (they are drawn anew) and of the window width; a closed explanation is left out.
  let frame = 0;
  const alignTips = () => {
    const rows = {};
    for (const t of document.querySelectorAll('.tip')) {
      t.style.minHeight = '';
      if (t.hidden) continue;
      const y = Math.round(t.closest('.box').getBoundingClientRect().top + scrollY);
      (rows[y] = rows[y] || []).push(t);
    }
    for (const y of Object.keys(rows)) {
      const r = rows[y];
      if (r.length < 2) continue;
      const h = Math.max(...r.map((t) => t.offsetHeight));
      for (const t of r) t.style.minHeight = h + 'px';
    }
    // A recommendations window is as tall as the top above it; its list scrolls inside.
    for (const b of document.querySelectorAll('.rec')) b.style.height = b.previousElementSibling.offsetHeight + 'px';
  };
  const align = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(alignTips); };
  new MutationObserver(align).observe($('main'), { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
  addEventListener('resize', align);
  align();
})();
`;

export function statsHtml(nonce) {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Статистика</title><style>${STATS_CSS}</style></head><body><main>
<h1 id="h"></h1>
<div class="row hid" id="hid"></div>
<div class="tops"><div class="box" id="top1"></div>
<div class="box" id="top2"></div>
<div class="box" id="top6"></div>
<div class="col"><div class="box" id="top3"></div><div class="box rec" id="rec3"></div></div><div class="col"><div class="box" id="top4"></div><div class="box rec" id="rec4"></div></div><div class="col"><div class="box" id="top5"></div><div class="box rec" id="rec5"></div></div>
<div class="box" id="top7"></div><div class="box" id="top8"></div><div class="box" id="top9"></div></div>
</main><script nonce="${nonce}">${STATS_JS}</script></body></html>`;
}
