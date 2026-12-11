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
  // Each post keeps its kind of media; plain leaves out the posts with a photo or a video.
  assert.deepEqual(f.posts['10'].map((p) => p[4]), ['photo', 'round', 'photo']);
  assert.deepEqual(f.plain['10'].map((p) => p[0]), [202]);
});

test('the most liked posts keep the first 33', () => {
  const f = R.emptyFile('2026-01-01', 55);
  for (let i = 1; i <= 40; i++) R.addExportMessage(f, msg(100 + i, [{ count: i, recent: [] }], { text: [' a ', { text: 'b' }] }), '2026-01-02');
  assert.equal(f.posts['10'].length, 33);
  assert.deepEqual(f.posts['10'][0], [140, '2026-01-02', 40, 'a b', '', null]);
  assert.equal(f.plain['10'].length, 33);
});

test('sad posts: two sad reactions without a positive one, or more than a quarter sad with positive ones; only the happy lists leave them out', () => {
  const f = R.emptyFile('2026-01-01', 55);
  const e = (emoji, count) => ({ type: 'emoji', emoji, count, recent: [] });
  R.addExportMessage(f, msg(301, [e('😢', 2), e('❤', 5)]), '2026-01-02'); // two sad, no positive: sad
  R.addExportMessage(f, msg(302, [e('😢', 1), e('😱', 9)]), '2026-01-02'); // one sad, 😱 neutral: not sad
  R.addExportMessage(f, msg(303, [e('😭', 2), e('👍', 6)]), '2026-01-02'); // a quarter with a positive one: not sad
  R.addExportMessage(f, msg(304, [e('💔', 3), e('🔥', 6)]), '2026-01-02'); // more than a quarter: sad
  R.addExportMessage(f, msg(305, [{ type: 'custom_emoji', document_id: '', count: 4, recent: [] }]), '2026-01-02'); // custom: not known yet
  const ids = (map) => (map['10'] || []).map((p) => p[0]).sort();
  assert.deepEqual(ids(f.posts), [301, 302, 303, 304, 305]);
  assert.deepEqual(ids(f.happy), [302, 303, 305]);
  assert.deepEqual(ids(f.happyPlain), [302, 303, 305]);
  // The custom emoji: the post's reactions asked for again, then their plain emoji.
  assert.deepEqual(Object.fromEntries(Object.entries(R.moodNeeds(f)).map(([id, x]) => [id, x[1]])), { 305: 'fetch' });
  R.setMood(f, '10', 305, R.moodOf([{ reaction: { className: 'ReactionCustomEmoji', documentId: 77n }, count: 4 }, { reaction: { className: 'ReactionEmoji', emoticon: '❤️' }, count: 1 }]));
  assert.equal(Object.values(R.moodNeeds(f))[0][1], 'alt');
  f.ceAlt['77'] = '🫂';
  R.dropSad(f);
  assert.deepEqual(ids(f.happy), [302, 303]);
  assert.deepEqual(ids(f.posts), [301, 302, 303, 304, 305]);
  // A custom emoji that stands for no list: Gemini decides; with a positive reaction and no sad one custom emoji are not sad at all.
  R.addPost(f, '10', 306, '2026-01-03', 5, 'x', '', [0, 0, [['88', 5]]]);
  f.ceAlt['88'] = '🐸';
  assert.equal(R.moodNeeds(f)[306][1], 'ai');
  f.aiSad[306] = 0;
  assert.deepEqual(R.moodNeeds(f), {});
  R.addPost(f, '10', 307, '2026-01-03', 5, 'x', '', [0, 1, [['99', 4]]]);
  assert.equal(R.verdict(f, f.posts['10'].find((p) => p[0] === 307)), false);
  // Other lists (moodV): every kept post is counted again.
  f.moodV = 0;
  R.forgetMoods(f);
  assert.equal(Object.keys(R.moodNeeds(f)).length, 7);
  assert.equal(f.moodV, R.MOOD_V);
});

test('tops 7-9: a reaction weighs 1/log2(N + 1) of the message\'s reactors, unknown ones included; settling a message replaces its weighted part', () => {
  const f = R.emptyFile('2026-01-01', 55);
  assert.equal(f.fresh, true);
  const w2 = R.W(2);
  R.addExportMessage(f, msg(1, [{ count: 2, recent: [{ from_id: 'user7' }, { from_id: 'user8' }] }]), '2026-01-01');
  R.addExportMessage(f, msg(2, [{ count: 3, recent: [{ from_id: 'user7' }] }]), '2026-01-01');
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + ' != ' + b);
  near(f.w.pairs['10']['7'], w2 + 0.5); // three people reacted to message 2: weight 0.5
  assert.equal(f.w.pairs['10']['9'], undefined);
  R.settle(f, 2, ['7', '8', '9'], false);
  near(f.w.pairs['10']['8'], w2 + 0.5);
  near(f.w.pairs['10']['9'], 0.5);
  near(f.w.auth['10'], w2 + 0.5);
  assert.equal(f.w.authN['10'], 2);
  near(f.w.liked['7'], w2 + 0.5);
  near(f.w.co['7']['9'], 0.5);
  // Counted again with the same reactors, the sums stay the same and leave no tiny remainders.
  R.addMessage(f, 3, '2026-01-02', '10', ['7'], 0, 1, true);
  R.addMessage(f, 3, '2026-01-02', '10', [], 0, 0, true);
  near(f.w.liked['7'], w2 + 0.5);
  const t = R.tops(f);
  assert.equal(t.w.ml['9']['10'], 0.5);
  assert.equal(t.w.lm['10']['8'], Math.round((w2 + 0.5) * 1000) / 1000);
  assert.deepEqual(t.w.authN, { 10: 2 });
});

test('the export gives the names of the people who reacted, also of those who never wrote', () => {
  const f = R.emptyFile('2026-01-01', 55);
  R.addExportMessage(f, msg(1, [{ count: 2, recent: [{ from: 'Maria', from_id: 'user7' }, { from: null, from_id: 'user8' }] }]), '2026-01-01');
  assert.deepEqual(f.names, { 7: 'Maria' });
});
