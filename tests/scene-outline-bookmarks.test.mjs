import assert from 'node:assert/strict';
import test from 'node:test';
import { activeSceneForRow, extractSceneOutline } from '../src/core/scene-outline.js';
import { evaluateScriptDelivery } from '../src/core/delivery-checklist.js';
import { applyProofData, collectProofData, computeProofStats } from '../src/state/proof-logic.js';

test('raw headers map to following paragraphs, even with repeated originals', () => {
  const paras = ['導入', '同じ', '同じ', '最後'].map((orig, i) => ({ orig, done: i !== 1 }));
  const outline = extractSceneOutline(paras, { rawText: '導入\n*arrival\n同じ\n// === 朝 ===\n同じ\n#scene Night\n最後' });
  assert.deepEqual(outline.map(({ title, startRow, endRow, percent }) => [title, startRow, endRow, percent]), [
    ['arrival', 1, 1, 0], ['朝', 2, 2, 100], ['Night', 3, 3, 100],
  ]);
  assert.equal(activeSceneForRow(outline, 0), null);
  assert.equal(activeSceneForRow(outline, 2), outline[1]);
  assert.equal(activeSceneForRow(outline, 4), null);
});

test('ID prefixes and leading comments make contiguous sections', () => {
  const paras = [
    { id: 'ch01_001', done: true }, { id: 'ch01_002', done: false },
    { id: 'ch02_001', done: true }, { id: 'ch02_002', before: '■終章', done: true },
  ];
  const outline = extractSceneOutline(paras);
  assert.deepEqual(outline.map(({ title, startRow, endRow, doneRows, percent }) => [title, startRow, endRow, doneRows, percent]), [
    ['ch01', 0, 1, 1, 50], ['ch02', 2, 2, 1, 100], ['終章', 3, 3, 1, 100],
  ]);
});

test('custom markers use physical lines and raw marker rows map forward', () => {
  const rawText = '*opening\r\n% act Bridge\r\nunmatched source\r\n【第二章 夜】\r\n別の文';
  const paras = [
    { orig: '*opening' },
    { orig: 'normalized source', lineIndex: 2, done: true },
    { orig: '別の文', sourceLine: 5, done: false },
  ];
  const outline = extractSceneOutline(paras, { rawText, customPattern: '^% act (?<title>.+)$' });
  assert.deepEqual(outline.map(({ title, startRow, endRow }) => [title, startRow, endRow]), [
    ['Bridge', 1, 1], ['第二章 夜', 2, 2],
  ]);
  assert.equal(extractSceneOutline(paras, { rawText, customPattern: '[' })[0].title, 'opening');
});

test('offline format source positions map headers when the originals are synthetic', () => {
  const paras = [{
    orig: '☆offline:1☆☆本文', offlineKey: '1',
    offlineDocument: { records: [{ key: '1', source: { line: 2 } }] },
  }];
  const [scene] = extractSceneOutline(paras, { rawText: '*intro\nJP: 本文\nCN: 正文' });
  assert.equal(scene.title, 'intro');
  assert.equal(scene.startRow, 0);
});

test('bookmark round-trips independently of status, annotations and delivery readiness', () => {
  for (const status of ['pending', 'approved', 'issue']) {
    const row = { orig: '最初', content: '最初', translation: '开头', done: true, pr: { status, annotations: [] } };
    const pinned = { ...row, pr: { ...row.pr, pinned: true } };
    const loaded = { ...row, pr: undefined };
    applyProofData([loaded], collectProofData([pinned]));
    assert.equal(loaded.pr.status, status);
    assert.equal(loaded.pr.pinned, true);
    assert.deepEqual(computeProofStats([loaded]), computeProofStats([row]));
    assert.equal(evaluateScriptDelivery({ paras: [loaded] }).ready, evaluateScriptDelivery({ paras: [row] }).ready);
  }
});
