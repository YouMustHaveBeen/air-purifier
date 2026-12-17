// The rules of what is hidden: the hidden people, the reply chain switch and the list of people whose replies stay visible.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k), get length() { return mem.size; }, key: (i) => [...mem.keys()][i] };
const { build } = await import('esbuild');
const out = await build({ entryPoints: [new URL('../src/filter.js', import.meta.url).pathname], bundle: true, format: 'esm', write: false, define: { 'import.meta.env': '{}' } });
const F = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`);

const msg = (id, user, reply = 0, text = 'x') => ({
  className: 'Message', id, date: 1800000000 + id, message: text, out: false, fromId: { userId: BigInt(user) },
  replyTo: reply ? { className: 'MessageReplyHeader', replyToMsgId: reply } : null,
});
// 1: hidden person H(7); 2: A(8) answers 1; 3: B(9) answers 2; 4: W(5) answers 1; 5: B answers 4; 6: C(6) answers 3; 7: plain message
F.add([msg(1, 7), msg(2, 8, 1), msg(3, 9, 2), msg(4, 5, 1), msg(5, 9, 4), msg(6, 6, 3), msg(7, 6)]);
const hidden = () => [1, 2, 3, 4, 5, 6, 7].filter((id) => F.isHidden(id));

test('by default only the direct replies to a hidden message are hidden', () => {
  F.setHiddenUsers(['7']);
  assert.deepEqual(hidden(), [1, 2, 4]);
});

test('with the chain switch on the whole chain below a hidden message is hidden', () => {
  F.setHideChains(true);
  assert.deepEqual(hidden(), [1, 2, 3, 4, 5, 6]);
});

test('a reply of a person from the list is visible, and so is everything below it', () => {
  F.setShowUsers(['5']);
  assert.deepEqual(hidden(), [1, 2, 3, 6]);
  // The counters still count it as a hidden reply.
  assert.equal(F.isHiddenRaw(4), true);
  assert.equal(F.isHiddenRaw(5), true);
});

test('with the chain switch off only the direct replies to a hidden message are hidden', () => {
  F.setHideChains(false);
  assert.deepEqual(hidden(), [1, 2]);
  F.setShowUsers(['8']);
  assert.deepEqual(hidden(), [1, 4]);
  F.setShowUsers([]);
  F.setHideChains(true);
  assert.deepEqual(hidden(), [1, 2, 3, 4, 5, 6]);
});

test('with «hide replies» off only the hidden person\'s own message is hidden', () => {
  F.setHideReplies(false);
  assert.deepEqual(hidden(), [1]);
  F.setHideReplies(true);
  assert.deepEqual(hidden(), [1, 2, 3, 4, 5, 6]);
});

test('counters: a mention in a hidden reply counts for @, a hidden person\'s own does not; a visible reply from the list counts for ⌄ and @', () => {
  F.setHideChains(false);
  F.setShowUsers(['5']);
  // 21: hidden person H, mentions me; 22: A answers it and mentions me (hidden reply); 23: W from the list answers it and mentions me.
  const mine = (id, user, reply, m) => ({ ...msg(id, user, reply), mentioned: m });
  F.add([mine(21, 7, 0, true), mine(22, 8, 21, true), mine(23, 5, 21, true)]);
  const c = F.counters();
  assert.equal(c.mentions.includes(21), false);
  assert.equal(c.mentions.includes(22), true);
  assert.equal(c.mentions.includes(23), true);
  assert.equal(c.unread.includes(22), false);
  assert.equal(c.unread.includes(23), true);
  assert.equal(c.hrIds.includes(23), true);
});

test('the people from the list are not put under a mask', () => {
  F.setMaskWords(['x']);
  assert.equal(F.isMasked(7), true);
  F.setShowUsers(['6']);
  assert.equal(F.isMasked(7), false);
  // A search result that is not in the cache is looked at by its own text (and the same list).
  F.setMaskWords(['слон']);
  assert.equal(F.isMaskedMessage(msg(901, 8, 0, 'видел слонов вчера')), true);
  assert.equal(F.isMaskedMessage(msg(902, 8, 0, 'видел кота')), false);
  assert.equal(F.isMaskedMessage({ ...msg(903, 8, 0, 'слон'), out: true }), false);
  assert.equal(F.isMaskedMessage(msg(904, 6, 0, 'слон')), false); // 6 is on the «show replies» list
  F.setMaskWords([]);
  F.setShowUsers([]);
});

test('Recent top authors do not count the linked channel posts (forwarded in), but count a person writing as his own channel', () => {
  const ch = (id) => ({ className: 'Message', id, date: 1800000000 + id, message: 'x', out: false, fromId: { className: 'PeerChannel', channelId: 99n }, fwdFrom: { channelPost: 5 }, replyTo: null });
  F.add([ch(31), ch(32), ch(33), msg(34, 6)]);
  const r = F.periodStats(1800000000, 1800001000, '55');
  assert.equal(r.tops.some(([a]) => a === '99'), false);
  assert.equal(r.tops.some(([a]) => a === '6'), true);
  // A person writing as his own channel (no forward header) is counted.
  F.add([51, 52, 53, 54, 55, 56, 57].map((id) => ({ className: 'Message', id, date: 1800000000 + id, message: 'x', out: false, fromId: { className: 'PeerChannel', channelId: 77n }, replyTo: null })));
  assert.equal(F.periodStats(1800000000, 1800001000, '55').tops.some(([a]) => a === '77'), true);
  // The chat itself (the admin posting as the group) is still counted.
  F.add([41, 42, 43, 44, 45, 46].map((id) => ({ className: 'Message', id, date: 1800000000 + id, message: 'x', out: false, fromId: { className: 'PeerChannel', channelId: 55n }, replyTo: null })));
  assert.equal(F.periodStats(1800000000, 1800001000, '55').tops.some(([a]) => a === '55'), true);
});

test('a message sent as the group (no author number) is the chat itself for the hidden and «show replies» lists', () => {
  mem.set('bc_peer', JSON.stringify({ t: 'channel', id: '900', h: '1' }));
  F.setHideChains(false);
  F.setHideReplies(true);
  F.setHiddenUsers(['7']);
  F.setShowUsers([]);
  const asGroup = (id, reply) => ({ className: 'Message', id, date: 1800000000 + id, message: 'x', out: false, fromId: null, replyTo: { className: 'MessageReplyHeader', replyToMsgId: reply } });
  F.add([msg(61, 7), asGroup(62, 61)]);
  assert.equal(F.isHidden(62), true);
  F.setShowUsers(['900']);
  assert.equal(F.isHidden(62), false);
  F.setShowUsers([]);
  F.setHiddenUsers(['900']);
  F.add([msg(63, 6), asGroup(64, 63)]);
  assert.equal(F.isHidden(64), true);
});
