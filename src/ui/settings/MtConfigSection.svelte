<script>
  import {
    MT_TIMEOUT_MAX,
    MT_TIMEOUT_MIN,
    SAKURA_PROMPT_VERSIONS,
    getMTSettings,
    getProviderConfig,
    listModels,
    probeSakuraPorts,
    resetLlmContext,
    setProviderConfig,
    translateText,
  } from '../../core/mt.js';
  import {
    IS_NO_MT,
    mtState,
    refreshMtConfigState,
    setActiveMtProvider,
  } from '../../state/mt.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
  import Segmented from '../primitives/Segmented.svelte';

  let { onbusychange } = $props();
  let provider = $state('sakura');
  let sakura = $state(null);
  let llm = $state(null);
  let loadError = $state('');
  let busy = $state('');
  let ports = $state([]);
  let models = $state([]);
  let status = $state(null);
  let testResult = $state(null);
  let testController;
  const active = $derived(provider === 'sakura' ? sakura : llm);

  const sample = '「おはよう、今日もいい天気だね。」';
  const providers = [
    { id: 'sakura', label: 'Sakura 本地' },
    { id: 'llm', label: '通用大模型' },
  ];
  const switches = [
    { key: 'useGlossary', label: '使用术语表' },
    { key: 'streaming', label: '流式输出' },
    { key: 'hideThinking', label: '隐藏思考' },
    { key: 'autoNormalize', label: '自动标点规范化' },
  ];
  const sampling = [
    { key: 'temperature', label: 'Temperature', min: 0, max: 2, step: 0.01 },
    { key: 'topP', label: 'Top P', min: 0, max: 1, step: 0.01 },
    { key: 'maxTokens', label: '最大 Token 数', min: 1, step: 1 },
  ];
  const llmSampling = [...sampling, { key: 'frequencyPenalty', label: '频率惩罚', min: -2, max: 2, step: 0.01 }];

  async function loadConfigs() {
    loadError = '';
    try {
      sakura = await getProviderConfig('sakura');
      llm = await getProviderConfig('llm');
      const settings = await getMTSettings();
      provider = settings.provider === 'llm' ? 'llm' : 'sakura';
    } catch (error) {
      sakura = null;
      llm = null;
      loadError = error.message || '读取引擎配置失败';
    }
  }

  $effect(() => {
    if (IS_NO_MT) return;
    void loadConfigs();
    return () => testController?.abort();
  });

  let modelFetchSeq = 0;

  function selectProvider(id) {
    if (busy && busy !== 'models') return;
    if (provider === id) return;
    modelFetchSeq += 1;
    provider = id;
    status = null;
    testResult = null;
  }

  function validateJson(value, label) {
    if (!value.trim()) return;
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return;
    } catch {
      // 非法 JSON 和非对象使用同一条字段提示。
    }
    throw new Error(`${label}须填写 JSON 对象。`);
  }

  async function run(action, task) {
    if (busy) return;
    busy = action;
    status = null;
    try {
      await task();
    } catch (error) {
      status = { text: error.message || '操作失败', error: true };
    } finally {
      busy = '';
    }
  }

  async function save() {
    await run('save', async () => {
      onbusychange?.(true);
      try {
        validateJson(llm.extraHeaders, '额外请求头');
        validateJson(llm.extraBody, '额外请求体');
        sakura = await setProviderConfig('sakura', $state.snapshot(sakura));
        llm = await setProviderConfig('llm', $state.snapshot(llm));
        await setActiveMtProvider(provider);
        await refreshMtConfigState();
        mtState.autoNormalize = active.autoNormalize;
        testResult = null;
        status = { text: '引擎配置已保存。' };
      } finally {
        onbusychange?.(false);
      }
    });
  }

  async function probePorts() {
    await run('ports', async () => {
      ports = [];
      ports = await probeSakuraPorts();
      if (!ports.length) status = { text: '常见本机端口均无响应。' };
    });
  }

  async function fetchModels() {
    const seq = ++modelFetchSeq;
    const reqProvider = provider;
    const reqBaseUrl = llm?.baseUrl || '';
    await run('models', async () => {
      models = [];
      validateJson(llm.extraHeaders, '额外请求头');
      const found = await listModels(reqBaseUrl, llm.apiKey, llm);
      // 拉取期间若切换了服务商或改了接口地址，丢弃过期响应
      if (seq !== modelFetchSeq || provider !== reqProvider || (llm?.baseUrl || '') !== reqBaseUrl) return;
      models = found.filter((model, i) => found.indexOf(model) === i);
      if (!models.length) status = { text: '服务未返回可用模型。' };
    });
  }

  async function testTranslation() {
    await run('test', async () => {
      testResult = null;
      const isLlm = provider === 'llm';
      const controller = new AbortController();
      testController = controller;
      const start = performance.now();
      // 固定测试句独立发出，避免将当前文档的上下文发给测译端点。
      if (isLlm) resetLlmContext();
      try {
        const text = await translateText(provider, sample, undefined, () => {}, undefined, { signal: controller.signal });
        testResult = { text, elapsed: Math.round(performance.now() - start) };
      } finally {
        if (isLlm) resetLlmContext();
        testController = undefined;
      }
    });
  }
</script>

{#if !IS_NO_MT}
  <div class="section">
    <div class="row">
      <h4>默认引擎</h4>
      <Segmented options={providers} value={provider} onchange={selectProvider} ariaLabel="默认机器翻译引擎" />
    </div>
    {#if loadError}
      <p class="error" role="alert">{loadError}</p>
      <div><Button size="sm" onclick={loadConfigs}><Icon name="refresh-cw" size={14} />重新载入</Button></div>
    {:else if !sakura || !llm}
      <p role="status">正在载入引擎配置…</p>
    {:else}
      <fieldset disabled={!!busy} aria-label={provider === 'sakura' ? 'Sakura 配置' : '通用大模型配置'}>
        {#if provider === 'sakura'}
          <label>本地服务地址<input type="url" bind:value={sakura.host} placeholder="http://127.0.0.1:8080" /></label>
          <div class="actions">
            <Button size="sm" busy={busy === 'ports'} onclick={probePorts}>
              <Icon name="refresh-cw" size={14} />探测本机端口
            </Button>
            {#each ports as port (port)}
              <Button size="sm" active={sakura.host === `http://127.0.0.1:${port}`}
                onclick={() => { sakura.host = `http://127.0.0.1:${port}`; }}>:{port}</Button>
            {/each}
          </div>
          <div class="fields">
            <label>模型名<input bind:value={sakura.model} placeholder="sakura" /></label>
            <label>Prompt 版本
              <select bind:value={sakura.promptVersion}>
                {#each SAKURA_PROMPT_VERSIONS as version (version)}
                  <option value={version}>{version}</option>
                {/each}
              </select>
            </label>
          </div>
        {:else}
          <label>兼容接口地址
            <input type="url" bind:value={llm.baseUrl} placeholder="https://api.example.com/v1"
              oninput={() => { models = []; }} />
          </label>
          <small>支持 OpenAI、Gemini 和 Claude 兼容接口。</small>
          <label>API Key
            <input type="password" autocomplete="off" bind:value={llm.apiKey}
              oninput={() => { models = []; }} />
          </label>
          <small>多个 Key 使用 <code>|</code> 分隔，可轮询使用。</small>
          <div class="model">
            <label>模型名<input bind:value={llm.model} /></label>
            <Button size="sm" busy={busy === 'models'} onclick={fetchModels}>
              <Icon name="refresh-cw" size={14} />获取模型列表
            </Button>
          </div>
          {#if models.length}
            <label>可用模型
              <select value={models.includes(llm.model) ? llm.model : ''}
                onchange={(event) => { llm.model = event.currentTarget.value; }}>
                <option value="" disabled>选择模型</option>
                {#each models as model (model)}<option value={model}>{model}</option>{/each}
              </select>
            </label>
          {/if}
          <div class="fields">
            <label>上下文轮次
              <input type="number" min="0" max="20" step="1" bind:value={llm.contextTurns} />
            </label>
            <label>批量策略
              <select bind:value={llm.batchMode}>
                <option value="perLine">逐行</option>
                <option value="batched">批次</option>
              </select>
            </label>
            {#if llm.batchMode === 'batched'}
              <label>每批行数<input type="number" min="2" max="20" step="1" bind:value={llm.batchSize} /></label>
            {/if}
          </div>
          <label>系统提示词<textarea rows="3" bind:value={llm.systemPrompt} placeholder="留空使用默认提示词"></textarea></label>
        {/if}

        <div class="actions">
          {#each switches as { key, label } (key)}
            <label class="check"><input type="checkbox" bind:checked={active[key]} />{label}</label>
          {/each}
          {#if provider === 'llm'}
            <label class="check">
              <input type="checkbox" bind:checked={llm.useFullGlossary} />
              发送全量术语表（默认仅发送当前窗口命中的术语/人名，更省 Token）
            </label>
          {/if}
        </div>
        <h4>采样参数</h4>
        <div class="fields">
          {#each (provider === 'llm' ? llmSampling : sampling) as { key, label, min, max, step } (key)}
            <label>{label}<input type="number" {min} {max} {step} bind:value={active[key]} /></label>
          {/each}
          <label>超时（秒）
            <input type="number" min={MT_TIMEOUT_MIN / 1000} max={MT_TIMEOUT_MAX / 1000} step="0.001"
              value={active.timeoutMs == null ? undefined : active.timeoutMs / 1000}
              oninput={(event) => {
                const seconds = event.currentTarget.valueAsNumber;
                active.timeoutMs = Number.isFinite(seconds) ? seconds * 1000 : undefined;
              }} />
          </label>
        </div>
        {#if provider === 'llm'}
          <details>
            <summary>高级配置</summary>
            <div class="fields">
              <label>额外请求头（JSON）<textarea rows="3" bind:value={llm.extraHeaders} placeholder={'{}'}
                oninput={() => { models = []; }}></textarea></label>
              <label>额外请求体（JSON）<textarea rows="3" bind:value={llm.extraBody} placeholder={'{}'}></textarea></label>
            </div>
          </details>
        {/if}
      </fieldset>
      <div class="actions">
        <Button size="sm" variant="primary" busy={busy === 'save'} disabled={!!busy} onclick={save}>
          <Icon name="save" size={14} />保存引擎配置
        </Button>
        <small>引擎配置独立保存，保存后立即生效。</small>
      </div>

      <div class="test">
        <div class="row">
          <h4>试译</h4>
          <Button size="sm" busy={busy === 'test'} disabled={!!busy || (provider === 'llm' && mtState.batchRunning)}
            onclick={testTranslation}>
            <Icon name="sparkles" size={14} />一键测译
          </Button>
        </div>
        <p lang="ja">{sample}</p>
        <small>测译使用当前引擎已保存的配置。</small>
        {#if testResult}
          <div class="result" role="status">
            {testResult.text || '模型返回了空译文。'}
            <small>耗时 {testResult.elapsed} ms</small>
          </div>
        {/if}
      </div>
      {#if status}<p class:error={status.error} role="status">{status.text}</p>{/if}
    {/if}
  </div>
{/if}

<style>
  .section, fieldset, .test { display: grid; gap: var(--sp-3); }
  fieldset { min-width: 0; margin: 0; padding: var(--sp-3) 0 0; border: 0; border-top: 1px solid var(--border-soft); }
  .row, .actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
  .row { justify-content: space-between; }
  .fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 120px), 1fr)); gap: var(--sp-2); }
  .model { display: flex; flex-wrap: wrap; gap: var(--sp-2); align-items: end; }
  .model label { flex: 1 1 160px; }
  label { display: grid; gap: var(--sp-1); min-width: 0; }
  .check { display: flex; align-items: center; }
  input:not([type='checkbox']), select, textarea {
    width: 100%;
    min-height: var(--hit-visual);
    padding: var(--sp-1) var(--sp-2);
    border: 1px solid var(--border-soft);
    border-radius: var(--r-sm);
    background: var(--surface-base);
    color: var(--ink-hi);
    font: inherit;
  }
  input[type='checkbox'] { accent-color: var(--accent); }
  textarea { resize: vertical; }
  summary { cursor: pointer; color: var(--ink-hi); }
  details .fields { padding-top: var(--sp-2); }
  h4, p { margin: 0; overflow-wrap: anywhere; }
  h4 { color: var(--ink-hi); font-size: var(--fs-body); }
  small { color: var(--ink-mid); font-size: var(--fs-caption); }
  .test { border-top: 1px solid var(--border-soft); padding-top: var(--sp-3); gap: var(--sp-2); }
  .result { display: grid; gap: var(--sp-1); background: var(--surface-base); padding: var(--sp-2); white-space: pre-wrap; overflow-wrap: anywhere; }
  .error { color: var(--st-issue); }
</style>
