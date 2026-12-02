import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBatchGlossaryText, replaceTermsInLine } from '../src/core/glossary-batch.js';
import {
  CORPUS_MAX_ENTRIES, extractCorpusEntries, mergeCorpusEntries, searchCorpus, summarizeCorpusSources,
} from '../src/core/corpus-ref.js';
import { similarity } from '../src/core/tm.js';

test('batch glossary parses mixed separators and counts every skipped line', () => {
  const paste = [
    '" 原 文 "\t" 译 文 "', '日文=中文', '原名→译名', 'SRC->DST', 'source,target',
    '  # comment', ' // comment', '', '魔法陣\t魔法阵\t附注', 'アリス->爱丽丝',
    '結界→结界', 'しるし=印记', ' "空,白" , "空格""标记""" ', '草,草地',
    '"a=b","甲=乙"', '魔法陣\t重复词条', '\t无原文', '无译文\t', 'a,b,c', '"破损,字段',
  ].join('\r\n') + '\r\n';
  assert.deepEqual(parseBatchGlossaryText(paste), {
    entries: [
      { src: '魔法陣', dst: '魔法阵' }, { src: 'アリス', dst: '爱丽丝' },
      { src: '結界', dst: '结界' }, { src: 'しるし', dst: '印记' },
      { src: '空,白', dst: '空格"标记"' }, { src: '草', dst: '草地' }, { src: 'a=b', dst: '甲=乙' },
    ],
    skippedLines: 13,
  });
  assert.deepEqual(parseBatchGlossaryText(''), { entries: [], skippedLines: 0 });
});

test('line replacement is longest-first and single-pass, with engine tokens intact', () => {
  const original = '魔法陣[r]魔法とアリス%p10;アリス';
  assert.deepEqual(replaceTermsInLine(original, {
    魔法: '法术', 魔法陣: '阵里的魔法', アリス: '爱丽丝',
    GWCTRL: '坏占位符', '[r]': '坏换行', '%p10;': '坏指令', '魔法陣[r]': '坏跨段匹配',
  }), {
    text: '阵里的魔法[r]法术と爱丽丝%p10;爱丽丝', count: 4,
    applied: [
      { src: '魔法陣', dst: '阵里的魔法' },
      { src: '魔法', dst: '法术' },
      { src: 'アリス', dst: '爱丽丝' },
    ],
  });
  for (const terms of [{ 魔法: '魔法', '': '空键', アリス: ' ' }, { 魔法: '⟦GWCTRL:99⟧' }]) {
    assert.deepEqual(replaceTermsInLine(original, terms), { text: original, count: 0, applied: [] });
  }
  assert.deepEqual(replaceTermsInLine('abcd ab', { ab: '短', bcd: '长' }), {
    text: 'a长 短', count: 2, applied: [{ src: 'bcd', dst: '长' }, { src: 'ab', dst: '短' }],
  });
});

test('corpus extracts unique translated pairs and skips untranslated rows and placeholders', () => {
  const script = [
    '☆1☆アリス☆「魔法陣です」\n★1★爱丽丝★「这是魔法阵」',
    '☆2☆未訳\n★2★',
    '☆3☆「原文コピー」\n★3★「原文コピー」',
    '☆4☆別の人☆「魔法陣です」\n★4★别人★「这是魔法阵」',
  ].join('\n\n');
  assert.deepEqual(extractCorpusEntries(script, '旧作.txt'), [
    { src: '「魔法陣です」', dst: '这是魔法阵', speaker: 'アリス', sourceName: '旧作.txt' },
  ]);
  assert.deepEqual(extractCorpusEntries(
    JSON.stringify([{ src: '月の夜', dst: '月夜', name: 'アリス' }, { src: '未訳', dst: '未訳' }]),
    '旧作.json',
  ), [{ src: '月の夜', dst: '月夜', speaker: 'アリス', sourceName: '旧作.json' }]);
  assert.deepEqual(extractCorpusEntries('{"type":"galweave-record-pack"}', '旧作.galweave.json'), []);
});

test('corpus reads consecutive marked pairs from scripts using other project marks', () => {
  const script = '○1○最初の声\n●1●第一声\n○2○最後の声\n●2●最后一声';
  assert.deepEqual(extractCorpusEntries(script, '旧作.ks').map(({ src, dst }) => [src, dst]), [
    ['最初の声', '第一声'], ['最後の声', '最后一声'],
  ]);
});

test('corpus merges unique pairs per source, reports capacity and groups sources', () => {
  const first = { src: '原文', dst: '译文', speaker: '', sourceName: 'one.txt' };
  const second = { ...first, sourceName: 'two.ks' };
  const third = { ...second, dst: '另一译文' };
  assert.equal(CORPUS_MAX_ENTRIES, 8000);
  assert.deepEqual(mergeCorpusEntries([first], [first, second, second, third], 2), {
    entries: [first, second], added: 1, skipped: 2, truncated: 1,
  });
  assert.deepEqual(summarizeCorpusSources([first, second, third]), [
    { sourceName: 'one.txt', count: 1 }, { sourceName: 'two.ks', count: 2 },
  ]);
});

test('corpus ranks exact, source substring, translation substring and bigram matches', () => {
  const query = '魔法陣の光';
  const entries = [
    { src: '混沌の夜', dst: '不相关' },
    { src: '魔法陣を描く', dst: '画出阵法' },
    { src: '古い日記', dst: `找到${query}` },
    { src: `消えた${query}`, dst: '消失了' },
    { src: `「${query}」`, dst: '魔法阵的光' },
  ].map((entry) => ({ ...entry, speaker: '', sourceName: 'old.ks' }));
  const results = searchCorpus(entries, query);
  assert.deepEqual(results.map(({ src, matchType }) => [src, matchType]), [
    [entries[4].src, 'exact'], [entries[3].src, 'substring'],
    [entries[2].src, 'substring'], [entries[1].src, 'similar'],
  ]);
  assert.equal(results[0].score, 1);
  assert.equal(results[3].score, similarity(entries[1].src, query));
  assert.deepEqual(searchCorpus(entries, query, { limit: 2 }), results.slice(0, 2));
  assert.deepEqual(searchCorpus(entries, '　 '), []);
});
