import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeRowQA, makeQaIgnoreKey } from '../src/core/qa.js';
import { evaluateScriptDelivery } from '../src/core/delivery-checklist.js';
import { applyProofData, collectDiagnostics, collectProofData, computeProofStats } from '../src/state/proof-logic.js';

const row = () => ({ orig: '次へ[np]進む', content: '次へ[np]進む', translation: '继续かな', done: true });

test('ignore keys distinguish finding identity and control variants', () => {
  assert.equal(makeQaIgnoreKey({ kind: 'term', term: '城', expect: '城堡' }), 'term:城->城堡');
  assert.equal(makeQaIgnoreKey({ kind: 'control', ch: '[NP]', fullwidth: true }), 'control:[np]:fw');
  assert.equal(makeQaIgnoreKey({ kind: 'punct', ch: '「', unbalanced: true }), 'punct:「:u');
  assert.equal(makeQaIgnoreKey({ kind: 'kana', value: 'かな', i: 10 }), 'kana:かな');
});

test('inline and full-document kana checks honor ignores and whitelists', () => {
  const p = { ...row(), pr: { ignoredQa: ['kana:かな'] } };
  const opts = { checkKana: true };
  assert.deepEqual(analyzeRowQA(p, [], opts).issues.map(({ kind }) => kind), ['control']);
  assert.ok(analyzeRowQA(p, [], { ...opts, includeIgnored: true }).issues.some(({ kind }) => kind === 'kana'));
  const diag = collectDiagnostics([p], undefined, opts);
  assert.deepEqual(diag.ignoredItems.map(({ kind }) => kind), ['kana']);
  assert.equal(diag.total, diag.items.length);
  assert.ok(!diag.items.some(({ kind }) => kind === 'kana'));
  const whitelist = { ...opts, kanaWhitelist: ['かな'] };
  assert.ok(!analyzeRowQA(row(), [], whitelist).issues.some(({ kind }) => kind === 'kana'));
  assert.ok(!collectDiagnostics([row()], undefined, whitelist).items.some(({ kind }) => kind === 'kana'));
});

test('proof v1 and v2 persist normalized metadata on pending rows', () => {
  for (const duplicate of [false, true]) {
    const base = duplicate ? [row(), row()] : [row()];
    const edited = base.map((p, i) => i ? p : {
      ...p, pr: { status: 'pending', annotations: [], ignoredQa: ['kana:かな', '', 'kana:かな', 3], pinned: false },
    });
    const data = collectProofData(edited);
    assert.equal(data.version, duplicate ? 2 : 1);
    applyProofData(base, JSON.parse(JSON.stringify(data)));
    assert.deepEqual(base[0].pr, { status: 'pending', annotations: [], ignoredQa: ['kana:かな'] });
    assert.equal(base[1]?.pr, undefined);
    assert.deepEqual(computeProofStats(base), computeProofStats(base.map(() => row())));
  }
});

test('an active kana finding blocks readiness until it is ignored or whitelisted', () => {
  const paras = [{ ...row(), translation: '继续かな[np]' }];
  assert.equal(evaluateScriptDelivery({ paras }).ready, false);
  assert.equal(evaluateScriptDelivery({ paras }, { qaOpts: { kanaWhitelist: ['かな'] } }).ready, true);
  paras[0].pr = { ignoredQa: ['kana:かな'] };
  assert.equal(evaluateScriptDelivery({ paras }).ready, true);
});

test('delivery deducts ignored controls and overflow and applies the kana whitelist', () => {
  const p = row();
  const qaOpts = { widthLimit: 1, kanaWhitelist: ['かな'] };
  assert.equal(evaluateScriptDelivery({ paras: [p] }, { qaOpts }).ready, false);
  p.pr = { ignoredQa: ['control:[np]:miss', 'overflow:width'] };
  const result = evaluateScriptDelivery({ paras: [p] }, { qaOpts });
  assert.deepEqual([result.controlIssues, result.overflowIssues, result.kanaIssues], [0, 0, 0]);
  assert.deepEqual([result.firstControlRow, result.firstOverflowRow, result.firstKanaRow], [-1, -1, -1]);
  assert.equal(result.ready, true);
});
