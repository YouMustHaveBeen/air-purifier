import test from 'node:test';
import assert from 'node:assert/strict';
import * as R from '../src/reactions.js';

const msg = (id, reactions, extra = {}) => ({ id, from_id: 'user10', text: 'hi', reactions, ...extra });

test('an export message with all reactors named is final, one with unnamed ones stays open until its list is read', () => {
  const f = R.emptyFile('2026-01-01', 55);
  R.addExportMessage(f, msg(1, [{ count: 2, recent: [{ from_id: 'user7' }, { from_id: 'user8' }] }]), '2026-01-01');
  assert.deepEqual(f.pairs['10'], { 7: 1, 8: 1 });
  assert.deepEqual(f.co['7'], { 8: 1 });
  assert.deepEqual(f.open, {});
  R.addExportMessage(f, msg(2, [{ count: 3, recent: [{ from_id: 'user7' }] }]), '2026-01-01');
  assert.deepEqual(R.unknownIds(f), [2]);
  assert.deepEqual(f.pairs['10'], { 7: 2, 8: 1 });
  R.settle(f, 2, ['7', '8', '9'], false);
  assert.deepEqual(f.pairs['10'], { 7: 2, 8: 2, 9: 1 });
  assert.deepEqual(f.co['7'], { 8: 2, 9: 1 });
  assert.deepEqual(f.open, {});
  assert.equal(R.valid(f), true);
});

test('a message of the last week is counted again when its reactions change, and becomes final later', () => {
  const f = R.emptyFile('2026-01-01', 55);
  R.addMessage(f, 5, '2026-01-05', '10', ['7'], 0, 1, true);
  R.addMessage(f, 5, '2026-01-05', '10', ['7', '8'], 0, 2, true);
  assert.deepEqual(f.pairs['10'], { 7: 1, 8: 1 });
  assert.deepEqual(f.co['8'], { 7: 1 });
  R.close(f, '2026-01-05');
  assert.deepEqual(f.open, {});
  assert.equal(f.to, '2026-01-05');
});

test('common likes leave out the posts of the linked channel but count the posts of the chat itself; tops per person', () => {
  const f = R.emptyFile('2026-01-01', 55);
  R.addExportMessage(f, msg(3, [{ count: 2, recent: [{ from_id: 'user7' }, { from_id: 'user8' }] }], { from_id: 'channel99', forwarded_from_id: 'channel99' }), '2026-01-01');
  assert.deepEqual(f.skip, ['99']);
  assert.deepEqual(f.co, {});
  R.addExportMessage(f, msg(4, [{ count: 2, recent: [{ from_id: 'user7' }, { from_id: 'user8' }] }], { from_id: 'channel55' }), '2026-01-01');
  assert.deepEqual(f.co['7'], { 8: 1 });
  R.addExportMessage(f, msg(5, [{ count: 2, recent: [{ from_id: 'user10' }, { from_id: 'user7' }] }]), '2026-01-01');
  const t = R.tops(f);
  assert.deepEqual(t.lm['55'], { 7: 1, 8: 1 });
  // A reaction on one's own message is in neither top and is not a common like.
  assert.deepEqual(t.lm['10'], { 7: 1 });
  assert.equal(f.co['10'], undefined);
  // Each person counts every message once, however many reactions they put; liked leaves out the own messages and the channel's posts.
  assert.deepEqual(f.liked, { 7: 2, 8: 1 });
  assert.equal(t.ml['10'], undefined);
  assert.deepEqual(t.ml['7'], { 10: 1, 55: 1, 99: 1 });
});

test('a post with no text stands in the top as the kind of its media; a caption is kept', () => {
  const f = R.emptyFile('2026-01-01', 55);
  R.addExportMessage(f, msg(201, [{ count: 3, recent: [] }], { text: '', photo: 'photos/1.jpg' }), '2026-01-02');
  R.addExportMessage(f, msg(202, [{ count: 2, recent: [] }], { text: '', media_type: 'video_message', file: 'x.mp4' }), '2026-01-02');
  R.addExportMessage(f, msg(203, [{ count: 1, recent: [] }], { text: 'look', photo: 'photos/2.jpg' }), '2026-01-02');
  assert.deepEqual(f.posts['10'].map((p) => p[3]), ['(фото)', '(видеосообщение)', 'look']);
});

test('the most liked posts keep the first 33', () => {
  const f = R.emptyFile('2026-01-01', 55);
  for (let i = 1; i <= 40; i++) R.addExportMessage(f, msg(100 + i, [{ count: i, recent: [] }], { text: [' a ', { text: 'b' }] }), '2026-01-02');
  assert.equal(f.posts['10'].length, 33);
  assert.deepEqual(f.posts['10'][0], [140, '2026-01-02', 40, 'a b']);
});
