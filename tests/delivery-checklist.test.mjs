import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBatchExportPlan, buildCombinedExportText, safeBatchFileName, safeBatchRelativePath } from '../src/core/batch-export.js';
import { evaluateScriptDelivery, filterChecklistBySubDir, summarizeDeliveryChecklist } from '../src/core/delivery-checklist.js';

function row(translation, extra = {}) {
  return { orig: 'こんにちは', content: 'こんにちは', translation, ...extra };
}

test('delivery uses editor completion, extended QA and proof counts with zero-based jump rows', () => {
  const result = evaluateScriptDelivery({ paras: [
    row('你好'),
    row(''),
    row('这是一句话かな', { content: '次へ[np]進む[r]' }),
    row('明白', { pr: { status: 'issue', annotations: [{}, { resolved: true }] } }),
  ] }, { qaOpts: { widthLimit: 6 } });
  assert.equal(result.untranslated, 1);
  assert.equal(result.firstUntranslatedRow, 1);
  assert.equal(result.controlIssues, 1);
  assert.equal(result.firstControlRow, 2);
  assert.equal(result.overflowIssues, 1);
  assert.equal(result.firstOverflowRow, 2);
  assert.equal(result.kanaIssues, 1);
  assert.equal(result.firstKanaRow, 2);
  assert.equal(result.unresolvedAnnotations, 2);
  assert.equal(result.firstAnnotationRow, 3);
  assert.equal(result.ready, false);
  assert.equal(evaluateScriptDelivery({ paras: [row('你好', { content: '原文[r]' })] }).controlIssues, 0);
  assert.equal(evaluateScriptDelivery({ paras: [row('你好', { content: '原文[r]' })] },
    { qaOpts: { checkControls: true } }).controlIssues, 1);
});

test('delivery distinguishes writeback blockers, encoding warnings and saved files', () => {
  const saved = { paras: [row('这句话')], isOpen: true };
  const ready = evaluateScriptDelivery(saved);
  assert.equal(ready.ready, true);
  assert.equal(ready.firstAnnotationRow, -1);
  assert.equal(ready.firstUntranslatedRow, -1);
  assert.equal(ready.firstControlRow, -1);
  const dirty = evaluateScriptDelivery({ ...saved, dirty: true, hasUnsavedAutosave: true });
  const autosave = evaluateScriptDelivery({ ...saved, isOpen: false, hasUnsavedAutosave: true });
  const encoding = evaluateScriptDelivery({ ...saved, writeEncoding: 'shift-jis' });
  assert.equal(dirty.unsavedKind, 'dirty');
  assert.equal(autosave.unsavedKind, 'autosave');
  assert.ok(encoding.encodingWarning);
  assert.equal(encoding.canExportOriginal, true);
  assert.equal(evaluateScriptDelivery({ ...saved, writeEncoding: 'euc-jp' }, { targetEncoding: 'utf-8' }).ready, true);
  assert.ok(evaluateScriptDelivery({ ...saved, sourceLossy: true }).encodingWarning);
  for (const bad of [{ ...saved, writebackDisabled: true }, { ...saved, parseError: '读取失败' }, { paras: [] }]) {
    const result = evaluateScriptDelivery(bad);
    assert.equal(result.canExportOriginal, false);
    assert.ok(result.blockReason);
    assert.equal(result.ready, false);
  }
  assert.deepEqual(summarizeDeliveryChecklist([ready, dirty, autosave, encoding]), {
    totalFiles: 4, readyFiles: 1, blockedFiles: 3, untranslatedRows: 0,
    controlIssues: 0, unresolvedAnnotations: 0, unsavedFiles: 2, encodingWarnings: 1, unopenedCount: 1,
  });
});

test('directory filters match complete path segments, including descendants', () => {
  const items = ['route_a/common.ks', 'route_b/common.ks', 'route_a/scene/next.ks', 'route_ab/common.ks', 'all/common.ks']
    .map((relPath) => ({ relPath }));
  assert.deepEqual(filterChecklistBySubDir(items, ''), items);
  assert.deepEqual(filterChecklistBySubDir(items, 'all'), items);
  assert.deepEqual(filterChecklistBySubDir(items, 'all/'), [items[4]]);
  assert.deepEqual(filterChecklistBySubDir(items, 'route_a\\'), [items[0], items[2]]);
  assert.deepEqual(filterChecklistBySubDir(items, 'route_b'), [items[1]]);
});

test('relative export keeps route names and sanitizes traversal and unsafe segments', () => {
  const used = new Set();
  assert.equal(safeBatchRelativePath('route_a\\common.ks', 'original', used), 'route_a/common.ks');
  assert.equal(safeBatchRelativePath('route_b/common.ks', 'original', used), 'route_b/common.ks');
  assert.equal(safeBatchRelativePath('route_a/common.ks', 'original', used), 'route_a/common_2.ks');
  assert.equal(safeBatchRelativePath('../route:bad/../CON/a?.ks', 'csv', used), 'route_bad/_CON/a_.csv');
  assert.equal(safeBatchRelativePath('C:\\route_a\\common.ks', 'original', used), 'route_a/common_3.ks');
  assert.equal(safeBatchRelativePath('route_a/.. /common.ks', 'original', used), 'route_a/common_4.ks');
});

test('batch plans opt into hierarchy while preserving flat names and combined text by default', () => {
  const docs = ['route_a/common.ks', 'route_b/common.ks'].map((relPath, id) => ({
    id, name: 'common.ks', relPath, paras: [row('你好')],
  }));
  const options = { format: 'original', serializeOriginal: () => 'script' };
  const nested = buildBatchExportPlan(docs, { ...options, preserveHierarchy: true });
  assert.deepEqual(nested.items.map((item) => item.outRelPath), docs.map((doc) => doc.relPath));
  assert.deepEqual(nested.items.map((item) => item.outName), docs.map((doc) => doc.relPath));
  const flat = buildBatchExportPlan(docs, options);
  assert.deepEqual(flat.items.map((item) => item.outName), ['common.ks', 'common_2.ks']);
  assert.ok(flat.items.every((item) => !('outRelPath' in item)));
  assert.deepEqual(flat.summary, { total: 2, exportable: 2, skipped: 0 });
  assert.equal(safeBatchFileName('route/COMMON.ks', 'original', new Set(['common.ks'])), 'COMMON_2.ks');
  const csv = buildBatchExportPlan(docs, { format: 'csv' });
  const combinedCsv = buildCombinedExportText(csv.items, { format: 'csv' });
  assert.equal(combinedCsv.trimEnd().split('\n').length, 3);
});
