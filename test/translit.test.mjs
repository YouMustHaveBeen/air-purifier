// Names typed in one alphabet find names written in the other.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nameMatches } from '../src/translit.js';

test('Cyrillic finds Latin and back', () => {
  assert.equal(nameMatches('Елизавета', 'лиза'), true);
  assert.equal(nameMatches('Liza', 'лиза'), true);
  assert.equal(nameMatches('imenno_ta_tochka', '@imenno_ta'), true);
  assert.equal(nameMatches('Лиза', 'liza'), true);
  assert.equal(nameMatches('Христина', 'hristina'), true);
  assert.equal(nameMatches('Христина', 'khristina'), true);
  assert.equal(nameMatches('Юлия', 'julia'), true);
  assert.equal(nameMatches('Boris', 'лиза'), false);
  assert.equal(nameMatches('Boris', ''), true);
});
