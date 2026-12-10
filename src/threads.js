// Finds chat messages that answer a hidden person without being a Telegram reply, by asking the AI (through the worker,
// which holds the key). Only messages shortly after a hidden person's message are asked about, one request each.
import * as F from './filter.js';
import * as shared from './shared.js';

const SCENE = 15; // how many messages before the asked one go along as context
const PER_RUN = 60; // most requests in one pass
const TEXT_MAX = 400;

let nameOf = () => '';
let senderFor = () => '';
let onChange = () => {};
let running = false;
let again = false;
let broken = false; // the worker has no key: stop asking until the page is reloaded
const failed = new Set(); // asked and not answered in this session; asked again after a reload

export function init(opts) {
  ({ nameOf, senderFor, onChange } = opts);
}

export const enabled = F.aiEnabled;

// What the next answers are measured against: hidden messages only (a masked one does not start the count again).
const isAnchor = (m) => F.isHidden(m.id);

function line(m) {
  const pid = F.parentId(m);
  return { id: m.id, name: (nameOf(senderFor(m)) || '?').slice(0, 80), text: (m.message || '').slice(0, TEXT_MAX), reply: pid || 0 };
}

// Messages to ask about: with text (a photo or video without a caption tells the model nothing), new, not a Telegram reply, not decided yet, with a hidden person's message among the 15 before.
function candidates() {
  const since = F.aiSince();
  const dayAgo = Date.now() / 1000 - 86400;
  const ids = F.timelineIds();
  const out = [];
  for (let i = 0; i < ids.length; i++) {
    const m = F.get(ids[i]);
    if (!m || m.className !== 'Message' || !m.message || m.out || m.id <= since || F.parentId(m) || F.isHidden(m.id)) continue;
    if (F.aiVerdict(m.id) !== undefined || failed.has(m.id)) continue;
    if (m.id <= F.state.readMax && m.date < dayAgo) continue;
    const before = ids.slice(Math.max(0, i - SCENE), i).map((id) => F.get(id)).filter((x) => x && x.className === 'Message');
    if (before.some(isAnchor)) out.push({ m, before });
  }
  return out;
}

async function ask(target, before) {
  const lines = [...before.map(line), line(target)];
  const r = await fetch('/api/ai', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target: target.id, lines }) });
  if (r.status === 503) { broken = true; throw new Error('no key'); }
  if (!r.ok) throw new Error('status ' + r.status);
  return (await r.json()).answer;
}

// Looks at the new messages one after another, so a verdict can serve as the hidden message for the next one.
export async function check() {
  if (!enabled() || broken) return;
  if (running) { again = true; return; }
  running = true;
  try {
    let done = 0;
    let changed = false;
    for (;;) {
      const next = candidates()[0];
      if (!next || done++ >= PER_RUN) break;
      const { m, before } = next;
      try {
        const answer = await ask(m, before);
        const target = answer ? F.get(answer) : null;
        const yes = !!target && answer < m.id && isAnchor(target);
        F.setAiVerdict(m.id, yes);
        changed = true;
      } catch {
        failed.add(m.id);
        if (broken) break;
      }
    }
    if (changed) { shared.saveAiVerdicts(); onChange(); }
  } finally {
    running = false;
    if (again) { again = false; check(); }
  }
}
