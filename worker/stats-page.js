// The Statistics page, served by the worker to chat members who came through a /stats link (see index.js).
// It is plain HTML with one inline script (no template literals inside, so the whole page can sit in one string).
// Data comes from /api/stats-data: { members: {id: name}, days: {'YYYY-MM-DD': {t, m: {id: [messages, replies]}}}, me: author id of the viewer,
// hidden: ids the viewer himself hides, channels: ids of channels that posted (never counted in a top),
// rx: the viewer's reaction tops (lm, ml, co) and liked: { id: messages the person reacted to } }.
// The chat's own posts (the admin, who posts and reacts as the chat) are a person like everyone else.

export const STATS_CSS = `
*{box-sizing:border-box}
body{margin:0;background:#f2f3f5;color:#222;font-family:Roboto,-apple-system,"Segoe UI",Arial,sans-serif;font-size:13px}
main{padding:12px 16px 40px}
.tops{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;align-items:stretch}
@media(min-width:1100px){.tops{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(max-width:760px){.tops{grid-template-columns:1fr}}
h1{font-size:18px;font-weight:500;margin:8px 0 4px}
.row.hid{margin:0 0 12px;flex-direction:column;align-items:flex-start;gap:4px}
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
.th{cursor:pointer}.tip{margin:-4px 0 8px;padding:6px 8px;background:#f6f7f9;border-radius:8px;font-size:12px;line-height:1.4;color:#444}
.pq{width:100%;border:1px solid #d5dade;border-radius:8px;padding:8px 10px;font:inherit;font-size:13px}.pl{margin-top:8px}.posts{margin:0;padding:0;padding:6px 8px;background:#f6f7f9;border-radius:8px}.ph{font-weight:500;margin-bottom:4px}.p{display:flex;gap:8px;padding:3px 0;color:inherit;text-decoration:none;border-top:1px solid #eceef1}.p:first-of-type{border-top:0}.pd{color:#888;flex:none}.pt{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.pn{flex:none;font-weight:500}.rn a{color:inherit;text-decoration:none}.rn a:hover{text-decoration:underline}.rn{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rp{width:40px;text-align:right;color:#8a9399;font-size:11px}
.rv{min-width:48px;text-align:right;font-weight:500;white-space:nowrap}
.rq{color:#8a9399;font-size:11px;font-weight:400}
.bt{height:6px;background:#e8eaed;border-radius:4px;margin-top:3px}
.bf{height:100%;background:#4a90d9;border-radius:5px}.bf.me{background:#9ccc3d}
.pq::placeholder{color:#a0a7ad}.foot{margin:20px 0 0;color:#666;text-align:center}
`;

export const STATS_JS = `
(async () => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const DAY = 86400000;
  const T = { title: 'Статистика', from: 'С', to: 'По', showHidden: 'Показывать скрытых', onlyNow: 'Показывать только тех, кто в чате сейчас', topMsgs: '1. Всего сообщений в чате', topAvg: '2. В среднем сообщений в день', topMine: '4. Мои лайки', topOnMe: '5. Лайки на мои сообщения', topCommon: '6. Общие лайки', topPosts: '3. Топ-20 постов по лайкам', namePrompt: 'введите имя',
    all: 'За все время', y1: '365 дней', d31: '31 день', d7: '7 дней', yest: 'Вчера', custom: 'Свой период',
    // What the window under a top's title says about how the top is counted.
    tipMsgs: 'Сколько сообщений человек написал за выбранный период. Процент: доля от всех сообщений чата за этот период.',
    tipAvg: 'Сообщения человека за период, деленные на число дней, когда этот человек писал. Дни без сообщений этого человека не считаются.',
    tipMine: 'Доля сообщений каждого человека, отмеченных твоим лайком. Учитываются люди, у которых не меньше 50 сообщений и не меньше 10 твоих лайков.',
    tipOnMe: 'Какая доля лайков каждого человека досталась твоим сообщениям. Учитываются люди, которые поставили не меньше 50 лайков, из них не меньше 10 на твои сообщения.',
    tipPosts: '20 сообщений выбранного человека, на которые поставили больше всего реакций, за все время. Справа число реакций, нажатие открывает сообщение в Telegram.',
    foot: 'Если что-то еще интересно, пишите, могу прикрутить.',
    tipCommon: 'Сообщения, которые лайкнули вы оба, из всех сообщений, которые лайкнул хотя бы один из вас. Посты канала и лайки на свои сообщения не считаются. Учитываются люди, с которыми у тебя не меньше 10 общих лайков.' };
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
  const names = D.usernames || {};
  // A person who never wrote in the chat is named from the lists of reactors.
  const name = (id) => D.members[id] || (D.rx && D.rx.names && D.rx.names[id]) || id;
  // «Name (@username)» is a link to the Telegram profile for everyone who has a username.
  const who = (id) => (/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(names[id] || '') ? '<a href="https://t.me/' + names[id] + '" target="_blank" rel="noopener noreferrer">' + esc(name(id)) + ' <span class="rq">(@' + names[id] + ')</span></a>' : esc(name(id)));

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
      common: shares(pick(rx.co), (id, n) => mine + (liked[id] || 0) - n) };
  }

  // The most liked messages of a person, loaded once when a bar of a reaction top is tapped.
  const posts = {};
  let postLink = '';
  async function loadPosts(id) {
    if (posts[id]) return;
    const r = await fetch('/api/stats-posts?a=' + encodeURIComponent(id), { credentials: 'same-origin' }).catch(() => null);
    const p = r && r.ok ? await r.json() : { posts: [] };
    postLink = p.link || postLink;
    posts[id] = Array.isArray(p.posts) ? p.posts : [];
  }
  function postsHtml(id) {
    let h = '<div class="posts">';
    for (const p of posts[id] || []) {
      const d = p[1].split('-');
      const line = '<span class="pd">' + d[2] + '.' + d[1] + '.' + d[0] + '</span><span class="pt">' + esc(p[3]) + '</span><span class="pn">' + p[2] + '</span>';
      h += postLink && /^[0-9]+$/.test(String(p[0])) ? '<a class="p" href="' + postLink + p[0] + '" target="_blank" rel="noopener noreferrer">' + line + '</a>' : '<div class="p">' + line + '</div>';
    }
    return h + '</div>';
  }

  // The most liked messages of anyone in the chat (hidden people too): a name field with the members as suggestions, then the person's posts.
  // A name that two people share gets the username in brackets, so every suggestion is one person.
  function postsBox(box) {
    const seen = {};
    for (const id of Object.keys(D.members)) seen[name(id)] = (seen[name(id)] || 0) + 1;
    const label = (id) => (seen[name(id)] > 1 && names[id] ? name(id) + ' (@' + names[id] + ')' : name(id));
    let byLabel = {};
    box.innerHTML = '<h2 class="th">' + esc(T.topPosts) + '</h2><div class="tip" hidden>' + esc(T.tipPosts) + '</div><input class="pq" list="pq-list" autocomplete="off" placeholder="' + esc(T.namePrompt) + '"><datalist id="pq-list"></datalist><div class="pl"></div>';
    // The suggestions: everyone, hidden people too; with «only those in the chat now» only them.
    const fill = () => {
      byLabel = {};
      for (const id of Object.keys(D.members)) if (!channels.has(id) && !(onlyNow && inChat && !inChat.has(id))) byLabel[label(id)] = id;
      let h = '';
      for (const l of Object.keys(byLabel).sort((a, b) => a.localeCompare(b))) h += '<option value="' + esc(l) + '"></option>';
      box.querySelector('datalist').innerHTML = h;
      const q = box.querySelector('.pq');
      if (q.value && !byLabel[q.value]) { q.value = ''; box.querySelector('.pl').innerHTML = ''; }
    };
    fill();
    renders.push(fill);
    box.querySelector('.th').addEventListener('click', () => { const t = box.querySelector('.tip'); t.hidden = !t.hidden; });
    box.querySelector('.pq').addEventListener('input', async (e) => {
      const id = byLabel[e.target.value];
      const out = box.querySelector('.pl');
      if (!id) { out.innerHTML = ''; return; }
      await loadPosts(id);
      if (byLabel[e.target.value] === id) out.innerHTML = postsHtml(id);
    });
  }

  // The checkboxes above all the tops: the first adds the viewer's hidden people to every top.
  let showHidden = false;
  // The second one leaves only the people in the chat now (the list comes from /admin; without it the checkbox changes nothing).
  let onlyNow = false;
  const inChat = Array.isArray(D.inChat) ? new Set(D.inChat.map(String)) : null;
  const left = (id) => channels.has(id) || (hidden.has(id) && !showHidden) || (onlyNow && inChat && !inChat.has(id));
  const renders = [];

  // One top: its own period and its own date fields.
  function top(box, title, kind) {
    const perDay = kind === 'avg';
    const dated = kind === 'msgs' || kind === 'avg'; // the reaction tops are always for all time
    let tip = false; // the window under the title that says how the top is counted
    let period = 'all';
    let from = first;
    let to = last;
    function render() {
      const f = figures(from, to);
      const o = {};
      if (kind === 'msgs' || kind === 'avg') for (const id of Object.keys(f.msgs)) o[id] = perDay ? f.msgs[id] / f.active[id] : f.msgs[id];
      // My likes and Likes on my messages: only people with at least 50 messages (likes), in the order of the share shown.
      // Common likes: the order adds 10 to the base, so that 1 of 1 does not come first.
      else for (const id of Object.keys(f[kind])) {
        const s = f[kind][id];
        if (s[0] < MIN_LIKES) continue;
        if (kind === 'common') o[id] = s[0] / (s[1] + SMOOTH);
        else if (s[1] >= MIN_BASE) o[id] = s[0] / s[1];
      }
      const ids = Object.keys(o).sort((a, b) => o[b] - o[a]).slice(0, 20);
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
        const v = s ? pct(s[0] / s[1]) + ' <span class="rq">(' + s[0] + '/' + s[1] + ')</span>' : perDay ? Math.round(o[id]) : o[id];
        const pc = kind === 'msgs' && f.all ? pct(o[id] / f.all) : '';
        h += '<div class="r" data-id="' + esc(id) + '"><div class="rh"><span class="rn">' + (i + 1) + '. ' + who(id) + '</span><span class="rp">' + pc + '</span><span class="rv">' + v + '</span></div>';
        h += '<div class="bt"><div class="bf' + (String(id) === String(D.me) ? ' me' : '') + '" style="width:' + Math.max(1, Math.round((o[id] / max) * 100)) + '%"></div></div></div>';
      });
      box.innerHTML = h;
    }
    box.addEventListener('click', (e) => {
      if (e.target.closest('.th')) { tip = !tip; render(); return; }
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

  const TIPS = { msgs: T.tipMsgs, avg: T.tipAvg, mine: T.tipMine, onme: T.tipOnMe, common: T.tipCommon };
  document.title = T.title;
  $('#h').textContent = T.title;
  $('#foot').textContent = T.foot;
  $('#hid').innerHTML = '<label><input class="sh" type="checkbox">' + esc(T.showHidden) + '</label><label><input class="on" type="checkbox">' + esc(T.onlyNow) + '</label>';
  $('#hid .sh').addEventListener('change', (e) => { showHidden = e.target.checked; for (const r of renders) r(); });
  $('#hid .on').addEventListener('change', (e) => { onlyNow = e.target.checked; for (const r of renders) r(); });
  top($('#top1'), T.topMsgs, 'msgs');
  top($('#top2'), T.topAvg, 'avg');
  if (D.rx) {
    top($('#top3'), T.topMine, 'mine');
    top($('#top4'), T.topOnMe, 'onme');
    top($('#top5'), T.topCommon, 'common');
    postsBox($('#top6'));
  } else for (const n of [3, 4, 5, 6]) $('#top' + n).remove();
})();
`;

export function statsHtml(nonce) {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Статистика</title><style>${STATS_CSS}</style></head><body><main>
<h1 id="h"></h1>
<div class="row hid" id="hid"></div>
<div class="tops"><div class="box" id="top1"></div>
<div class="box" id="top2"></div>
<div class="box" id="top6"></div>
<div class="box" id="top3"></div><div class="box" id="top4"></div><div class="box" id="top5"></div></div>
<p class="foot" id="foot"></p>
</main><script nonce="${nonce}">${STATS_JS}</script></body></html>`;
}
