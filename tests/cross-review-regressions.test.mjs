// tests/cross-review-regressions.test.mjs — 双向交叉验收 P1/P2 修复回归测试
import assert from 'node:assert/strict';
import test from 'node:test';
import { detectJsonScript, parseJsonScript, serializeJsonScript } from '../src/core/json-script.js';
import { createRecordPack, readRecordPack } from '../src/core/record-pack.js';
import { buildExport, mergeSavedStateWithReport, parseFile } from '../src/core/parsers.js';
import { controlMisses } from '../src/core/qa.js';
import { detectSuggestedBreakToken } from '../src/core/editor-navigation.js';
import { buildGlossaryMigrationPlan, buildInconsistencyUnifyPlan, planReplaceCommit } from '../src/core/replace-apply.js';
import { mapSelectionAfterEdits, replaceTermsInLine } from '../src/core/glossary-batch.js';
import { parseScriptProgress, summarizeParsedParas } from '../src/core/project-progress.js';
import { resolveStorageNamespace } from '../src/platform/adapter.js';
import { createDocumentRegistry } from '../src/state/document-registry.js';
import { parseScriptText } from '../src/services/document-codec.js';

test('P1-5: 双语 JSON 原位保真写回不破坏 64 位大整数，且全量检查非字符串目标字段', () => {
  const raw = '[\n  {\n    "original": "おはよう",\n    "translation": "",\n    "voice": 9223372036854775807\n  },\n  {\n    "original": "またね",\n    "translation": "再见",\n    "voice": 1002\n  }\n]\n';
  const parsed = parseJsonScript(raw);
  assert.ok(parsed);
  parsed.paras[0].translation = '早安';
  const out = serializeJsonScript(raw, parsed.paras, parsed.jsonMeta);
  assert.ok(out.includes('"voice": 9223372036854775807'), '64 位大整数必须逐字节保留');
  assert.equal(JSON.parse(out)[0].translation, '早安');
  assert.equal(JSON.parse(out)[1].translation, '再见');

  // 第 41 条含对象型 translation 时，不应静默视作合法双语字符串覆盖
  const many = Array.from({ length: 42 }, (_, i) => (
    i === 40
      ? { original: `line-${i}`, translation: { nested: true } }
      : { original: `line-${i}`, translation: '' }
  ));
  assert.equal(detectJsonScript(JSON.stringify(many)), null);
});

test('P1-6: 社区 JSON 台本导出的记录包可正常回导，且 document-registry 撤销支持同时还原 pr 状态与批注', () => {
  const raw = JSON.stringify([
    { ori: '「こんにちは」', message: '「你好」', name: 'アリス', name_cn: '爱丽丝' },
  ], null, 2);
  const parsed = parseJsonScript(raw);
  const pack = createRecordPack({
    document: { name: 'scene.json', rawText: raw, encoding: 'utf-8', paras: parsed.paras },
  });
  const loaded = readRecordPack(JSON.stringify(pack));
  assert.equal(loaded.parsed.paras.length, 1);
  assert.equal(loaded.parsed.jsonMeta.mode, 'bilingual');
  assert.equal(loaded.parsed.paras[0].translation, '「你好」');

  // undo/redo 捕获并还原 pr 状态与批注
  const reg = createDocumentRegistry();
  const { session } = reg.openSession({
    name: 'a.txt',
    paras: [{ orig: '☆1☆☆hi', content: 'hi', translation: '旧', nameTr: '', src: 'human', done: true }],
  });
  reg.pushUndo(session.id, [0], { includePr: true });
  session.paras[0].translation = '新';
  session.paras[0].pr = { status: 'approved', annotations: [{ id: 'a1', type: 'note', text: '批注' }] };
  assert.equal(reg.undo(session.id), true);
  assert.equal(session.paras[0].translation, '旧');
  assert.equal(session.paras[0].pr, undefined);
  assert.equal(session.lastMutatedPr, true);
  assert.equal(reg.redo(session.id), true);
  assert.equal(session.paras[0].pr?.status, 'approved');
  assert.equal(session.paras[0].pr?.annotations?.length, 1);
});

test('P1-2: 离线 order 档案交换相同台词说话人时不串稿，浏览器目录命名空间保留 browser-dir 隔离', () => {
  const fresh = [
    { orig: '☆offline:0☆☆同じ台詞', content: '同じ台詞', name: 'B', offlineKey: '0', offlineKind: 'dialogue', translation: '', nameTr: 'B' },
    { orig: '☆offline:1☆☆同じ台詞', content: '同じ台詞', name: 'A', offlineKey: '1', offlineKind: 'dialogue', translation: '', nameTr: 'A' },
  ];
  const saved = [
    { orig: '☆offline:0☆☆同じ台詞', srcName: 'A', offlineKey: '0', offlineKind: 'dialogue', translation: 'A的译文', baseTrans: '', nameTr: 'A' },
    { orig: '☆offline:1☆☆同じ台詞', srcName: 'B', offlineKey: '1', offlineKind: 'dialogue', translation: 'B的译文', baseTrans: '', nameTr: 'B' },
  ];
  const res = mergeSavedStateWithReport(fresh, saved);
  assert.equal(res.restored, 0);
  assert.equal(res.paras[0].translation, '');
  assert.equal(res.paras[1].translation, '');

  const nsA = resolveStorageNamespace({ key: 'browser-dir:dir-projA-123/ch01.txt', relPath: 'ch01.txt', name: 'ch01.txt' }, false);
  const nsB = resolveStorageNamespace({ key: 'browser-dir:dir-projB-456/ch01.txt', relPath: 'ch01.txt', name: 'ch01.txt' }, false);
  assert.notEqual(nsA.stateKey, nsB.stateKey);
});

test('P1-8: detectSuggestedBreakToken 避免误取指令内片段或向单行脚本插入真实换行，buildExport 拒绝真实换行', () => {
  assert.equal(detectSuggestedBreakToken({ content: '%f[n];テスト' }), null);
  assert.equal(detectSuggestedBreakToken({ content: '普通日文台词' }), null);
  assert.equal(detectSuggestedBreakToken({ content: '普通日文台词' }, { allowNewline: true }), '\n');
  assert.equal(detectSuggestedBreakToken({ content: '前半[r]后半' }), '[r]');
  assert.equal(detectSuggestedBreakToken({ content: '前半[r]后半', offlineKey: '0' }), null);
  assert.equal(
    detectSuggestedBreakToken({ content: '无换行行' }, { docParas: [{ content: '甲<r>乙' }, { content: '丙' }] }),
    '<r>',
  );

  const parsed = parseFile('☆0001☆☆原文\n★0001★★译文\n');
  parsed.paras[0].translation = '第一行\n第二行';
  assert.throws(() => buildExport(parsed.paras, '\n', false), /真实换行符/);
});

test('P2-1: 项目进度统计与会话列表口径一致，且支持通过自定义解析器识别离线档案', () => {
  const nameAndLine = parseFile('☆0001☆NAME☆アリス\n★0001★【アリス】\n\n☆0002☆☆原文\n★0002★★译文\n');
  const s = summarizeParsedParas(nameAndLine.paras);
  assert.equal(s.total, 2);
  assert.equal(s.done, 2);

  const customRule = {
    version: 1,
    id: 'jp-cn',
    name: 'JP/CN',
    pairing: 'order',
    source: 'JP:{text}',
    target: 'CN:{text}',
    ignore: [],
  };
  const customRaw = 'JP:おはよう\nCN:早安\n\nJP:おやすみ\nCN:\n';
  const progress = parseScriptProgress(customRaw, 'custom.txt', {
    parse: (raw) => parseScriptText(raw, [customRule]),
  });
  assert.deepEqual(progress, { total: 2, done: 1, untranslated: 1, percent: 50 });
});

test('P2-2 & P2-3 & P2-5: 术语迁移保护控制符、替换校验行身份、Alt+T 光标映射与默认 QA 混合全角检测', () => {
  // P2-2 术语迁移不得破坏 %fred; 等控制符
  const mig = buildGlossaryMigrationPlan(
    [{ orig: '☆1☆☆赤', content: '赤', translation: '%fred;red 的玫瑰', name: '', id: '1' }],
    { src: '赤', oldDst: 'red', newDst: 'scarlet', kind: 'term' },
  );
  assert.equal(mig.rows.length, 1);
  assert.equal(mig.rows[0].after, '%fred;scarlet 的玫瑰');

  // P2-2 结构变化后原位行原文不同被 planReplaceCommit 拦截
  const uni = buildInconsistencyUnifyPlan(
    [{ orig: '☆1☆☆原文A', content: '原文A', translation: '旧译', name: '', id: '1' }],
    '原文A',
    '新译',
  );
  const shiftedParas = [{ orig: '☆2☆☆原文B', content: '原文B', translation: '旧译', name: '', id: '2' }];
  assert.equal(planReplaceCommit({ paras: shiftedParas, rows: uni.rows, picked: [0], field: 'translation' }).ok, false);

  // P2-3 Alt+T 选区映射
  const rep = replaceTermsInLine('魔法陣[r]魔法', { 魔法陣: '大法阵', 魔法: '法术' });
  assert.equal(rep.text, '大法阵[r]法术');
  const mapped = mapSelectionAfterEdits(6, 8, rep.edits);
  assert.deepEqual(mapped, { start: 6, end: 8 });

  // P2-5 混合全角误输（3 个 [r]，译文 1 个 [r] + 1 个 ［ｒ］ + 1 个漏写）在 onlyHard 默认检查中可见
  const misses = controlMisses({ content: '甲[r]乙[r]丙[r]丁', translation: '甲[r]乙［ｒ］丙丁' }, { onlyHard: true });
  assert.equal(misses.length, 1);
  assert.equal(misses[0].fullwidth, true);
});
