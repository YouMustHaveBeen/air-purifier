import { test } from 'node:test';
import assert from 'node:assert/strict';

// filter.js keeps its numbers in localStorage: a plain map stands in for it.
const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k), get length() { return mem.size; }, key: (i) => [...mem.keys()][i] };
// filter.js reads import.meta.env (a Vite feature) through config.js: it is bundled with an empty one first.
const { build } = await import('esbuild');
const out = await build({ entryPoints: [new URL('../src/filter.js', import.meta.url).pathname], bundle: true, format: 'esm', write: false, define: { 'import.meta.env': '{}' } });
const F = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`);

const at = (day, h) => Math.floor(new Date(`2026-12-${String(day).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00`).getTime() / 1000);
const msg = (id, date, user, out = false) => ({ className: 'Message', id, date, message: 'x', out, fromId: { userId: BigInt(user) } });

test('the start of the count moves earlier and the share of hidden messages is counted over known days', () => {
  F.setHiddenUsers(['7']);
  F.add([msg(1, at(2, 16), 7), msg(2, at(2, 17), 8), msg(3, at(3, 10), 7), msg(4, at(3, 11), 8), msg(5, at(3, 12), 9, true)]);
  assert.equal(F.hiddenShare(), null);
  assert.equal(F.setStatsSince(at(2, 15)), true);
  assert.equal(F.setStatsSince(at(2, 15)), false); // the same start: nothing changes
  assert.equal(F.statsSince(), at(2, 15));
  F.tally();
  assert.equal(F.totals().hm, 2);
  const s = F.hiddenShare();
  assert.equal(Math.round(s.hm), 40); // 2 of 5
  assert.equal(s.hr, 0);
});

test('a day counted in part is corrected by a larger count, a smaller one does not lower it', () => {
  const before = F.hiddenShare().hm;
  F.tally();
  assert.equal(F.hiddenShare().hm, before);
  const merged = F.mergeStats({ v: 2, since: at(2, 15), n: { hm: 0, hr: 0, mt: 0, mm: 0 }, ids: { hm: [], hr: [], mt: [], mm: [] }, d: { '2026-12-03': { t: 9 } } });
  assert.equal(merged.d['2026-12-03'].t, 9);
  assert.equal(merged.since, at(2, 15));
});

test('a new message that only raises the day total does not ask for a save of the shared file', () => {
  F.add([msg(6, at(3, 13), 8)]);
  assert.equal(F.tally(), false);
  assert.equal(Math.round(F.hiddenShare().hm), 33); // 2 of 6
});

test('the start moved later drops the earlier days, and the start chosen by hand later wins on every device', () => {
  const st = (since, set, d) => ({ v: 2, since, set, n: { hm: 2, hr: 0, mt: 0, mm: 0 }, ids: { hm: [], hr: [], mt: [], mm: [] }, d });
  F.setStats(st(at(2, 15), 0, { '2026-12-02': { t: 2, hm: 1 }, '2026-12-03': { t: 9, hm: 1 } }), true);
  assert.equal(F.setStatsSince(at(3, 0)), true);
  assert.equal(F.statsSince(), at(3, 0));
  assert.equal(F.totals().hm, 1);
  assert.equal(Math.round(F.hiddenShare().hm), 11); // 1 of 9
  // An older copy of the shared file with the earlier start does not bring it back.
  const merged = F.mergeStats(st(at(2, 15), 0, { '2026-12-02': { t: 2, hm: 1 }, '2026-12-03': { t: 9, hm: 1 } }));
  assert.equal(merged.since, at(3, 0));
  assert.equal(merged.n.hm, 1);
  assert.equal(merged.d['2026-12-02'], undefined);
  // Another device chose a start by hand later still: it wins here too.
  F.setStats(st(at(2, 15), merged.set + 10, { '2026-12-02': { t: 2, hm: 1 }, '2026-12-03': { t: 9, hm: 1 } }), true);
  assert.equal(F.statsSince(), at(2, 15));
  assert.equal(F.totals().hm, 2);
});
