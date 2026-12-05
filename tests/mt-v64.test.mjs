import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { compileModule } from 'svelte/compiler';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as mt from '../src/core/mt.js';
import { formatParas, parseFormat } from '../src/core/offline-formats.js';
import { makePara, parseFile, transValue } from '../src/core/parsers.js';
import { addEntry, emptyTm } from '../src/core/tm.js';

test('glossary keeps only source hits and caps both groups by key length', () => {
  const glossary = {
    names: { 葵: '小葵', 一ノ瀬: '一之濑', 無関係: '无关' },
    terms: { 学園: '学校', 星見学園: '观星学园', '': '空' },
  };
  const texts = ['葵は星見学園に行く', '一ノ瀬が来た', null];
  assert.deepEqual(mt.filterGlossaryForTexts(glossary, texts), {
    names: { 葵: '小葵', 一ノ瀬: '一之濑' }, terms: { 学園: '学校', 星見学園: '观星学园' },
  });
  assert.deepEqual(mt.filterGlossaryForTexts(glossary, texts, { maxEntries: 2 }), {
    names: { 一ノ瀬: '一之濑' }, terms: { 星見学園: '观星学园' },
  });
  const emptyGlossary = { names: {}, terms: {} };
  assert.deepEqual(mt.filterGlossaryForTexts(), emptyGlossary);
  assert.deepEqual(mt.filterGlossaryForTexts(glossary, []), emptyGlossary);
  assert.deepEqual(mt.filterGlossaryForTexts(glossary, texts, { maxEntries: 0 }), emptyGlossary);
  assert.deepEqual(mt.filterGlossaryForTexts({ terms: { 未登場: '未出场' } }, texts), emptyGlossary);
});

test('scene windows respect attached comments and standalone labels in parsed dialogue', () => {
  const { paras } = parseFile([
    '前の場面', '// ===\n新しい場面', '#NOTTRANS\n隣の台詞', 'もう一言', '*next_scene', '次の場面',
  ].join('\n\n'));
  assert.deepEqual(mt.sliceSceneWindow(paras, 2, 8), paras.slice(1, 4));
  assert.deepEqual(mt.sliceSceneWindow(paras, 0, 8), paras.slice(0, 1));
  assert.deepEqual(mt.sliceSceneWindow(paras, 5, 8), paras.slice(5));
  assert.deepEqual(mt.sliceSceneWindow(paras, 2, 0), [paras[2]]);
  assert.deepEqual(mt.sliceSceneWindow(paras, -1, 2), []);
  assert.deepEqual(mt.sliceSceneWindow(), []);
  const leadingGap = [{ content: 'ここまで' }, { content: '翌朝', rawBefore: '\n#scene day2\n' }];
  assert.deepEqual(mt.sliceSceneWindow(leadingGap, 1, 2), leadingGap.slice(1));
});

test('scene windows read raw gaps between offline format records', () => {
  const rule = { version: 1, name: '编号配对', source: 'JP[{id}] {text}', target: 'CN[{id}] {text}', pairing: 'id', ignore: ['#'] };
  const raw = [
    'JP[1] 前の場面', 'CN[1] 上一幕', '#scene day2', 'JP[2] 台詞', 'CN[2] 对白',
    '', 'JP[3] 続き', 'CN[3] 继续', '', '', 'JP[4] 翌日', 'CN[4] 第二天',
  ].join('\r\n');
  const paras = formatParas(parseFormat(raw, rule));
  assert.deepEqual(mt.sliceSceneWindow(paras, 1, 3), paras.slice(1, 3));
});

test('TM examples are an optional style reference in the speech prompt', () => {
  const block = mt.buildTmExamplesBlock([
    { src: '今朝はいい天気ですね。', dst: '今早天气不错呢。', name: '葵', score: 0.9 },
    { src: '明日もいい天気ですね。', dst: '明天也是好天气呢。', score: 0.8 },
  ]);
  assert.match(block, /仅供保持用词与口吻一致，不要照抄/);
  assert.match(block, /今朝はいい天気ですね。.*今早天气不错呢。/);
  assert.match(block, /明日もいい天気ですね。.*明天也是好天气呢。/);
  assert.equal(mt.buildSpeechPrompt({ contextBlock: '上下文', tmExamplesBlock: block }), `上下文\n\n${block}`);
  assert.equal(mt.buildTmExamplesBlock(), '');
  assert.equal(mt.buildTmExamplesBlock([{ src: '', dst: '无原文' }]), '');
  assert.equal(mt.buildSpeechPrompt({ contextBlock: '上下文', tmExamplesBlock: '' }), '上下文');
  assert.equal(mt.buildSpeechPrompt(), '');
});

async function loadMtState() {
  // Compile the real Runes stores in memory so the tests drive the same controllers as the UI.
  const hook = registerHooks({
    load(url, context, nextLoad) {
      if (!url.startsWith('file:') || !url.endsWith('.svelte.js')) return nextLoad(url, context);
      const source = readFileSync(new URL(url), 'utf8');
      return {
        format: 'module', shortCircuit: true,
        source: compileModule(source, { generate: 'client', filename: new URL(url).pathname }).js.code,
      };
    },
  });
  try {
    return {
      ...await import('../src/state/mt.svelte.js'),
      ...await import('../src/state/documents.svelte.js'),
      ...await import('../src/state/workspace.svelte.js'),
      ...await import('../src/state/tm.svelte.js'),
      ...await import('../src/state/glossary.svelte.js'),
    };
  } finally {
    hook.deregister();
  }
}

function mockBrowser(t) {
  const storage = new Map();
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
  });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, 'localStorage', saved);
    else delete globalThis.localStorage;
  });
  return (glossary) => storage.set('galtrans_glossary_v1', JSON.stringify(glossary));
}

function reply(content) {
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) };
}

test('LLM row prompts use confirmed similar TM and the scene glossary, with Sakura isolated', async (t) => {
  const saveGlossary = mockBrowser(t);
  const { mtState, documentsStore, tmState, tmKeyForDoc, translateSingleRow, glossaryState, loadGlossaryForDoc } = await loadMtState();
  const source = '今日はとてもいい天気ですね。';
  const { paras } = parseFile(`前の場面の桜\n\n#scene day2\n${source}\n\nその先に星見学園が見える。`);
  paras[1].name = '葵';
  const { session: doc } = documentsStore.open({ name: 'prompt.ks', paras });
  t.after(() => documentsStore.close(doc.id));
  saveGlossary({
    names: { 葵: '小葵' }, terms: { 桜: '旧场景词条', 星見学園: '观星学园', 天気: '天气', 未登場: '未命中词条' },
    personas: { 葵: { tone: '人设标记', addresses: '称呼标记' } },
  });
  await loadGlossaryForDoc(doc);
  tmState.projectKey = tmKeyForDoc(doc);
  let memory = emptyTm();
  for (const [src, dst, name, status] of [
    [source, '相同原文不作范例', '別人', 'confirmed'],
    ['今日はとてもいい天気ですよ。', '草稿不作范例', '', 'draft'],
    ['昨日はとてもいい天気ですね。', '确认范例一', '', 'confirmed'],
    ['明日はとてもいい天気ですね。', '确认范例二', '', 'confirmed'],
    ['今夜はいい天気ですね。', '确认范例三', '', 'confirmed'],
    ['一緒に出かけよう。', '低相似度不作范例', '', 'confirmed'],
  ]) {
    memory = addEntry(memory, src, dst, Date.now(), { name, status });
  }
  tmState.data = memory;
  const llm = { baseUrl: 'http://127.0.0.1:9', model: 'test', contextTurns: 0 };
  const requests = [];
  globalThis.fetch = async (_url, opts) => {
    requests.push(JSON.parse(opts.body).messages.at(-1).content);
    return reply('测试译文');
  };
  mtState.initialized = true;
  await mt.setProviderConfig('llm', llm);
  assert.equal(await translateSingleRow(1, { doc, provider: 'llm' }), true);
  assert.match(requests[0], /确认范例一/);
  assert.match(requests[0], /确认范例二/);
  assert.match(requests[0], /小葵/);
  assert.match(requests[0], /观星学园/);
  assert.match(requests[0], /人设标记/);
  assert.match(requests[0], /称呼标记/);
  assert.doesNotMatch(requests[0], /前の場面|旧场景词条|未命中词条|不作范例|确认范例三/);

  await mt.setProviderConfig('llm', { ...llm, useFullGlossary: true });
  assert.equal(await translateSingleRow(1, { doc, provider: 'llm' }), true);
  assert.match(requests[1], /未命中词条/);

  await mt.setProviderConfig('sakura', { host: 'http://127.0.0.1:9', model: 'test', promptVersion: 'v1.0' });
  assert.equal(await translateSingleRow(1, { doc, provider: 'sakura' }), true);
  assert.equal(requests[2], mt.buildSakuraUserText(source, mt.buildGlossaryText(glossaryState.data.names, glossaryState.data.terms)));
});

test('a background batch keeps its document, glossary and history until the target closes', { timeout: 5000 }, async (t) => {
  const saveGlossary = mockBrowser(t);
  const { platform } = await import('../src/platform/adapter.js');
  const {
    mtState, documentsStore, workspace, glossaryState, loadGlossaryForDoc, startBatchMt, getMtTaskView,
    onMtDocumentSwitch, jumpToActiveBatchDoc, bumpRowEditVersion, translateSingleRow,
  } = await loadMtState();
  const { session: other } = documentsStore.open({ name: 'other.ks', paras: [makePara('別の台詞')] });
  const { session: target } = documentsStore.open({
    name: 'target.ks', paras: ['一つ目の学校', '二つ目の学校', '三つ目の学校'].map((text) => makePara(text)),
  });
  t.after(() => {
    documentsStore.close(target.id);
    documentsStore.close(other.id);
  });
  const flushed = Promise.withResolvers();
  t.mock.method(platform, 'saveProgress', async (doc, paras) => {
    if (doc === target) flushed.resolve(paras);
  });
  saveGlossary({ terms: { 学校: '磁盘旧术语' } });
  await loadGlossaryForDoc(target);
  glossaryState.data.terms.学校 = '目标项目术语';
  await mt.setProviderConfig('llm', { baseUrl: 'http://127.0.0.1:9', model: 'test', contextTurns: 3, timeoutMs: 3000 });
  await mt.setProviderConfig('sakura', { host: 'http://127.0.0.1:8', model: 'test', timeoutMs: 3000 });
  mtState.initialized = true;
  mtState.useTmFirst = false;
  const seen = [Promise.withResolvers(), Promise.withResolvers(), Promise.withResolvers()];
  const responses = seen.map(() => Promise.withResolvers());
  const previewSeen = Promise.withResolvers();
  const previewResponse = Promise.withResolvers();
  let requestIndex = 0;
  globalThis.fetch = (url, opts) => {
    if (new URL(url).port === '8') {
      previewSeen.resolve(opts.signal);
      return previewResponse.promise;
    }
    const index = requestIndex++;
    seen[index].resolve({ messages: JSON.parse(opts.body).messages, signal: opts.signal });
    return responses[index].promise;
  };
  const preview = translateSingleRow(0, { doc: target, provider: 'sakura' });
  const previewSignal = await previewSeen.promise;
  const run = startBatchMt({ provider: 'llm' });
  const first = await seen[0].promise;
  documentsStore.activate(other.id);
  onMtDocumentSwitch(target.id, other.id);
  assert.equal(first.signal.aborted, false);
  assert.equal(previewSignal.aborted, false);
  assert.equal(mtState.batchRunning, true);
  documentsStore.editRow(other.id, 0, { translation: '手改另一文档' }, { recordUndo: true });
  bumpRowEditVersion(other.id, 0);
  saveGlossary({ terms: { 学校: '另一项目术语' } });
  await loadGlossaryForDoc(other);

  previewResponse.resolve(reply('已被批量任务接管的预览'));
  assert.equal(await preview, false);
  responses[0].resolve(reply('目标译文一'));
  const second = await seen[1].promise;
  assert.equal(documentsStore.activeId, other.id);
  assert.equal(transValue(target.paras[0]), '目标译文一');
  assert.equal(target.undoStack.length, 1);
  assert.equal(transValue(other.paras[0]), '手改另一文档');
  assert.equal(other.undoStack.length, 1);
  assert.match(second.messages.at(-1).content, /目标项目术语/);
  assert.doesNotMatch(second.messages.at(-1).content, /另一项目术语/);
  assert.equal(second.messages.find((message) => message.role === 'assistant')?.content, '目标译文一');
  assert.deepEqual(mt.getLlmContext(other.id), []);

  assert.equal(jumpToActiveBatchDoc(), true);
  onMtDocumentSwitch(other.id, target.id);
  assert.equal(documentsStore.activeId, target.id);
  assert.equal(workspace.workbenchTab, 'mt');
  responses[1].resolve(reply('目标译文二'));
  const third = await seen[2].promise;
  assert.deepEqual(third.messages.filter((message) => message.role === 'assistant').map((message) => message.content), [
    '目标译文一', '目标译文二',
  ]);
  documentsStore.activate(other.id);
  onMtDocumentSwitch(target.id, other.id);
  documentsStore.close(target.id);
  assert.equal(third.signal.aborted, true);
  assert.equal(mtState.batchRunning, false);
  assert.equal(getMtTaskView().stopped, true);
  responses[2].resolve(reply('迟到译文'));
  await run;
  const savedParas = await flushed.promise;
  assert.deepEqual(savedParas.map(transValue), ['目标译文一', '目标译文二', '']);
  assert.deepEqual(target.paras.map(transValue), ['目标译文一', '目标译文二', '']);
  assert.deepEqual(mt.getLlmContext(target.id), []);
  assert.equal(transValue(other.paras[0]), '手改另一文档');
});
