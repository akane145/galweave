// tests/audit-regressions.test.mjs — v6.0.0 全量审查 P0/P1/P2/P3 回归单测
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BUILTIN_FORMATS, parseFormatAny, formatParas, exportFormat } from '../src/core/offline-formats.js';
import { parseScriptText, serializeDocument } from '../src/services/document-codec.js';
import { mergeSavedState, parseFile, getParseConf, setParseConf } from '../src/core/parsers.js';
import { applyNames } from '../src/core/glossary.js';
import { computeMatches, replaceOnce, replaceAllInParas, countMatches } from '../src/core/search.js';
import { replaceAllInParasDeltas } from '../src/core/search-remote.js';
import { buildReplacePlan, planReplaceCommit, commitReplaceEntries } from '../src/core/replace-apply.js';
import {
  snapshotId,
  parseIdToTime,
  snapshotTimeLabel,
  buildSnapshot,
  diffSnapshot,
  patchFromSnapshot,
  listFromDirEntries,
} from '../src/core/history.js';
import { createRecordPack, readRecordPack } from '../src/core/record-pack.js';
import { createDocumentRegistry } from '../src/state/document-registry.js';
import { createCommandRegistry } from '../src/state/commands.js';
import { visualWidth, wrapTextByWidth, suggestBreak } from '../src/core/width.js';
import { buildRowSegments } from '../src/ui/editor/row-segments.js';
import { normalizePath, dirnameOf, resolveStorageNamespace } from '../src/platform/adapter.js';
import { normalizeStat } from '../src/core/fileguard.js';
import { baselineRelPath } from '../src/core/mtbaseline.js';
import { decodeBrowserBytes, setBrowserFileHandle, writeBrowserFile } from '../src/core/fs.js';
import {
  chatCompletions,
  parseSseStream,
  parseNumberedLines,
  translateLinesBatched,
  registerProvider,
  setProviderConfig,
  translateText,
  resetLlmContext,
  getLlmContext,
} from '../src/core/mt.js';
import { searchComputeMatches, _dispose as disposeWorkers } from '../src/core/workers-client.js';

const CIRCLE_RULE = BUILTIN_FORMATS.find((f) => f.version === 2);

/* ---------------- P0-1 / P0-7: 浏览器编码与写回句柄隔离 ---------------- */

test('P0-7: decodeBrowserBytes 严格区分 EUC-JP / Shift-JIS / UTF-8 BOM 与有损字节', () => {
  // EUC-JP: 0xA4 0xE0 = む
  const euc = decodeBrowserBytes(new Uint8Array([0xa4, 0xe0]));
  assert.equal(euc.encoding, 'euc-jp');
  assert.equal(euc.content, 'む');
  assert.equal(euc.lossy, false);

  // UTF-8 BOM
  const bom = decodeBrowserBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x62]));
  assert.equal(bom.encoding, 'utf-8');
  assert.equal(bom.content, 'ab');
  assert.equal(bom.bom, true);
  assert.equal(bom.lossy, false);
});

test('P0-1: writeBrowserFile 不再回退全局句柄，杜绝保存 A 串写 B', async () => {
  let globalHandleWritten = false;
  let explicitHandleWritten = false;
  let savedAsWritten = false;
  const fakeGlobal = {
    async createWritable() {
      globalHandleWritten = true;
      return { async write() {}, async close() {} };
    },
  };
  const fakeOwn = {
    async createWritable() {
      explicitHandleWritten = true;
      return { async write() {}, async close() {} };
    },
  };
  const prevWin = globalThis.window;
  globalThis.window = {
    __TAURI_INTERNALS__: undefined,
    async showSaveFilePicker() {
      return {
        async createWritable() {
          savedAsWritten = true;
          return { async write() {}, async close() {} };
        },
      };
    },
  };
  try {
    setBrowserFileHandle(fakeGlobal);
    const resNoHandle = await writeBrowserFile('hello', 'b.txt');
    assert.equal(globalHandleWritten, false, '未传入会话句柄时绝不能写入全局句柄');
    assert.equal(savedAsWritten, true);
    assert.equal(resNoHandle.savedAs, true);

    const resOwn = await writeBrowserFile('hello', 'a.txt', { handle: fakeOwn });
    assert.equal(explicitHandleWritten, true);
    assert.equal(resOwn.saved, true);
  } finally {
    setBrowserFileHandle(null);
    globalThis.window = prevWin;
  }
});

/* ---------------- P0-2 / P1-1: 离线格式唯一命中、多档案歧义、空引号基线与原格式导出 ---------------- */

test('P0-2 & P1-1: 离线档案唯一命中、多档案歧义检测、空引号「」控制符基线与 serializeDocument 无损回写', () => {
  const raw = '【Alice】\n○001○「JP%p1;」\n●001●「」\n';
  const single = parseScriptText(raw, [CIRCLE_RULE]);
  assert.equal(single.ambiguousCandidates, null);
  assert.equal(single.offlineRule.name, CIRCLE_RULE.name);
  assert.equal(single.paras.length, 1);
  assert.equal(single.paras[0].hasNameSlot, false);

  // 空引号「」译文必须取原文控制符基线：缺少 %p1; 被拒绝，保留 %p1; 放行
  single.paras[0].translation = '「CN」';
  assert.throws(
    () => serializeDocument({ rawText: raw, paras: single.paras, offlineRule: single.offlineRule, offlineDocument: single.offlineDocument }),
    /控制标记/,
  );

  single.paras[0].translation = '「CN%p1;」';
  const exported = serializeDocument({
    rawText: raw,
    paras: single.paras,
    offlineRule: single.offlineRule,
    offlineDocument: single.offlineDocument,
  });
  assert.equal(exported, '【Alice】\n○001○「JP%p1;」\n●001●「CN%p1;」\n');

  // 多档案歧义必须返回 ambiguousCandidates，绝不静默降级丢行
  const dupRule = { ...CIRCLE_RULE, name: '重复档案副本' };
  const ambiguous = parseScriptText(raw, [CIRCLE_RULE, dupRule]);
  assert.equal(Array.isArray(ambiguous.ambiguousCandidates), true);
  assert.equal(ambiguous.ambiguousCandidates.length, 2);
  assert.equal(ambiguous.paras.length, 0);

  // writebackDisabled 明确禁止原文件写回
  assert.throws(() => serializeDocument({ rawText: raw, paras: [], writebackDisabled: true }), /禁止直接写回/);
});

/* ---------------- P1-4: 只读角色名全链路拦截 ---------------- */

test('P1-4: 只读角色名 (hasNameSlot === false) 全链路拒绝改写但仍可搜索与无损导出', () => {
  const raw = '【Alice】\n○001○「Hello」\n●001●「你好」\n';
  const doc = parseFormatAny(raw, CIRCLE_RULE);
  const paras = formatParas(doc);
  assert.equal(paras[0].hasNameSlot, false);
  assert.equal(paras[0].nameTr, 'Alice');

  // 1) 搜索可读（scope='name' 和 scope='all' 都可命中）
  const nameHits = computeMatches(paras, 'Alice', 'name', false);
  assert.equal(nameHits.length, 1);
  assert.equal(computeMatches(paras, 'Alice', 'all', false).some((m) => m.col === 'name'), true);

  // 2) 单次替换拒绝
  assert.equal(replaceOnce(paras[0], nameHits[0], '爱丽丝'), false);
  assert.equal(paras[0].nameTr, 'Alice');

  // 3) 批量替换与预览拒绝
  assert.equal(countMatches(paras, 'Alice', 'name', false).nameTotal, 0);
  assert.equal(replaceAllInParas(paras, 'Alice', '爱丽丝', 'name', false).nameTotal, 0);
  assert.equal(replaceAllInParasDeltas(paras, 'Alice', '爱丽丝', 'name', false).deltas.length, 0);
  assert.equal(buildReplacePlan(paras, 'Alice', '爱丽丝', 'name', false).rows.length, 0);
  const badCommit = planReplaceCommit({
    paras,
    rows: [{ i: 0, before: 'Alice', after: '爱丽丝', count: 1 }],
    picked: [0],
    field: 'nameTr',
  });
  assert.equal(badCommit.ok, false);
  assert.equal(badCommit.reason, 'readonly-name');
  commitReplaceEntries(paras, [{ i: 0, field: 'nameTr', value: '爱丽丝' }], 'nameTr');
  assert.equal(paras[0].nameTr, 'Alice');

  // 4) 术语表自动应用拒绝
  assert.equal(applyNames(paras, { Alice: '爱丽丝' }), 0);
  assert.equal(paras[0].nameTr, 'Alice');

  // 5) 进度恢复合并拒绝
  const merged = mergeSavedState(paras, [{ orig: paras[0].orig, translation: '新译', nameTr: '爱丽丝' }]);
  assert.equal(merged[0].nameTr, 'Alice');

  // 6) 历史快照恢复拒绝
  const snap = { version: 1, at: 1, reason: 'manual', total: 1, rows: [[paras[0].orig, '你好', '爱丽丝']] };
  assert.deepEqual(patchFromSnapshot(snap, paras), []);

  // 7) 文档注册表 editRow / undo 拒绝
  const reg = createDocumentRegistry();
  const { session } = reg.openSession({ name: 'test.txt', rawText: raw, paras });
  assert.equal(reg.editRow(session.id, 0, { nameTr: '爱丽丝' }), false);
  assert.equal(session.paras[0].nameTr, 'Alice');

  // 8) 记录包导入拒绝覆盖只读角色名
  const pack = createRecordPack({ document: { name: 'test.txt', rawText: raw, paras } });
  pack.document.rows[0].nameTr = '爱丽丝';
  const imported = readRecordPack(JSON.stringify(pack));
  assert.equal(imported.parsed.paras[0].nameTr, 'Alice');
  assert.equal(exportFormat(imported.parsed.paras[0].offlineDocument, imported.parsed.paras), raw);
});

/* ---------------- P0-6 / P1-2: 快照同秒唯一 ID 与重复原文不串行 ---------------- */

test('P0-6 & P1-2: 同秒快照不撞 ID，重复原文在快照和 mergeSavedState 中均不错行', () => {
  const t1 = new Date(2026, 8, 10, 21, 30, 5, 1).getTime();
  const t2 = new Date(2026, 8, 10, 21, 30, 5, 2).getTime();
  const id1 = snapshotId(t1);
  const id2 = snapshotId(t2);
  assert.notEqual(id1, id2);
  assert.equal(parseIdToTime(id1), t1);
  assert.equal(parseIdToTime(id2), t2);
  assert.equal(snapshotTimeLabel(id1), '2026-09-10 21:30:05');
  const listed = listFromDirEntries([
    { kind: 'file', name: `${id1}.json` },
    { kind: 'file', name: `${id2}.json` },
  ]);
  assert.deepEqual(listed.map((e) => e.id), [id2, id1]);

  // 重复原文：第 0 行为空，第 1 行有译文 → 恢复补丁必须幂等，绝不能挪到第 0 行
  const dupParas = [
    { isName: false, brackets: false, orig: 'SAME', content: 'SAME', translation: '', nameTr: '' },
    { isName: false, brackets: false, orig: 'SAME', content: 'SAME', translation: '第二行译文', nameTr: '' },
  ];
  const snap = buildSnapshot(dupParas, t1, 'auto');
  assert.equal(snap.reason, 'auto');
  assert.deepEqual(diffSnapshot(snap, dupParas).changed, []);
  assert.deepEqual(patchFromSnapshot(snap, dupParas), []);

  // mergeSavedState 对重复原文同样按出现次序对齐
  const freshDup = [
    { isName: false, brackets: false, orig: 'SAME', content: 'SAME', translation: '', nameTr: '' },
    { isName: false, brackets: false, orig: 'SAME', content: 'SAME', translation: '', nameTr: '' },
  ];
  const mergedDup = mergeSavedState(freshDup, dupParas);
  assert.equal(mergedDup[0].translation, '');
  assert.equal(mergedDup[1].translation, '第二行译文');
});

/* ---------------- P1-6 / P1-7 / P2-8: SSE 与请求体同步、批次重复编号、LLM 按会话隔离 ---------------- */

test('P1-6 & P2-8: chatCompletions 依最终请求体解析 SSE/JSON，parseSseStream 回传累加文本，parseNumberedLines 拒重复号', async () => {
  const prevFetch = globalThis.fetch;
  try {
    // 1) extraBody.stream=true 且无 onChunk → 走 SSE 解析
    globalThis.fetch = async () =>
      new Response('data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: [DONE]\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    const sseNoCb = await chatCompletions({
      base: 'http://127.0.0.1:8080',
      model: 'test',
      messages: [{ role: 'user', content: 'hi' }],
      streaming: false,
      onChunk: null,
      extraBody: { stream: true },
    });
    assert.equal(sseNoCb, '你好');

    // 2) extraBody.stream=false 覆盖 streaming=true → 走 JSON 解析
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '非流式结果' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    const jsonOverride = await chatCompletions({
      base: 'http://127.0.0.1:8080',
      model: 'test',
      messages: [{ role: 'user', content: 'hi' }],
      streaming: true,
      onChunk: () => {},
      extraBody: { stream: false },
    });
    assert.equal(jsonOverride, '非流式结果');

    // 3) parseSseStream 回调传 (chunk, acc)
    const pairs = [];
    const sseRes = new Response(
      'data: {"choices":[{"delta":{"content":"甲"}}]}\n\ndata: {"choices":[{"delta":{"content":"乙"}}]}\n\ndata: [DONE]\n\n',
    );
    await parseSseStream(sseRes, (c, acc) => pairs.push([c, acc]));
    assert.deepEqual(pairs, [['甲', '甲'], ['乙', '甲乙']]);
  } finally {
    globalThis.fetch = prevFetch;
  }

  // 4) parseNumberedLines 拒绝重复编号
  assert.equal(parseNumberedLines('1. good\n1. extra\n2. ok', 2), null);

  // 5) translateLinesBatched 拒绝非空源行的空译文
  registerProvider({
    id: 'test-batch-empty',
    name: 'test',
    isConfigured: () => true,
    async translate() {
      return '1. 甲\n2. ';
    },
  });
  assert.equal(await translateLinesBatched('test-batch-empty', ['A', 'B']), null);
});

test('P1-7: LlmProvider 按 sessionKey 隔离多轮上下文，防跨文档泄漏', async () => {
  const prevFetch = globalThis.fetch;
  let capturedBodies = [];
  try {
    resetLlmContext();
    await setProviderConfig('llm', {
      baseUrl: 'http://127.0.0.1:8080',
      model: 'mock-llm',
      contextTurns: 2,
      streaming: false,
    });
    globalThis.fetch = async (_url, init) => {
      capturedBodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: '译文' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    await translateText('llm', '文档A台词', null, null, '', { sessionKey: 'doc-A' });
    await translateText('llm', '文档B台词', null, null, '', { sessionKey: 'doc-B' });
    assert.equal(getLlmContext('doc-A').length, 1);
    assert.equal(getLlmContext('doc-B').length, 1);
    // 发送给文档 B 的请求绝不能包含文档 A 的对白
    assert.equal(JSON.stringify(capturedBodies[1]).includes('文档A台词'), false);
  } finally {
    resetLlmContext();
    globalThis.fetch = prevFetch;
  }
});

/* ---------------- P1-9 / P1-14 / P1-16 / P2-1 / P2-3 / P2-13 / P3-3 ---------------- */

test('P1-9 & P1-14: 基线按文档隔离，记录包去重批注 ID 并保留自定义 parseConf', () => {
  assert.notEqual(baselineRelPath('E:/vn/a.txt'), baselineRelPath('E:/vn/b.txt'));

  const oldConf = getParseConf();
  const customConf = { ...oldConf, open: '@', close: '&', regex: '' };
  setParseConf(customConf);
  const raw = '@1@Hello\n&1&你好\n';
  const parsed = parseFile(raw);
  parsed.paras[0].pr = {
    status: 'issue',
    annotations: [
      { id: 'dup', type: 'note', text: '1', resolved: false, created: 1 },
      { id: 'dup', type: 'note', text: '2', resolved: false, created: 2 },
      { id: '', type: 'note', text: '3', resolved: false, created: 3 },
    ],
  };
  const pack = createRecordPack({ document: { name: 'custom.txt', rawText: raw, paras: parsed.paras, parseConf: customConf } });
  setParseConf(oldConf); // 切回默认 ☆/★ 配置

  const restored = readRecordPack(JSON.stringify(pack));
  const ids = restored.parsed.paras[0].pr.annotations.map((a) => a.id);
  assert.equal(new Set(ids).size, 3);
  assert.ok(ids.every((id) => id.length > 0));

  // 用恢复出的会话级 parseConf 序列化，必须保留 & 标记而不是变成 ★
  const out = serializeDocument({
    rawText: raw,
    paras: restored.parsed.paras,
    nl: restored.parsed.nl,
    trailingBlank: restored.parsed.trailingBlank,
    parseConf: restored.pack.document.parseConf,
  });
  assert.match(out, /&1&你好/);
});

test('P1-16: 命令匹配拒绝 defaultPrevented 与 IME 组合态事件', () => {
  const reg = createCommandRegistry();
  reg.register({ id: 'test.cmd', title: 'Test', shortcut: 'Ctrl+Enter', run: () => {} });
  assert.equal(reg.matchEvent({ key: 'Enter', ctrlKey: true, defaultPrevented: true }), null);
  assert.equal(reg.matchEvent({ key: 'Enter', ctrlKey: true, isComposing: true }), null);
  assert.equal(reg.matchEvent({ key: 'Enter', ctrlKey: true })?.id, 'test.cmd');
});

test('P2-1 & P2-3: width.js 控制符统一口径 & row-segments.js 保持控制符原子高亮', () => {
  // 字体命令内含 [n] 不拆坏
  const wrapped = wrapTextByWidth('甲%fName[n]More;乙', 30);
  assert.equal(wrapped.length, 1);
  assert.equal(wrapped[0].text, '甲%fName[n]More;乙');
  assert.equal(wrapped[0].width, 2);

  // 双反斜杠 \\n 不残留单个反斜杠
  const doubleBs = wrapTextByWidth('第一\\\\n第二', 30);
  assert.deepEqual(doubleBs.map((l) => l.text), ['第一', '第二']);

  // 多行真实换行取最长单行宽度而非累加
  assert.equal(visualWidth('一二三\n四五'), 3);

  // 建议断点不切入 %f...; 内部
  const br = suggestBreak('一二三%fLongFontName;四五六七八九十', 6);
  assert.ok(br);
  assert.equal(br.before.includes('%fLongFontName;') || br.after.includes('%fLongFontName;'), true);

  // row-segments 搜索 r 命中 [r] 时保持 token 原子且标记 matched: true
  const segs = buildRowSegments(0, 'abc[r]def', [{ i: 0, col: 'orig', from: 4, to: 5 }]);
  assert.equal(segs.map((s) => s.text).join(''), 'abc[r]def');
  const tok = segs.find((s) => s.type === 'token');
  assert.ok(tok);
  assert.equal(tok.text, '[r]');
  assert.equal(tok.matched, true);
});

test('P2-13 & P0-4 & P3-3: 路径保留盘根/尾空格、fileguard 兼容 mtime_ms、workers-client 同步降级搜索', async () => {
  assert.equal(dirnameOf('C:\\script.txt'), 'C:/');
  assert.equal(normalizePath('E:\\dir\\file.txt '), 'E:/dir/file.txt ');
  const ns1 = resolveStorageNamespace({ name: 'same.txt', relPath: 'ch1/same.txt' }, false);
  const ns2 = resolveStorageNamespace({ name: 'same.txt', relPath: 'ch2/same.txt' }, false);
  assert.notEqual(ns1.stateKey, ns2.stateKey);

  assert.equal(normalizeStat({ exists: true, size: 10, mtime_ms: 999 }).mtimeMs, 999);

  disposeWorkers();
  const hits = await searchComputeMatches(
    [{ content: 'hello test', translation: '', nameTr: '', isName: false, id: '1' }],
    'test',
    'all',
    false,
  );
  assert.equal(hits.length, 1);
  assert.equal(hits[0].col, 'orig');
});
