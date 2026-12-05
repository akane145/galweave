import assert from 'node:assert/strict';
import test from 'node:test';
import { BUILTIN_FORMAT_PRESETS, rankFormatCandidates } from '../src/core/format-presets.js';
import {
  exportFormat, formatParas, mergeImportedFormatRules, parseFormatAny,
  parseImportedFormatRules, serializeFormatPack, validateFormatV2,
} from '../src/core/offline-formats.js';
import { rankFormats } from '../src/core/workers-client.js';
import { handleMessage } from '../src/core/workers/recognize.worker.js';
import { parseScriptText, serializeDocument } from '../src/services/document-codec.js';

const negatives = {
  circles: ['○01○原文\n●02●译文', '○ 原文\n● 译文'],
  diamonds: ['◇01◇原文\n◆02◆译文', '◇ 原文\n◆ 译文'],
  'jp-cn': ['JP[01] 原文\nCN[02] 译文', 'JP[] 原文\nCN[] 译文'],
  comment: ['// JP[01] 原文\nCN[02] 译文', '// 普通注释\nordinary_code();', '// JP[01] 原文\n普通文本'],
};

for (const preset of BUILTIN_FORMAT_PRESETS) {
  test(`${preset.presetId} validates and round-trips with strict negative examples`, () => {
    assert.doesNotThrow(() => validateFormatV2(preset));
    assert.ok(Object.isFrozen(preset.sourcePatterns[0].fragments));
    for (const nl of ['\n', '\r\n']) {
      const raw = '\uFEFF' + preset.sampleLines.join(nl) + nl;
      const doc = parseFormatAny(raw, preset);
      assert.deepEqual(doc.errors, []);
      assert.deepEqual(doc.unmatched, []);
      assert.equal(exportFormat(doc, formatParas(doc)), raw);
    }
    for (const raw of negatives[preset.presetId]) {
      const doc = parseFormatAny(raw, preset);
      assert.ok(doc.errors.length || doc.unmatched.length || !doc.records.length, raw);
    }
  });
}

test('user rules outrank presets and the worker fallback returns the same ranking', async () => {
  const preset = BUILTIN_FORMAT_PRESETS[0];
  const raw = preset.sampleLines.join('\n');
  const userRules = [{ ...validateFormatV2(preset), name: '我的规则' }];
  const ranking = rankFormatCandidates(raw, userRules);
  assert.equal(ranking.candidates[0].sourceKind, 'user');
  assert.equal(ranking.candidates[0].coverage, 1);
  assert.equal(ranking.candidates[1].sourceKind, 'preset');
  assert.deepEqual(handleMessage({ type: 'rankFormats', text: raw, userRules }), ranking);
  assert.deepEqual(await rankFormats(raw, userRules), ranking);
});

test('only unique full-file presets auto-apply and edited text preserves surrounding bytes', () => {
  const preset = BUILTIN_FORMAT_PRESETS[0];
  const raw = '\uFEFF' + preset.sampleLines.join('\r\n') + '\r\n\r\n';
  const parsed = parseScriptText(raw);
  assert.equal(parsed.appliedPreset, preset.title);
  assert.equal(serializeDocument(parsed), raw);
  parsed.paras[1].translation = '起风了。';
  assert.equal(serializeDocument(parsed), raw.replace('风吹了起来。', '起风了。'));

  const user = { ...validateFormatV2(preset), name: '自定义编号' };
  assert.equal(parseScriptText(raw, [user]).offlineRule.name, user.name);
  const ambiguous = parseScriptText(raw, [user, { ...user, name: '另一条规则' }]);
  assert.equal(ambiguous.ambiguousCandidates.length, 2);
});

test('near matches are writeback-disabled until a rule copy passes whole-file validation', () => {
  const preset = BUILTIN_FORMAT_PRESETS[0];
  const text = preset.sampleLines.join('\n') + '\n@bgm intro';
  const [candidate] = rankFormatCandidates(text, []).candidates;
  assert.equal(candidate.coverage, 5 / 6);
  assert.equal(candidate.unmatchedCount, 1);
  const ignored = { ...candidate.rule, ignore: ['@bgm'] };
  assert.equal(rankFormatCandidates(text + '\n  \n', [ignored]).candidates[0].coverage, 1);
  const parsed = parseScriptText(text);
  assert.equal(parsed.writebackDisabled, true);
  assert.equal(parsed.paras.length, 2);
  assert.throws(() => serializeDocument(parsed), /禁止/);
  const fixed = parseScriptText(text, [], { selectedOfflineRule: ignored });
  assert.equal(serializeDocument(fixed), text);
  assert.deepEqual(preset.ignore, []);
});

test('unsupported text gets guidance and an invalid selected rule cannot unlock writeback', () => {
  const raw = 'one\ntwo\nthree';
  const parsed = parseScriptText(raw);
  assert.equal(parsed.writebackDisabled, true);
  assert.deepEqual(parsed.formatGuidance.candidates, []);
  const selected = parseScriptText(raw, [], { selectedOfflineRule: BUILTIN_FORMAT_PRESETS[0] });
  assert.equal(selected.selectedRuleRejected, true);
  assert.equal(selected.writebackDisabled, true);
});

test('partial scans never turn a sampled exact match into an auto-applied preset', () => {
  const text = Array.from({ length: 1000 }, (_, i) => `JP[${i}] 原文\nCN[${i}] 译文`).join('\n') + '\n@bgm intro';
  const ranking = rankFormatCandidates(text, []);
  assert.equal(ranking.partialScan, true);
  assert.equal(ranking.candidates[0].coverage, 1);
  const result = parseScriptText(text);
  assert.equal(result.appliedPreset, undefined);
  assert.equal(result.writebackDisabled, true);
  assert.equal(result.paras.length, 1000);
});

test('packs preserve metadata and samples, skip equivalent rules, and suffix colliding names', () => {
  const [first, second] = BUILTIN_FORMAT_PRESETS.map(validateFormatV2);
  const meta = { name: '示例', author: '作者', tool: '工具', notes: '备注' };
  const samples = { '示例': ['原文', '译文'] };
  const pack = parseImportedFormatRules(serializeFormatPack([
    { ...first, name: '重复' }, { ...second, name: first.name },
  ], { meta, samples }));
  assert.deepEqual(pack.meta, meta);
  assert.deepEqual(pack.samples, samples);
  const merged = mergeImportedFormatRules([first], pack.rules);
  assert.equal(merged.duplicateCount, 1);
  assert.equal(merged.rules[1].name, first.name + ' (2)');
});
