import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  aggregateProjectStats,
  extractSampleLinesFromRaw,
  formatOverwriteSummary,
  MAX_BG_BYTES,
  validateBackgroundFile,
} from '../src/state/phase5-logic.js';
import { addMark, addSample, buildRule, createEditorState, setSampleText } from '../src/core/format-editor-state.js';
import { inferLayout } from '../src/core/format-samples.js';
import { parseFormatAny, validateFormatV2 } from '../src/core/offline-formats.js';
import { countStates } from '../src/core/filestats.js';
import { countBySource } from '../src/core/stats.js';

test('背景图接受 PNG、JPG、WebP 及恰好 4 MiB 的文件', () => {
  assert.equal(MAX_BG_BYTES, 4 * 1024 * 1024);
  for (const name of ['paper.PNG', 'paper.jpg', 'paper.webp']) {
    assert.deepEqual(validateBackgroundFile({ name, size: MAX_BG_BYTES }), { ok: true, error: '' });
  }
});

test('背景图拒绝非图片后缀及超过 4 MiB 的图片', () => {
  const invalid = validateBackgroundFile({ name: 'paper.png.txt', type: 'text/plain', size: 32 });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /图片格式/);
  const tooLarge = validateBackgroundFile({ name: 'paper.webp', type: 'image/webp', size: MAX_BG_BYTES + 1 });
  assert.equal(tooLarge.ok, false);
  assert.match(tooLarge.error, /超过 4 MB/);
});

test('项目汇总跨文档累计已译行、来源占比、字符数与校对状态', () => {
  const docs = [
    { id: 'a', name: '第一章', paras: [
      { content: '日 本語', translation: '「简 体」', brackets: true, done: true, src: 'mt', pr: { status: 'approved' } },
      { content: '台詞', translation: '对白', done: true, src: 'tm', pr: { status: 'issue' } },
      { content: '名前', translation: '译名', isName: true, done: true },
    ] },
    { id: 'b', name: '第二章', paras: [
      { orig: '海', translation: '海', done: true, src: 'human', pr: { status: 'pending' } },
      { content: '未 訳', translation: '占位', done: false, src: 'mt' },
    ] },
  ];
  const summary = aggregateProjectStats(docs);
  assert.equal(summary.docCount, 2);
  assert.equal(summary.totalRows, 5);
  assert.equal(summary.doneRows, 4);
  assert.equal(summary.remainingRows, 1);
  assert.deepEqual(summary.bySrc, { human: 2, mt: 1, tm: 1 });
  assert.deepEqual([summary.humanRatio, summary.mtRatio, summary.tmRatio], [50, 25, 25]);
  assert.deepEqual([summary.origChars, summary.transChars], [8, 5]);
  assert.deepEqual(
    [summary.states.approved, summary.states.pending, summary.states.issue, summary.states.total],
    [1, 3, 1, 5],
  );
  for (const [index, doc] of docs.entries()) {
    const { done, total, ...bySrc } = countBySource(doc.paras);
    const item = summary.perDoc[index];
    assert.deepEqual({ id: item.id, name: item.name, done: item.done, total: item.total, bySrc: item.bySrc }, {
      id: doc.id, name: doc.name, done, total, bySrc,
    });
    assert.deepEqual(item.states, countStates(doc.paras));
    assert.equal(item.states.done, done);
  }
});

test('空项目没有待翻译行或来源占比', () => {
  const summary = aggregateProjectStats([]);
  assert.deepEqual(summary.perDoc, []);
  for (const key of ['docCount', 'totalRows', 'doneRows', 'remainingRows', 'origChars', 'transChars', 'humanRatio', 'mtRatio', 'tmRatio']) {
    assert.equal(summary[key], 0, key);
  }
});

test('无差异的覆写摘要区分空结果与内容一致', () => {
  assert.deepEqual(formatOverwriteSummary(null), {
    totalImpact: 0, changed: 0, added: 0, removed: 0, label: '无差异',
  });
  assert.deepEqual(formatOverwriteSummary({ changed: [], added: [], removed: [] }), {
    totalImpact: 0, changed: 0, added: 0, removed: 0, label: '与当前译稿完全一致',
  });
});

test('覆写摘要累计修改、新增、删除并说明撤销', () => {
  assert.deepEqual(formatOverwriteSummary({ changed: [1, 2], added: [3], removed: [4, 5, 6] }), {
    totalImpact: 6, changed: 2, added: 1, removed: 3,
    label: '恢复此快照将覆写 6 行（修改 2 行 · 清空后续新增 1 行 · 找回已删 3 行），支持 Ctrl+Z 撤销。',
  });
});

test('脚本样例跳过空白行、保留原样并按上限截断', () => {
  assert.deepEqual(extractSampleLinesFromRaw('\r\n  原文\r\n \t\r\n译文  \n第三行', 2), ['  原文', '译文  ']);
  assert.deepEqual(extractSampleLinesFromRaw(null), []);
  const lines = Array.from({ length: 13 }, (_, index) => String(index + 1));
  assert.deepEqual(extractSampleLinesFromRaw(lines.join('\n')), lines.slice(0, 12));
});

test('两组原译文样例的选区生成规则并解析新脚本', () => {
  let editor = { ...createEditorState(), name: '双语脚本', pairing: 'id', ignore: ['#'] };
  const { id } = editor.layouts[0];
  editor = addSample(editor, id);

  const pairs = [
    { id: '1', source: ['葵', 'おはよう'], target: ['小葵', '早上好'] },
    { id: '22', source: ['凛', 'またね'], target: ['小凛', '回头见'] },
  ];
  for (const [index, pair] of pairs.entries()) {
    for (const [side, prefix] of [['source', 'JP'], ['target', 'CN']]) {
      const [name, text] = pair[side];
      const line = `${prefix}[${pair.id}] ${name}：${text}`;
      editor = setSampleText(editor, id, side, index, line);
      const nameStart = line.indexOf('] ') + 2;
      const textStart = line.indexOf('：') + 1;
      for (const mark of [
        { field: 'id', start: 3, end: 3 + pair.id.length },
        { field: 'name', start: nameStart, end: nameStart + name.length },
        { field: 'text', start: textStart, end: line.length },
      ]) {
        const result = addMark(editor, id, side, index, mark);
        assert.equal(result.ok, true, result.error);
        editor = result.state;
      }
    }
  }

  const built = buildRule(editor, inferLayout);
  assert.equal(built.ok, true, JSON.stringify(built.errors));
  const rule = validateFormatV2(built.rule);
  assert.equal(rule.name, '双语脚本');
  assert.equal(rule.pairing, 'id');
  const parsed = parseFormatAny([
    '# 注释', 'JP[33] 空：また明日', 'JP[7] 海：こんばんは',
    'CN[7] 小海：晚上好', 'CN[33] 小空：明天见', '自由文本',
  ].join('\n'), rule);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.unmatched, [{ line: 6, text: '自由文本' }]);
  assert.deepEqual(parsed.records.map(({ key, kind, source, target }) => [key, kind, source.values, target.values]), [
    ['33', 'dialogue', { id: '33', name: '空', text: 'また明日' }, { id: '33', name: '小空', text: '明天见' }],
    ['7', 'dialogue', { id: '7', name: '海', text: 'こんばんは' }, { id: '7', name: '小海', text: '晚上好' }],
  ]);
});
