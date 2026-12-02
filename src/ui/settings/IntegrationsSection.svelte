<script>
  import {
    ANKI_TIMEOUT_MS,
    deckNamesRequest,
    describeError,
    modelNamesRequest,
    parseResponse,
    versionRequest,
  } from '../../core/anki.js';
  import { IS_NO_MT } from '../../state/mt.svelte.js';
  import { pickObsidianVault, proofState } from '../../state/proof.svelte.js';
  import { settingsStore } from '../../state/settings.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';

  const anki = $derived(settingsStore.current.anki);
  let testing = $state(false);
  let choosingVault = $state(false);
  let result = $state(null);
  let probeController;

  const ankiFields = [
    { key: 'deck', label: '牌组', resultKey: 'decks' },
    { key: 'model', label: '笔记模板', resultKey: 'models' },
  ];
  const shortcuts = [
    ['Ctrl+K', '命令面板'],
    ...(!IS_NO_MT ? [['Ctrl+Enter', '单行机翻']] : []),
    ['F2', '跳到下一未译行'],
    ['Ctrl+D', '划词查词'],
    ['Alt+Enter', '通过并继续'],
    ['Alt+W', '标为有问题'],
    ['Alt+A', '行内批注'],
    ['Alt+K', '收入校对译注库'],
    ['Alt+T', '替换当前行术语'],
    ['Ctrl+B', '开关左侧项目抽屉'],
    ['Ctrl+\\', '开关右侧语境助手'],
    ['Ctrl+J', '开关底部工作区'],
  ];

  $effect(() => () => probeController?.abort());

  function updateAnki(key, value) {
    if (key === 'url') {
      probeController?.abort();
      result = null;
    }
    settingsStore.updateDraft({ anki: { ...settingsStore.current.anki, [key]: value } });
  }

  async function requestAnki(url, body, signal) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) throw new Error(`AnkiConnect 返回 HTTP ${response.status}`);
    const parsed = parseResponse(await response.json());
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.result;
  }

  async function probeAnki() {
    if (testing) return;
    const address = anki.url.trim();
    if (!URL.canParse(address) || !/^https?:\/\//i.test(address)) {
      result = { error: '请输入有效的 HTTP 或 HTTPS 服务地址。' };
      return;
    }

    testing = true;
    result = null;
    const controller = new AbortController();
    probeController = controller;
    const timeout = AbortSignal.timeout(ANKI_TIMEOUT_MS);
    const signal = AbortSignal.any([controller.signal, timeout]);
    try {
      const version = await requestAnki(address, versionRequest(), signal);
      if (!Number.isInteger(version)) throw new Error('AnkiConnect 版本响应格式无法识别。');
      const [decks, models] = await Promise.all([
        requestAnki(address, deckNamesRequest(), signal),
        requestAnki(address, modelNamesRequest(), signal),
      ]);
      if (!Array.isArray(decks) || !Array.isArray(models)) throw new Error('牌组或笔记模板响应格式无法识别。');
      const names = (items) => items.filter((name, index) => typeof name === 'string' && name && items.indexOf(name) === index);
      result = { version, decks: names(decks), models: names(models) };
    } catch (error) {
      if (!controller.signal.aborted) {
        result = { error: timeout.aborted ? '连接 AnkiConnect 超时。' : describeError(error.message) };
      }
    } finally {
      controller.abort();
      probeController = undefined;
      testing = false;
    }
  }

  async function chooseVault() {
    choosingVault = true;
    try {
      await pickObsidianVault();
    } finally {
      choosingVault = false;
    }
  }
</script>

<div class="section">
  <div class="group">
    <h4>AnkiConnect</h4>
    <label>服务地址
      <input type="url" value={anki.url} oninput={(event) => updateAnki('url', event.currentTarget.value)} />
    </label>
    <div class="fields">
      {#each ankiFields as { key, label } (key)}
        <label>{label}<input value={anki[key]} oninput={(event) => updateAnki(key, event.currentTarget.value)} /></label>
      {/each}
    </div>
    <div>
      <Button size="sm" busy={testing} onclick={probeAnki}>
        <Icon name="link" size={14} />探测 Anki 连通性并拉取牌组/模板
      </Button>
    </div>
    {#if result?.error}
      <p class="error" role="status">{result.error}</p>
    {:else if result}
      <p role="status">AnkiConnect v{result.version} 已连接。找到 {result.decks.length} 个牌组和 {result.models.length} 个笔记模板。</p>
      {#each ankiFields as { key, label, resultKey } (key)}
        {#if result[resultKey].length}
          <div class="choices" role="group" aria-label={`选择${label}`}>
            <small>{label}</small>
            {#each result[resultKey] as name (name)}
              <button type="button" aria-pressed={anki[key] === name} onclick={() => updateAnki(key, name)}>{name}</button>
            {/each}
          </div>
        {/if}
      {/each}
    {/if}
  </div>

  <div class="group">
    <h4>Obsidian 单向联动</h4>
    <p class="path">当前绑定库：{proofState.obsidianVault || '尚未绑定'}</p>
    <div>
      <Button size="sm" busy={choosingVault} onclick={chooseVault}>
        <Icon name="folder" size={14} />选择 Obsidian 库目录
      </Button>
    </div>
    <small>经验卡与校对报告仅单向导出，不反向覆盖脚本。库目录选择后立即保存。</small>
  </div>

  <div class="group">
    <h4>常用快捷键</h4>
    <dl>
      {#each shortcuts as [keys, action] (keys)}
        <div><dt><kbd>{keys}</kbd></dt><dd>{action}</dd></div>
      {/each}
    </dl>
  </div>
</div>

<style>
  .section, .group { display: grid; gap: var(--sp-3); }
  .group + .group { border-top: 1px solid var(--border-soft); padding-top: var(--sp-4); }
  h4, p, dl, dd { margin: 0; }
  h4 { color: var(--ink-hi); font-size: var(--fs-body); }
  .fields, dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-2); }
  label { display: grid; gap: var(--sp-1); min-width: 0; }
  input {
    width: 100%;
    min-height: var(--hit-visual);
    padding: var(--sp-1) var(--sp-2);
    border: 1px solid var(--border-soft);
    border-radius: var(--r-sm);
    background: var(--surface-base);
    color: var(--ink-hi);
    font: inherit;
  }
  .choices { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
  .choices button {
    max-width: 100%;
    min-height: var(--hit-visual);
    padding: var(--sp-1) var(--sp-2);
    border: 1px solid var(--border-soft);
    border-radius: var(--r-pill);
    background: var(--surface-raised);
    color: var(--ink);
    font: inherit;
    font-size: var(--fs-caption);
    overflow-wrap: anywhere;
    cursor: pointer;
  }
  .choices button:hover { border-color: var(--border-strong); }
  .choices button[aria-pressed='true'] { background: var(--accent-soft); border-color: var(--accent-border); color: var(--ink-hi); }
  dl div { display: flex; gap: var(--sp-2); align-items: baseline; }
  kbd {
    padding: 0 var(--sp-1);
    border: 1px solid var(--border-soft);
    border-radius: var(--r-xs);
    background: var(--surface-base);
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    white-space: nowrap;
  }
  .path { overflow-wrap: anywhere; }
  small { color: var(--ink-mid); font-size: var(--fs-caption); }
  .error { color: var(--st-issue); }
  @media (max-width: 560px) {
    .fields, dl { grid-template-columns: 1fr; }
  }
</style>
