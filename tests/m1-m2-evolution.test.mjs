import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isRecordPackJson, detectJsonScript, parseJsonScript, serializeJsonScript } from '../src/core/json-script.js';
import { parseScriptText, serializeDocument } from '../src/services/document-codec.js';
import { nextMissingControlToken } from '../src/core/editor-navigation.js';
import { buildInconsistencyUnifyPlan, buildGlossaryMigrationPlan } from '../src/core/replace-apply.js';

/* ---------------- M1.1 社区 JSON 台本安全编解码 ---------------- */

test('M1: isRecordPackJson 与 detectJsonScript 严格分流记录包与社区台本', () => {
  const pack = JSON.stringify({ type: 'galweave-record-pack', version: 1, document: { name: 'a.txt', rawText: '☆1☆☆a\n' } });
  assert.equal(isRecordPackJson(pack), true);
  assert.equal(detectJsonScript(pack), null);

  const galtransl = JSON.stringify([
    { name: '桐吾', ori: '「おはよう」', message: '', voice: 'vo_001.ogg', idx: 10 },
    { ori: '静かな朝。', message: '', ruby: true, idx: 11 },
  ], null, 4);
  assert.equal(isRecordPackJson(galtransl), false);
  const det = detectJsonScript(galtransl);
  assert.equal(det?.mode, 'bilingual');
  assert.equal(det?.srcKey, 'ori');
  assert.equal(det?.dstKey, 'message');
  assert.equal(det?.nameKey, 'name');
});

test('M1: 双语 JSON 台本原位写回 100% 保留未知字段、4空格缩进与 CRLF', () => {
  const raw = '[\r\n    {\r\n        "idx": 10,\r\n        "name": "桐吾",\r\n        "name_cn": "桐吾",\r\n        "ori": "「おはよう」",\r\n        "message": "",\r\n        "voice": "vo_001.ogg"\r\n    },\r\n    {\r\n        "idx": 11,\r\n        "ori": "静かな朝。",\r\n        "message": "",\r\n        "custom": { "keep": 1 }\r\n    }\r\n]\r\n';
  const parsed = parseScriptText(raw, []);
  assert.equal(parsed.paras.length, 2);
  assert.equal(parsed.writebackDisabled, false);
  assert.equal(parsed.paras[0].hasNameSlot, true);
  assert.equal(parsed.paras[1].hasNameSlot, false);

  parsed.paras[0].translation = '「早上好」';
  parsed.paras[0].nameTr = '阿桐';
  parsed.paras[1].translation = '宁静的清晨。';

  const out = serializeDocument({ rawText: raw, paras: parsed.paras, jsonMeta: parsed.jsonMeta });
  assert.ok(out.includes('\r\n'));
  assert.ok(out.includes('        "voice": "vo_001.ogg"'));
  const obj = JSON.parse(out);
  assert.equal(obj[0].name_cn, '阿桐');
  assert.equal(obj[0].message, '「早上好」');
  assert.equal(obj[0].voice, 'vo_001.ogg');
  assert.deepEqual(obj[1].custom, { keep: 1 });
});

test('M1: 单语 {name, message} JSON 禁用原地覆写，仅允许 exportCopy 导出副本且保留未译原文', () => {
  const raw = JSON.stringify([
    { name: '真白', message: '「ねえ」', tag: 'ev01' },
    { name: '真白', message: '「待って」', tag: 'ev02' },
  ], null, 2);
  const parsed = parseJsonScript(raw);
  assert.equal(parsed?.jsonMeta.mode, 'monolingual');
  assert.equal(parsed?.writebackDisabled, true);

  parsed.paras[0].translation = '「呐」';
  assert.throws(() => serializeJsonScript(raw, parsed.paras, parsed.jsonMeta), /禁用原地覆盖/);

  const copy = serializeJsonScript(raw, parsed.paras, parsed.jsonMeta, { exportCopy: true });
  const arr = JSON.parse(copy);
  assert.equal(arr[0].message, '「呐」');
  assert.equal(arr[0].tag, 'ev01');
  assert.equal(arr[1].message, '「待って」'); // 未译行保留原文
});

/* ---------------- M2.1-2.3 零鼠控制符与统改预览 ---------------- */

test('M2.1: nextMissingControlToken 按序补齐缺失控制符且大小写不敏感', () => {
  assert.equal(nextMissingControlToken('あ[r]い[np]う%p10;', '啊'), '[r]');
  assert.equal(nextMissingControlToken('あ[r]い[np]う%p10;', '啊[R]咦'), '[np]');
  assert.equal(nextMissingControlToken('あ[r]い[np]う%p10;', '啊[r]咦[np]哦%p10;'), null);
});

test('M2.3: 同源异译统一与术语改名迁移预览精准筛选且默认排除已定稿行', () => {
  const paras = [
    { id: '1', name: '桐吾', nameTr: '桐吾', content: '「先輩、おはよう」', translation: '「学长，早上好」', brackets: true, isName: false, pr: { status: 'pending' } },
    { id: '2', name: '真白', nameTr: '真白', content: '「先輩、おはよう」', translation: '「前辈，早安」', brackets: true, isName: false, pr: { status: 'approved' } },
    { id: '3', name: '真白', nameTr: '真白', content: '「こんにちは」', translation: '「前辈，你好」', brackets: true, isName: false, pr: { status: 'pending' } },
  ];

  // 同源异译统一：target = 「前辈，早安」应命中第 0 行；若反向统一到 「学长，早上好」，第 1 行为 approved 默认不勾选
  const unify = buildInconsistencyUnifyPlan(paras, '「先輩、おはよう」', '学长，早上好');
  assert.deepEqual(unify.rows.map((r) => r.i), [1]);
  assert.deepEqual(unify.defaultPicked, []);

  // 术语迁移：将「先輩」旧译法「前辈」迁为「学长」→ 只应命中原文含「先輩」的第 1 行，绝不误伤原文不含「先輩」的第 2 行
  const mig = buildGlossaryMigrationPlan(paras, { src: '先輩', oldDst: '前辈', newDst: '学长', kind: 'term' });
  assert.deepEqual(mig.rows.map((r) => r.i), [1]);
  assert.equal(mig.rows[0].after, '「学长，早安」');
  assert.deepEqual(mig.defaultPicked, []); // 已定稿默认不勾选
});
