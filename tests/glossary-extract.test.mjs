import test from 'node:test';
import assert from 'node:assert/strict';
import { extractGlossaryCandidates } from '../src/core/glossary-extract.js';

test('extractGlossaryCandidates：空输入返回空数组', () => {
  assert.deepEqual(extractGlossaryCandidates([]), { speakers: [], terms: [] });
  assert.deepEqual(extractGlossaryCandidates(null), { speakers: [], terms: [] });
});

test('extractGlossaryCandidates：提取说话人并去重计次，排除已有名字', () => {
  const paras = [
    { name: '桐吾', content: '「おはよう」', isName: false },
    { name: '美咲', content: '「こんにちは」', isName: false },
    { name: '桐吾', content: '「行こうか」', isName: false },
    { name: '里奈', content: '里奈', isName: true },
    { name: '', content: '沙織', isName: true },
    { name: '既知キャラ', content: '「测试」', isName: false },
  ];

  const { speakers } = extractGlossaryCandidates(paras, {
    names: { 既知キャラ: '已知角色' },
    terms: {},
  });

  assert.deepEqual(
    speakers.map(s => [s.src, s.count]),
    [['桐吾', 2], ['沙織', 1], ['美咲', 1], ['里奈', 1]],
  );
  assert.equal(speakers[0].sample, '「おはよう」');
});

test('extractGlossaryCandidates：提取高频片假名，过滤无效延长号与既有术语', () => {
  const paras = [
    { name: 'アリス', content: 'アリス・マーガトロイドとマジックアイテム、ーー、・・', isName: false },
    { name: 'アリス', content: 'マジックアイテムを使うアリス・マーガトロイド', isName: false },
    { name: 'ボブ', content: 'マジックアイテムとエクスカリバー！', isName: false },
    { name: 'ボブ', content: 'エクスカリバーはカフェにある、カフェへ行く', isName: false },
    { name: 'ボブ', content: 'カフェでティータイム、ティータイム', isName: false },
    { name: '', content: 'カタカナカタカナカタカナ', isName: true }, // isName 行不提取为词条
  ];

  const { terms } = extractGlossaryCandidates(
    paras,
    { names: { アリス: '爱丽丝' }, terms: { カフェ: '咖啡厅' } },
    { minCount: 2, maxTerms: 2 },
  );

  // マジックアイテム(3次), アリス・マーガトロイド(2次), エクスカリバー(2次), ティータイム(2次)
  // カフェ(2次) 已在 existing.terms 中被排除；ーー/・・ 被过滤；isName 行 カタカナカタカナカタカナ 被跳过
  assert.equal(terms.length, 2);
  assert.equal(terms[0].src, 'マジックアイテム');
  assert.equal(terms[0].count, 3);
  assert.equal(terms[1].src, 'アリス・マーガトロイド');
  assert.equal(terms[1].count, 2);
});

test('extractGlossaryCandidates：默认 minCount=3 过滤低频片假名', () => {
  const paras = [
    { content: 'バナナとリンゴ', isName: false },
    { content: 'バナナとリンゴ', isName: false },
    { content: 'バナナだけ', isName: false },
  ];
  const { terms } = extractGlossaryCandidates(paras);
  assert.deepEqual(terms.map(t => t.src), ['バナナ']);
  assert.equal(terms[0].count, 3);
});
