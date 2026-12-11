// Checks the recommendations of tops 4-6 (src/recs.js) without Telegram or Gemini.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Rec from '../src/recs.js';

test('a person keeps one entry per thing, however it is written; unknown kinds and empty titles are left out', () => {
  const f = Rec.emptyFile();
  assert.ok(Rec.valid(f));
  assert.equal(Rec.add(f, '1', 'book', '1984 (Оруэлл)'), true);
  assert.equal(Rec.add(f, '1', 'book', ' 1984  (оруэлл) '), false);
  assert.equal(Rec.add(f, '1', 'podcast', 'X'), false);
  assert.equal(Rec.add(f, '1', 'film', '...'), false);
  // A film and a series of one name are one row of the tab «смотреть».
  assert.equal(Rec.add(f, '1', 'film', 'Шерлок'), true);
  assert.equal(Rec.add(f, '1', 'series', 'шерлок'), false);
  assert.equal(Rec.add(f, '1', 'music', 'Metallica'), true);
  assert.deepEqual(f.people['1'], [['book', '1984 (Оруэлл)'], ['film', 'Шерлок'], ['music', 'Metallica']]);
});

test('the lists count how many people of the group mention a thing, the most mentioned first', () => {
  const people = {
    1: [['book', '1984 (Оруэлл)'], ['film', 'Шерлок'], ['music', 'Metallica']],
    2: [['book', '1984 (оруэлл)'], ['book', 'Мастер и Маргарита (Булгаков)'], ['series', 'Шерлок']],
    3: [['book', 'Мастер и Маргарита (Булгаков)'], ['book', '1984 (Оруэлл)']],
  };
  assert.deepEqual(Rec.lists(people, ['1', '2', '3', '9']), {
    read: [['1984 (Оруэлл)', 3], ['Мастер и Маргарита (Булгаков)', 2]],
    watch: [['Шерлок', 2]],
    listen: [['Metallica', 1]],
  });
  // A person counts once, also when the id comes twice; a name of an object property is not a person.
  assert.deepEqual(Rec.lists(people, ['3', '3', '__proto__']).read, [['1984 (Оруэлл)', 1], ['Мастер и Маргарита (Булгаков)', 1]]);
});
