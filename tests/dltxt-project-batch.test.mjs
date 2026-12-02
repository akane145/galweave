import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from '../src/core/csv.js';
import { EXPORT_FORMATS } from '../src/core/exporter.js';
import { parseFile } from '../src/core/parsers.js';
import { parseJsonScript } from '../src/core/json-script.js';
import { serializeDocument } from '../src/services/document-codec.js';
import {
  aggregateProjectProgress, parseScriptProgress, summarizeParsedParas,
} from '../src/core/project-progress.js';
import {
  buildBatchExportPlan, buildCombinedExportText, safeBatchFileName,
} from '../src/core/batch-export.js';

const rawText = '☆0001☆☆原文\n★0001★★译文\n\n☆0002☆☆原文二\n';
const jsonText = '[{"original":"原文","translation":"译文","voice":7},{"original":"原文二","translation":""}]';
const stats = { total: 2, done: 1, untranslated: 1, percent: 50 };

test('项目进度复用导出统计并支持双行文本和 JSON 台本', () => {
  assert.deepEqual(summarizeParsedParas(parseFile(rawText).paras), stats);
  assert.deepEqual(summarizeParsedParas([]), { total: 0, done: 0, untranslated: 0, percent: 0 });
  assert.deepEqual(parseScriptProgress(rawText, 'chapter.txt'), stats);
  assert.deepEqual(parseScriptProgress(jsonText, 'chapter.JSON'), stats);
  assert.deepEqual(parseScriptProgress(jsonText, 'chapter.txt'), stats);
});

test('项目进度跳过记录包、空文本、二进制和不可解析的 JSON', () => {
  const record = '\uFEFF{"type":"galweave-record-pack"}';
  assert.equal(parseScriptProgress(record, 'chapter.galweave.json'), null);
  assert.equal(parseScriptProgress(record, 'renamed.txt'), null);
  assert.equal(parseScriptProgress(' \n', 'empty.txt'), null);
  assert.equal(parseScriptProgress('\u0000bad', 'bad.dat'), null);
  assert.equal(parseScriptProgress('{', 'bad.json'), null);
  assert.equal(parseScriptProgress('{"setting":true}', 'settings.json'), null);
});

test('聚合只统计有效文件并按总行数计算百分比', () => {
  assert.deepEqual(aggregateProjectProgress({
    a: stats, b: { total: 1, done: 1, untranslated: 0, percent: 100 },
    missing: null, invalid: {}, number: 5,
  }), { files: 2, total: 3, done: 2, untranslated: 1, percent: 67 });
  assert.deepEqual(aggregateProjectProgress({}), { files: 0, total: 0, done: 0, untranslated: 0, percent: 0 });
});

test('批量文件名大小写不敏感并在扩展名前递增去重', () => {
  const names = new Set(['Chapter.bilingual.TXT']);
  assert.equal(safeBatchFileName('chapter.txt', 'bilingual', names), 'chapter.bilingual_2.txt');
  assert.equal(safeBatchFileName('CHAPTER.scr', 'bilingual', names), 'CHAPTER.bilingual_3.txt');
  assert.equal(safeBatchFileName('../nested/chapter.ks', 'original', names), 'chapter.ks');
});

test('五种批量格式生成各自交付物，原格式按文档元数据回写', () => {
  const doc = { id: 'a', name: 'chapter.ks', ...parseFile(rawText) };
  const expected = {
    original: ['chapter.ks', /^☆0001☆☆原文/], bilingual: ['chapter.bilingual.txt', /原：原文/],
    target: ['chapter.zh.txt', /^译文\n$/], csv: ['chapter.csv', /^\uFEFF/],
    markdown: ['chapter.bilingual.md', /\[!quote\]/],
  };
  for (const { id: format } of EXPORT_FORMATS) {
    const [outName, pattern] = expected[format];
    const plan = buildBatchExportPlan([doc, { ...doc, id: 'b', writebackDisabled: true }], { format });
    assert.equal(plan.format, format);
    assert.equal(plan.items[0].docId, 'a');
    assert.equal(plan.items[0].outName, outName);
    assert.match(plan.items[0].text, pattern);
    assert.deepEqual(plan.items[0].stats, stats);
    assert.equal(plan.items[1].skipped, format === 'original');
    assert.deepEqual(plan.summary, { total: 2, exportable: format === 'original' ? 1 : 2, skipped: format === 'original' ? 1 : 0 });
    if (format === 'original') {
      assert.equal(plan.items[1].text, '');
      assert.equal(plan.items[1].skipReason, '该文档已锁定原格式回写');
    }
  }

  const jsonDoc = { id: 'json', name: 'chapter.json', rawText: jsonText, ...parseJsonScript(jsonText) };
  const jsonPlan = buildBatchExportPlan([jsonDoc], { format: 'original' });
  assert.equal(jsonPlan.items[0].text, serializeDocument(jsonDoc, { exportCopy: true }));
  assert.deepEqual(JSON.parse(jsonPlan.items[0].text), JSON.parse(jsonText));

  const failurePlan = buildBatchExportPlan([doc, jsonDoc, { ...doc, id: 'c' }], {
    format: 'original',
    serializeOriginal(item) {
      if (item.id === 'a') return null;
      if (item.id === 'json') throw new Error('无效的原格式');
      return 'ok';
    },
  });
  assert.deepEqual(failurePlan.summary, { total: 3, exportable: 1, skipped: 2 });
  assert.equal(failurePlan.items[1].skipReason, '无效的原格式');
});

test('合并文本分隔文档并跳过不可导出项', () => {
  const items = [
    { name: 'first.txt', text: 'first\n' },
    { name: 'locked.txt', text: 'excluded', skipped: true },
    { name: 'second.md', text: '# Second' },
  ];
  for (const format of ['bilingual', 'target', 'markdown', 'original']) {
    assert.equal(buildCombinedExportText(items, { format }), '===== first.txt =====\nfirst\n\n===== second.md =====\n# Second');
  }
});

test('合并 CSV 只保留首份非空文件的表头和 BOM，保留引号内换行', () => {
  const items = [
    { text: '' },
    { text: '\uFEFFsource,target\r\na,"译\r\n文"\r\n' },
    { text: '\uFEFFsource,target\r\n' },
    { text: '\uFEFFsource,target\r\nexcluded,ignored\r\n', skipped: true },
    { text: '\uFEFFsource,target\r\nb,文' },
  ];
  const csv = buildCombinedExportText(items, { format: 'csv', nl: '\r\n' });
  assert.equal(csv, '\uFEFFsource,target\r\na,"译\r\n文"\r\nb,文\r\n');
  assert.deepEqual(parseCsv(csv), [['source', 'target'], ['a', '译\r\n文'], ['b', '文']]);
});
