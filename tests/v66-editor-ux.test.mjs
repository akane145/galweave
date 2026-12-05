import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchSuggestions } from '../src/core/suggest.js';
import { applyBracketKey, detectOuterBrackets, isUntouchedSeed } from '../src/core/bracket-pair.js';
import { extractWordAtOffset } from '../src/core/ja-segment.js';

test('Chinese targets match by exact, prefix, and substring rank', () => {
  const terms = { 魔導士: '大魔法师', 魔術師: '魔法师', 魔術: '魔法' };
  assert.deepEqual(matchSuggestions('魔法', terms).map(({ dst }) => dst), ['魔法', '魔法师', '大魔法师']);
});

test('a term matching both sides appears once at its best rank', () => {
  const terms = { 魔法使い: '魔法', 魔法師: '法师' };
  assert.deepEqual(matchSuggestions('魔法', terms).map(({ src }) => src), ['魔法使い', '魔法師']);
});

test('current-row terms come first and preserve match rank within the row', () => {
  const terms = { 魔導士: '大魔法师', 魔術師: '魔法师', 魔力: '魔法' };
  assert.deepEqual(
    matchSuggestions('魔法', terms, {}, 8, { rowOrig: '魔導士と魔術師' }).map(({ dst }) => dst),
    ['魔法师', '大魔法师', '魔法'],
  );
});

test('detects balanced outer dialogue brackets and ignores trailing controls', () => {
  assert.deepEqual(detectOuterBrackets(' 「A『B』」 [r]  '), { open: '「', close: '」' });
  assert.deepEqual(detectOuterBrackets('『A』'), { open: '『', close: '』' });
  assert.deepEqual(detectOuterBrackets('（A）'), { open: '（', close: '）' });
  for (const text of ['「A」と「B」', '「A『B」', '「A』', '「A」続き', '【A】', 'A']) {
    assert.equal(detectOuterBrackets(text), null, text);
  }
});

test('bracket keys wrap selections and pair at suitable collapsed carets', () => {
  assert.deepEqual(applyBracketKey('ABCD', 1, 3, '【'), { value: 'A【BC】D', selStart: 2, selEnd: 4 });
  assert.deepEqual(applyBracketKey('A', 1, 1, '「'), { value: 'A「」', selStart: 2, selEnd: 2 });
  assert.deepEqual(applyBracketKey('A B', 1, 1, '（'), { value: 'A（） B', selStart: 2, selEnd: 2 });
  assert.deepEqual(applyBracketKey('「」', 1, 1, '『'), { value: '「『』」', selStart: 2, selEnd: 2 });
  assert.equal(applyBracketKey('AB', 1, 1, '「'), null);
});

test('closing keys skip their matching bracket and Backspace deletes empty pairs', () => {
  for (const [open, close] of ['「」', '『』', '（）', '【】']) {
    const value = open + close;
    assert.deepEqual(applyBracketKey(value, 1, 1, close), { value, selStart: 2, selEnd: 2 });
    assert.deepEqual(applyBracketKey(value, 1, 1, 'Backspace'), { value: '', selStart: 0, selEnd: 0 });
    assert.equal(isUntouchedSeed(value, { open, close }), true);
    assert.equal(isUntouchedSeed(open + 'A' + close, { open, close }), false);
  }
  assert.equal(applyBracketKey('「A」', 2, 2, 'Backspace'), null);
});

test('extracts Japanese word spans and skips punctuation, spaces, and invalid offsets', () => {
  const text = '新幹線で走った。 車を見た。';
  assert.equal(extractWordAtOffset(text, 1), '新幹線');
  assert.equal(extractWordAtOffset(text, 3), 'で');
  assert.equal(extractWordAtOffset(text, 4), '走った');
  assert.equal(extractWordAtOffset(text, 6), '走った');
  assert.equal(extractWordAtOffset(text, 10), 'を');
  assert.equal(extractWordAtOffset(text, 11), '見た');
  for (const offset of [-1, 7, 8, text.length, 0.5]) assert.equal(extractWordAtOffset(text, offset), '');
  assert.equal(extractWordAtOffset('「新幹線」、車', 2, { segmenter: null }), '新幹線');
  assert.equal(extractWordAtOffset('「新幹線」、車', 4, { segmenter: null }), '');
});

test('extractWordAtOffset merges conjugated Japanese verb spans without swallowing particles', () => {
  const s1 = '「見捨てられなかったんだね」';
  for (const offset of [1, 2, 3, 4, 5, 6, 8, 9]) {
    assert.equal(extractWordAtOffset(s1, offset), '見捨てられなかった', `offset ${offset}`);
  }
  assert.equal(extractWordAtOffset(s1, 11), 'だ');
  assert.equal(extractWordAtOffset(s1, 12), 'ね');

  const s2 = '食べさせられた';
  for (let i = 0; i < s2.length; i++) {
    assert.equal(extractWordAtOffset(s2, i), '食べさせられた', `offset ${i}`);
  }

  const s3 = '彼は学校へ行った';
  assert.equal(extractWordAtOffset(s3, 2), '学校');
  assert.equal(extractWordAtOffset(s3, 4), 'へ');
  assert.equal(extractWordAtOffset(s3, 5), '行った');
  assert.equal(extractWordAtOffset(s3, 7), '行った');

  const s4 = 'もう一度 やり直せるなら';
  assert.equal(extractWordAtOffset(s4, 3), 'もう一度');
  assert.equal(extractWordAtOffset(s4, 4), '');
  assert.equal(extractWordAtOffset(s4, 5), 'やり直せる');
});
