import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRawDocumentView, filterRawLines, nearestMappedRow } from '../src/core/raw-source.js';
import { parseFormatAny, formatParas, BUILTIN_FORMATS } from '../src/core/offline-formats.js';
import { parseFile } from '../src/core/parsers.js';

const CIRCLE_RULE = BUILTIN_FORMATS.find((f) => f.version === 2);

test('buildRawDocumentView: 离线格式正确映射当前行原始片段与未规则化行', () => {
  const rawText = [
    '; 文件头',
    '【Alice】',
    '○001○「おはよう」',
    '●001●「早安」',
    'UNMATCHED_CMD_LINE',
    '○002○地の文',
    '●002●旁白',
  ].join('\n');

  const rule = { ...CIRCLE_RULE, ignore: [';'] };
  const offlineDocument = parseFormatAny(rawText, rule);
  const paras = formatParas(offlineDocument);
  const view = buildRawDocumentView({ rawText, paras, offlineDocument, offlineRule: rule });

  assert.equal(view.mode, 'offline');
  assert.equal(view.totalLines, 7);
  assert.equal(view.ignoredLines.length, 1);
  assert.equal(view.ignoredLines[0].line, 1);
  assert.equal(view.unmatchedLines.length, 1);
  assert.equal(view.unmatchedLines[0].line, 5);
  assert.equal(view.unmatchedLines[0].text, 'UNMATCHED_CMD_LINE');

  // 第 0 行（对话）对应 L2–L4
  assert.equal(view.rowMap[0].startLine, 2);
  assert.equal(view.rowMap[0].endLine, 4);
  assert.equal(view.rowMap[0].rawBlock, '【Alice】\n○001○「おはよう」\n●001●「早安」');

  // 第 1 行（旁白）对应 L6–L7
  assert.equal(view.rowMap[1].startLine, 6);
  assert.equal(view.rowMap[1].endLine, 7);

  // 未规则化行筛选与就近行定位
  const onlyUnmatched = filterRawLines(view.lines, { mode: 'unmatched' });
  assert.deepEqual(onlyUnmatched.map((l) => l.line), [5]);
  const withIgnored = filterRawLines(view.lines, { mode: 'unmatched', includeIgnored: true });
  assert.deepEqual(withIgnored.map((l) => l.line), [1, 5]);
  assert.equal(nearestMappedRow(view.lines, 5), 0);
});

test('buildRawDocumentView: 标准 ☆/★ 格式正确映射注释、原文与译文原始行', () => {
  const rawText = [
    '#META_HEAD',
    '☆001☆桐吾☆「おはよう」',
    '★001★桐吾★「早安」',
    '',
    '☆002☆☆静かな朝だった。',
  ].join('\n');

  const parsed = parseFile(rawText);
  const view = buildRawDocumentView({ rawText, paras: parsed.paras });

  assert.equal(view.mode, 'standard');
  assert.equal(view.rowMap[0].startLine, 1);
  assert.equal(view.rowMap[0].endLine, 3);
  assert.match(view.rowMap[0].rawBlock, /#META_HEAD/);
  assert.equal(view.rowMap[1].startLine, 5);
  assert.equal(view.rowMap[1].endLine, 5);
  assert.equal(view.unmatchedLines.length, 0);
});
