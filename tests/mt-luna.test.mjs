// mt-luna.test.mjs — LunaTranslator 协议移植、Sakura 增强、控制符宽容恢复与离线档案放行测试
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  detectApiType, normalizeGeminiModelsUrl, pickApiKey, resetApiKeyRotation,
  stripThinking, parseCustomJsonObject, sseTextToChunks, parseSseStream,
  chatCompletions, listModels,
  SAKURA_PROMPT_VERSIONS, detectSakuraPromptVersion, buildGlossaryText, buildSakuraMessagesV,
  setProviderConfig, getProviderConfig, migrateMtSettings,
  recoverProtectedTokens, translateTextProtected, translateLinesBatched,
} from '../src/core/mt.js';
import { maskProtectedTokens } from '../src/core/universal-parser.js';
import { parseFormat, exportFormat, formatParas } from '../src/core/offline-formats.js';
import { buildExport } from '../src/core/parsers.js';

function withMockEnv(fetchImpl, fn){
  const store = new Map();
  const savedLS = globalThis.localStorage;
  const savedFetch = globalThis.fetch;
  const savedWindow = globalThis.window;
  globalThis.window = {};
  globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  };
  globalThis.fetch = fetchImpl;
  return Promise.resolve(fn()).finally(() => {
    globalThis.localStorage = savedLS;
    globalThis.fetch = savedFetch;
    globalThis.window = savedWindow;
  });
}

function makeJsonResponse(data, status = 200){
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => (typeof data === 'string' ? data : JSON.stringify(data)),
  };
}

function makeSseResponse(chunks){
  const encoder = new TextEncoder();
  const queue = [...chunks];
  return {
    ok: true,
    status: 200,
    json: async () => ({}),
    text: async () => chunks.join(''),
    body: {
      getReader: () => ({
        read: async () => (queue.length
          ? { done: false, value: encoder.encode(queue.shift()) }
          : { done: true }),
      }),
    },
  };
}

/* ---------------- API 类型识别与 Gemini URL ---------------- */

test('detectApiType: 准确识别 gemini/claude/azure/deepseek/aliyuncs/openai', () => {
  assert.equal(detectApiType('https://generativelanguage.googleapis.com'), 'gemini');
  assert.equal(detectApiType('https://generativelanguage.googleapis.com/v1beta/models/'), 'gemini');
  assert.equal(detectApiType('https://proxy.example.com/v1beta'), 'gemini');
  assert.equal(detectApiType('https://proxy.example.com/v1beta/models/'), 'gemini');

  assert.equal(detectApiType('https://api.anthropic.com'), 'claude');
  assert.equal(detectApiType('https://api.anthropic.com/v1/messages'), 'claude');
  assert.equal(detectApiType('https://my-claude-relay.example.com/v1/messages'), 'claude');

  assert.equal(detectApiType('https://myres.openai.azure.com/openai/deployments/gpt4/chat/completions?api-version=2024-02-01'), 'azure');
  assert.equal(detectApiType('https://api.deepseek.com'), 'deepseek');
  assert.equal(detectApiType('https://api.deepseek.com/v1'), 'deepseek');
  assert.equal(detectApiType('https://dashscope.aliyuncs.com/compatible-mode/v1'), 'aliyuncs');

  assert.equal(detectApiType('https://api.openai.com/v1'), 'openai');
  assert.equal(detectApiType('http://127.0.0.1:8080'), 'openai');
  assert.equal(detectApiType(''), 'openai');
});

test('normalizeGeminiModelsUrl: 归一化为 {base}/v1beta/models', () => {
  assert.equal(normalizeGeminiModelsUrl('https://generativelanguage.googleapis.com'), 'https://generativelanguage.googleapis.com/v1beta/models');
  assert.equal(normalizeGeminiModelsUrl('https://generativelanguage.googleapis.com/v1beta'), 'https://generativelanguage.googleapis.com/v1beta/models');
  assert.equal(normalizeGeminiModelsUrl('https://generativelanguage.googleapis.com/v1beta/models/'), 'https://generativelanguage.googleapis.com/v1beta/models');
  assert.equal(normalizeGeminiModelsUrl('https://proxy.example.com/gemini/v1beta/'), 'https://proxy.example.com/gemini/v1beta/models');
  assert.equal(normalizeGeminiModelsUrl('https://proxy.example.com/gemini'), 'https://proxy.example.com/gemini/v1beta/models');
  assert.equal(normalizeGeminiModelsUrl(''), '');
});

/* ---------------- 多 Key 轮询 ---------------- */

test('pickApiKey: 支持 | 分隔多 Key 按 bucket 轮询与重置', () => {
  resetApiKeyRotation();
  assert.equal(pickApiKey(''), '');
  assert.equal(pickApiKey('  single-key  '), 'single-key');
  assert.equal(pickApiKey('k1 | | k2 | k3', 'llm'), 'k1');
  assert.equal(pickApiKey('k1 | | k2 | k3', 'llm'), 'k2');
  assert.equal(pickApiKey('k1 | | k2 | k3', 'llm'), 'k3');
  assert.equal(pickApiKey('k1 | | k2 | k3', 'llm'), 'k1');
  // 不同 bucket 互不干扰
  assert.equal(pickApiKey('a|b', 'other'), 'a');
  assert.equal(pickApiKey('a|b', 'other'), 'b');
  resetApiKeyRotation();
  assert.equal(pickApiKey('k1|k2', 'llm'), 'k1');
});

/* ---------------- 思考过程剥离与自定义 JSON ---------------- */

test('stripThinking: 移除 <think> 区块及 prefill 无开标签场景', () => {
  assert.equal(stripThinking('<think>先思考一下</think>\n\n你好'), '你好');
  assert.equal(stripThinking('前文<think>思考</think>后文'), '前文后文');
  assert.equal(stripThinking('prefill 推理过程\n</think>\n正式译文'), '正式译文');
  assert.equal(stripThinking('纯译文'), '纯译文');
  assert.equal(stripThinking(null), '');
});

test('parseCustomJsonObject: 安全解析字符串 JSON 与对象，非法值返回空对象', () => {
  assert.deepEqual(parseCustomJsonObject('{"x":1,"y":"a"}'), { x: 1, y: 'a' });
  assert.deepEqual(parseCustomJsonObject({ a: 2 }), { a: 2 });
  assert.deepEqual(parseCustomJsonObject(''), {});
  assert.deepEqual(parseCustomJsonObject('{bad json'), {});
  assert.deepEqual(parseCustomJsonObject('[1,2,3]'), {});
  assert.deepEqual(parseCustomJsonObject('123'), {});
});

test('流式思考过滤: sseTextToChunks 与 parseSseStream 跳过 reasoning_content 并滤除跨分片 <think>', async () => {
  const sse = [
    'data: {"choices":[{"delta":{"reasoning_content":"内嵌推理"}}]}',
    'data: {"choices":[{"delta":{"content":"<thi"}}]}',
    'data: {"choices":[{"delta":{"content":"nk>正在想"}}]}',
    'data: {"choices":[{"delta":{"content":"</think>\\n"}}]}',
    'data: {"choices":[{"delta":{"content":"你好"}}]}',
    'data: {"choices":[{"delta":{"content":"世界"}}]}',
    'data: [DONE]',
  ].join('\n\n');

  assert.deepEqual(sseTextToChunks(sse), ['你好', '世界']);
  assert.deepEqual(sseTextToChunks(sse, { hideThinking: false }), ['内嵌推理', '<thi', 'nk>正在想', '</think>\n', '你好', '世界']);

  // parseSseStream 跨网络分片且支持 prefill 无开标签 </think>
  const res = makeSseResponse([
    'data: {"choices":[{"delta":{"content":"<think>分片"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"推理</thi"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"nk>\\n正式"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"译文"}}]}\n\n',
    'data: [DONE]\n\n',
  ]);
  const streamed = [];
  const full = await parseSseStream(res, c => streamed.push(c));
  assert.equal(streamed.join(''), '正式译文');
  assert.equal(full, '正式译文');

  const prefillRes = makeSseResponse([
    'data: {"choices":[{"delta":{"content":"思考内容</think>\\n"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"最终结果"}}]}\n\n',
  ]);
  assert.equal(await parseSseStream(prefillRes, () => {}), '最终结果');
});

/* ---------------- Gemini / Claude / Azure / DeepSeek / Aliyuncs 协议 ---------------- */

test('chatCompletions: Gemini 原生协议请求构造、gemma-3 豁免与响应解析', async () => {
  const calls = [];
  await withMockEnv(async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return makeJsonResponse({
      candidates: [{
        content: {
          parts: [
            { thought: true, text: '内部思考' },
            { text: '早安' },
          ],
        },
      }],
    });
  }, async () => {
    const out = await chatCompletions({
      base: 'https://generativelanguage.googleapis.com',
      apiKey: 'g-key-1',
      model: 'gemini-2.5-flash',
      messages: [
        { role: 'system', content: '系统设定' },
        { role: 'user', content: 'おはよう' },
        { role: 'assistant', content: '早上好' },
        { role: 'user', content: 'おはよう2' },
      ],
      params: { temperature: 0.2, topP: 0.8, maxTokens: 512, frequencyPenalty: 0.1 },
      extraHeaders: '{"X-Custom":"1"}',
      extraBody: '{"candidateCount":1}',
    });
    assert.equal(out, '早安');

    await chatCompletions({
      base: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'g-key-2',
      model: 'gemma-3-27b-it',
      messages: [
        { role: 'system', content: '不应发送' },
        { role: 'user', content: 'テスト' },
      ],
    });
  });

  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=g-key-1');
  assert.equal(calls[0].headers['X-Custom'], '1');
  assert.deepEqual(calls[0].body.systemInstruction, { parts: [{ text: '系统设定' }] });
  assert.deepEqual(calls[0].body.contents.map(c => c.role), ['user', 'model', 'user']);
  assert.deepEqual(calls[0].body.generationConfig, { maxOutputTokens: 512, topP: 0.8, temperature: 0.2, frequencyPenalty: 0.1 });
  assert.equal(calls[0].body.safetySettings.length, 5);
  assert.ok(calls[0].body.safetySettings.every(s => s.threshold === 'BLOCK_NONE'));
  assert.equal(calls[0].body.candidateCount, 1);

  // gemma-3 不传 systemInstruction
  assert.equal(calls[1].body.systemInstruction, undefined);
});

test('chatCompletions: Gemini 流式请求走 streamGenerateContent?alt=sse&key=...', async () => {
  let reqUrl = '';
  const chunks = [];
  await withMockEnv(async (url) => {
    reqUrl = url;
    return makeSseResponse([
      'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"想"}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"你"}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"好"}]}}]}\n\n',
    ]);
  }, async () => {
    const out = await chatCompletions({
      base: 'https://generativelanguage.googleapis.com',
      apiKey: 'gk',
      model: 'gemini-2.5-flash',
      messages: [{ role: 'user', content: 'hi' }],
      streaming: true,
      onChunk: c => chunks.push(c),
    });
    assert.equal(out, '你好');
  });
  assert.equal(reqUrl, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse&key=gk');
  assert.deepEqual(chunks, ['你', '好']);
});

test('chatCompletions: Claude 原生协议（非流式与流式）', async () => {
  const calls = [];
  await withMockEnv(async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    if (calls.length === 1){
      return makeJsonResponse({
        content: [
          { type: 'thinking', thinking: '隐式思考' },
          { type: 'text', text: '克劳德译文' },
        ],
      });
    }
    return makeSseResponse([
      'data: {"type":"content_block_start","content_block":{"type":"text","text":"流"}}\n\n',
      'data: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"想"}}\n\n',
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"式译文"}}\n\n',
      'data: {"type":"message_stop"}\n\n',
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"不应出现"}}\n\n',
    ]);
  }, async () => {
    const r1 = await chatCompletions({
      base: 'https://api.anthropic.com',
      apiKey: 'sk-ant-1',
      model: 'claude-sonnet-4-20250514',
      messages: [
        { role: 'system', content: '你是翻译' },
        { role: 'user', content: 'テスト' },
      ],
      params: { temperature: 0.3, maxTokens: 2048 },
    });
    assert.equal(r1, '克劳德译文');

    const streamed = [];
    const r2 = await chatCompletions({
      base: 'https://proxy.example.com/v1/messages',
      apiKey: 'sk-ant-2',
      model: 'claude-sonnet-4-20250514',
      messages: [{ role: 'user', content: 'テスト' }],
      streaming: true,
      onChunk: c => streamed.push(c),
    });
    assert.equal(r2, '流式译文');
    assert.deepEqual(streamed, ['流', '式译文']);
  });

  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].headers['anthropic-version'], '2023-06-01');
  assert.equal(calls[0].headers['X-Api-Key'], 'sk-ant-1');
  assert.equal(calls[0].body.system, '你是翻译');
  assert.deepEqual(calls[0].body.messages, [{ role: 'user', content: 'テスト' }]);
  assert.equal(calls[1].url, 'https://proxy.example.com/v1/messages');
});

test('chatCompletions: Azure / DeepSeek / Aliyuncs qwen-mt 特殊处理', async () => {
  const calls = [];
  await withMockEnv(async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return makeJsonResponse({ choices: [{ message: { content: 'ok' } }] });
  }, async () => {
    const azureUrl = 'https://demo.openai.azure.com/openai/deployments/gpt4/chat/completions?api-version=2024-06-01';
    await chatCompletions({
      base: azureUrl,
      apiKey: 'az-key',
      model: 'gpt4',
      messages: [{ role: 'user', content: 'a' }],
    });

    await chatCompletions({
      base: 'https://api.deepseek.com',
      apiKey: 'ds-key',
      model: 'deepseek-chat',
      messages: [{ role: 'user', content: 'a' }],
    });

    await chatCompletions({
      base: 'https://api.deepseek.com',
      apiKey: 'ds-key',
      model: 'deepseek-reasoner',
      messages: [{ role: 'user', content: 'a' }],
      extraBody: '{"thinking":{"type":"enabled"}}',
    });

    await chatCompletions({
      base: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      apiKey: 'ali-key',
      model: 'qwen-mt-turbo',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'a' },
      ],
    });
  });

  assert.equal(calls[0].url, 'https://demo.openai.azure.com/openai/deployments/gpt4/chat/completions?api-version=2024-06-01');
  assert.equal(calls[0].headers['api-key'], 'az-key');
  assert.deepEqual(calls[1].body.thinking, { type: 'disabled' });
  assert.deepEqual(calls[2].body.thinking, { type: 'enabled' });
  assert.deepEqual(calls[3].body.messages, [{ role: 'user', content: 'a' }]);
});

/* ---------------- 拉取模型列表 ---------------- */

test('listModels: 按 Gemini / Claude / OpenAI 兼容协议拉取并排序', async () => {
  const calls = [];
  await withMockEnv(async (url, init) => {
    calls.push({ url, headers: init.headers });
    if (url.includes('generativelanguage.googleapis.com')){
      return makeJsonResponse({
        models: [
          { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent', 'countTokens'] },
          { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
          { name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent'] },
        ],
      });
    }
    if (url.includes('api.anthropic.com')){
      return makeJsonResponse({
        data: [{ id: 'claude-sonnet-4' }, { id: 'claude-3-5-haiku' }],
      });
    }
    return makeJsonResponse({
      data: [{ id: 'gpt-4o' }, { id: 'deepseek-chat' }],
    });
  }, async () => {
    assert.deepEqual(
      await listModels('https://generativelanguage.googleapis.com', 'gkey'),
      ['gemini-2.0-flash', 'gemini-2.5-pro']
    );
    assert.deepEqual(
      await listModels('https://api.anthropic.com', 'ckey'),
      ['claude-3-5-haiku', 'claude-sonnet-4']
    );
    assert.deepEqual(
      await listModels('https://api.deepseek.com', 'okey'),
      ['deepseek-chat', 'gpt-4o']
    );
  });

  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models?key=gkey');
  assert.equal(calls[1].url, 'https://api.anthropic.com/v1/models');
  assert.equal(calls[1].headers['anthropic-version'], '2023-06-01');
  assert.equal(calls[1].headers['X-Api-Key'], 'ckey');
  assert.equal(calls[2].url, 'https://api.deepseek.com/v1/models');
  assert.equal(calls[2].headers.Authorization, 'Bearer okey');
});

/* ---------------- Sakura 最新提示词与配置扩展 ---------------- */

test('Sakura 新版本识别与 Hy-MT2 / Index-Translate / v1.5 历史注入提示词', async () => {
  assert.ok(SAKURA_PROMPT_VERSIONS.includes('Hy-MT2'));
  assert.ok(SAKURA_PROMPT_VERSIONS.includes('Index-Translate'));
  assert.equal(detectSakuraPromptVersion('Hunyuan-MT2-7B-Hy-MT2'), 'Hy-MT2');
  assert.equal(detectSakuraPromptVersion('Index-Translate-14B'), 'Index-Translate');
  assert.equal(detectSakuraPromptVersion('sakura-qwen3-v1.5'), 'v1.5');
  assert.equal(detectSakuraPromptVersion('sakura-qwen2.5-v1.0'), 'v1.0');

  const gHy = buildGlossaryText({ 太郎: '太郎丸' }, { 魔法: '魔术' }, 'Hy-MT2');
  assert.equal(gHy, '太郎翻译成太郎丸\n魔法翻译成魔术');
  const mHyNoGloss = buildSakuraMessagesV('おはよう', '', 'Hy-MT2', [{ user: '前句', assistant: '前译' }]);
  assert.equal(mHyNoGloss.length, 3);
  assert.equal(mHyNoGloss[0].role, 'user');
  assert.equal(mHyNoGloss[1].role, 'assistant');
  assert.match(mHyNoGloss[2].content, /Simplified Chinese/);

  const mHyWithGloss = buildSakuraMessagesV('おはよう', gHy, 'Hy-MT2');
  assert.equal(mHyWithGloss.length, 1);
  assert.match(mHyWithGloss[0].content, /参考下面的翻译：\n太郎翻译成太郎丸\n魔法翻译成魔术/);

  const gIdx = buildGlossaryText({ 太郎: '太郎丸' }, { 魔法: '魔术' }, 'Index-Translate');
  assert.equal(gIdx, '太郎→太郎丸、魔法→魔术');
  const mIdxPlain = buildSakuraMessagesV('おはよう', '', 'Index-Translate');
  assert.equal(mIdxPlain.length, 1);
  assert.equal(mIdxPlain[0].role, 'user');
  assert.match(mIdxPlain[0].content, /请将以下日语文本翻译为简体中文/);
  const mIdxGloss = buildSakuraMessagesV('おはよう', gIdx, 'Index-Translate');
  assert.match(mIdxGloss[0].content, /1\. 【硬性要求】专名\/术语对照: 太郎→太郎丸、魔法→魔术/);

  const mV15Hist = buildSakuraMessagesV('おはよう', '太郎->太郎丸', 'v1.5', [{ user: 'u1', assistant: '昨晚谢谢你' }]);
  assert.match(mV15Hist[1].content, /^历史翻译：昨晚谢谢你\n\n参考以下术语表/);
  assert.match(mV15Hist[1].content, /结合历史剧情和上下文，将下面的文本从日文翻译成简体中文：\nおはよう/);

  // 配置默认值与旧配置迁移向后兼容
  const migrated = migrateMtSettings({ provider: 'llm', providers: { llm: { baseUrl: 'https://x', model: 'm' } } });
  assert.equal(migrated.provider, 'llm');
  await withMockEnv(async () => makeJsonResponse({}), async () => {
    const llmConf = await setProviderConfig('llm', { baseUrl: 'https://x', model: 'm' });
    assert.equal(llmConf.hideThinking, true);
    assert.equal(llmConf.autoNormalize, true);
    assert.equal(llmConf.extraHeaders, '');
    assert.equal(llmConf.extraBody, '');
    const sakuraConf = await getProviderConfig('sakura');
    assert.equal(sakuraConf.hideThinking, true);
    assert.equal(sakuraConf.autoNormalize, true);
    assert.equal(sakuraConf.extraHeaders, '');
    assert.equal(sakuraConf.extraBody, '');
    const llmOff = await setProviderConfig('llm', { baseUrl: 'https://x', model: 'm', autoNormalize: false });
    assert.equal(llmOff.autoNormalize, false);
    const sakuraOff = await setProviderConfig('sakura', { host: 'http://127.0.0.1:8080', autoNormalize: false });
    assert.equal(sakuraOff.autoNormalize, false);
  });
});

/* ---------------- recoverProtectedTokens 边界覆盖 ---------------- */

test('recoverProtectedTokens: 严格契约（合法与换行回填通过，重复/残损/缺失命令/乱序/新增裸命令均阻止）', async () => {
  // 1. 合法占位符无需修复
  const m1 = maskProtectedTokens('甲[r]乙%p100;丙');
  assert.deepEqual(recoverProtectedTokens('译甲⟦GWCTRL:0⟧译乙⟦GWCTRL:1⟧译丙', m1, m1.source), {
    text: '译甲[r]译乙%p100;译丙',
    repaired: false,
    warnings: [],
  });

  // 2. 换行类缺失按契约自动回填
  const mBreak = maskProtectedTokens('甲[r]乙%p100;丙');
  assert.equal(recoverProtectedTokens('译甲译乙⟦GWCTRL:1⟧译丙', mBreak, mBreak.source).text, '译甲译乙[r]%p100;译丙');

  // 3. 重复占位符 / 残损碎片 → 拒写
  const m2 = maskProtectedTokens('甲[r]乙');
  assert.throws(() => recoverProtectedTokens('译甲⟦GWCTRL:0⟧【GWCTRL:0】乙', m2, m2.source), /控制标记/);
  assert.throws(() => recoverProtectedTokens('译甲⟦GWCTRL:0你好[r]', maskProtectedTokens('甲%p100;乙'), '甲%p100;乙'), /控制标记/);

  // 4. 非换行命令缺失 / 乱序 / 擅自新增裸命令 / 无效 mask → 均拒写
  const m4 = maskProtectedTokens('甲[r]乙[r]丙%p100;');
  assert.throws(() => recoverProtectedTokens('译甲⟦GWCTRL:0⟧译乙丙', m4, m4.source), /控制标记/);
  const m5 = maskProtectedTokens('甲%p100;乙%f2;丙');
  assert.throws(() => recoverProtectedTokens('译甲⟦GWCTRL:1⟧译乙⟦GWCTRL:0⟧译丙', m5, m5.source), /控制标记/);
  assert.throws(() => recoverProtectedTokens('译甲⟦GWCTRL:0⟧%p9;译乙⟦GWCTRL:1⟧译丙', m5, m5.source), /控制命令/);
  assert.throws(() => recoverProtectedTokens('译文⟦GWCTRL:0⟧', null, '原文'), /控制标记/);
});

test('translateTextProtected 与 translateLinesBatched: 纯边缘控制符跳过请求、句中丢命令阻止自动写入', async () => {
  let calls = 0;
  const { registerProvider } = await import('../src/core/mt.js');
  registerProvider({
    id: 'test-luna-edge',
    isConfigured: () => true,
    async translate(text){
      calls++;
      return '译:' + text.replace(/⟦[^⟧]+⟧/g, '');
    },
  });

  // 纯边缘控制符：不发请求直接返回原文
  assert.equal(await translateTextProtected('test-luna-edge', '%p100;[np]'), '%p100;[np]');
  assert.equal(calls, 0);

  // 句中命令被吃掉 → 阻止自动写入
  await assert.rejects(
    () => translateTextProtected('test-luna-edge', '%p1;原文%f2;中[np]', null, ''),
    err => err && err.code === 'MT_CONTROL_TOKEN_ERROR',
  );

  // 批次模式：含句中丢命令的行 → 抛出控制符错误阻止写入
  registerProvider({
    id: 'test-luna-batch-edge',
    isConfigured: () => true,
    async translate(){
      return '1. \n2. 译文';
    },
  });
  await assert.rejects(
    () => translateLinesBatched('test-luna-batch-edge', ['[np]', '%p1;原文%f2;中[np]']),
    err => err && err.code === 'MT_CONTROL_TOKEN_ERROR',
  );
});

/* ---------------- 离线档案控制符差异拦截与放行 ---------------- */

test('exportFormat / buildExport: 默认抛出 OFFLINE_CONTROL_MISMATCH，传入 allowControlChanges 可放行', () => {
  const rule = { version: 1, name: '编号配对', source: 'JP[{id}] {text}', target: 'CN[{id}] {text}', pairing: 'id', ignore: ['#'] };
  const raw = 'JP[1] 一[np]\nCN[1] 旧[np]\nJP[2] 二%p100;\nCN[2] 旧2%p100;\n';
  const doc = parseFormat(raw, rule);
  const paras = formatParas(doc);
  paras[0].translation = '新';
  paras[1].translation = '新2[r]';

  let caught = null;
  try {
    buildExport(paras, '\n', false);
  } catch (e){
    caught = e;
  }
  assert.ok(caught, '默认应抛错拦截');
  assert.equal(caught.code, 'OFFLINE_CONTROL_MISMATCH');
  assert.equal(caught.mismatches.length, 2);
  assert.deepEqual(caught.mismatches[0], { rowIndex: 0, key: '1', expected: ['[np]'], actual: [] });
  assert.deepEqual(caught.mismatches[1], { rowIndex: 1, key: '2', expected: ['%p100;'], actual: ['[r]'] });

  const exported = buildExport(paras, '\n', false, { allowControlChanges: true });
  assert.equal(exported, 'JP[1] 一[np]\nCN[1] 新\nJP[2] 二%p100;\nCN[2] 新2[r]\n');

  // 即便放行控制符差异，结构破坏仍然要拦截
  assert.throws(() => exportFormat(doc, [{ translation: '新\nJP[3] 伪造' }, { translation: '新2' }], { allowControlChanges: true }));
});
