<script>
  import { onMount } from 'svelte';
  import { documentsStore } from '../../state/documents.svelte.js';
  import { requestJumpToRow } from '../../state/editor.svelte.js';
  import {
    IS_NO_MT, getMtTaskView, jumpToActiveBatchDoc, mtState, refreshMtConfigState, retryFailedMt,
    setActiveMtProvider, startBatchMt, stopBatchMt,
  } from '../../state/mt.svelte.js';
  import { workspace } from '../../state/workspace.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
  import Segmented from '../primitives/Segmented.svelte';

  const scopes = [
    { id: 'untranslated', label: '仅未翻译' },
    { id: 'all', label: '全部行' },
  ];
  const modes = [
    { id: 'perLine', label: '逐行' },
    { id: 'batched', label: '批次' },
  ];
  let loadingConfig = $state(!IS_NO_MT && !mtState.initialized);
  let engines = $derived([
    { id: 'sakura', label: 'Sakura 本地', badge: configBadge(mtState.configured.sakura) },
    { id: 'llm', label: '通用大模型', badge: configBadge(mtState.configured.llm) },
  ]);
  let view = $derived(getMtTaskView());
  let counts = $derived(view.summary);
  let processed = $derived(counts.done + counts.edited + counts.failed);
  let taskDoc = $derived(documentsStore.getById(mtState.batchDocId));
  let backgroundMt = $derived(!IS_NO_MT && mtState.batchRunning && mtState.batchDocId !== documentsStore.activeId);

  onMount(() => {
    if (loadingConfig) void refreshMtConfigState().finally(() => (loadingConfig = false));
  });

  function configBadge(configured) {
    if (loadingConfig) return undefined;
    return configured ? '已配置' : '未配置';
  }

  function launch(action) {
    if (mtState.batchRunning) return;
    void action();
  }

  function openSettings() {
    workspace.settingsSection = 'mt';
    workspace.settingsOpen = true;
  }

  function jump(i) {
    if (jumpToActiveBatchDoc()) {
      requestJumpToRow(i, { docId: mtState.batchDocId });
    }
  }
</script>

{#if !IS_NO_MT}
  <section class="tab" aria-label="批量机翻任务">
    <header class="toolbar">
      <fieldset class="options" aria-label="批量机翻选项" disabled={loadingConfig || mtState.batchRunning}>
        <Segmented options={engines} value={mtState.provider} ariaLabel="机翻引擎" onchange={setActiveMtProvider} />
        <Segmented options={scopes} value={mtState.batchScope} ariaLabel="机翻范围" onchange={(id) => (mtState.batchScope = id)} />
        {#if mtState.provider === 'llm'}
          <Segmented options={modes} value={mtState.batchMode} ariaLabel="批量策略" onchange={(id) => (mtState.batchMode = id)} />
        {/if}
        <label><input type="checkbox" bind:checked={mtState.useTmFirst} /> 先套用已确认 TM</label>
        <label><input type="checkbox" bind:checked={mtState.autoNormalize} /> 自动标点规范化</label>
      </fieldset>

      {#if mtState.batchRunning}
        <Button size="sm" variant="danger" onclick={stopBatchMt}>
          <Icon name="square" size={14} /> 停止
        </Button>
      {:else}
        <Button size="sm" variant="primary" disabled={loadingConfig || !documentsStore.active?.paras.length}
          onclick={() => launch(startBatchMt)}>
          <Icon name="play" size={14} /> 开始批量机翻
        </Button>
        {#if view.failures.length}
          <Button size="sm" disabled={loadingConfig || !taskDoc} onclick={() => launch(retryFailedMt)}>
            <Icon name="refresh-cw" size={14} /> 仅重试失败行
          </Button>
        {/if}
      {/if}

      <div class="settings">
        <Button size="sm" variant="ghost" onclick={openSettings}>
          <Icon name="sliders" size={14} /> 机翻配置
        </Button>
      </div>
    </header>

    <div class="results">
      <div class="progress">
        <progress aria-label="批量机翻处理进度" max={counts.total || 1} value={processed}></progress>
        <p class="status" role="status">
          {#if backgroundMt}
            <Button variant="ghost" size="sm" title={`切回 ${mtState.batchDocName}`} onclick={jumpToActiveBatchDoc}>
              <span>后台机翻 ·</span><span class="task-name">{mtState.batchDocName}</span>
            </Button>
          {:else if mtState.batchDocName}
            <span class="task-name" title={mtState.batchDocName}>{mtState.batchDocName}</span>
          {/if}
          {#if view.progressText}
            {view.progressText}
          {:else if mtState.batchRunning}
            正在准备机翻…
          {:else if mtState.task}
            无需调用机翻引擎
          {:else}
            暂无机翻任务
          {/if}
        </p>
      </div>
      <ul class="stats" aria-label="机翻统计">
        <li class="done">完成 {counts.done}</li>
        <li class="failed">失败 {counts.failed}</li>
        <li>已跳过人工修改 {counts.edited}</li>
        <li>未处理 {counts.pending + counts.stopped}</li>
        <li>TM 套用 {mtState.memApplied}</li>
      </ul>

      {#if mtState.lastSummary}<p class="summary" role="status">{mtState.lastSummary}</p>{/if}

      {#if view.failures.length}
        <ul class="failures" aria-label="失败行">
          {#each view.failures as f (f.i)}
            <li>
              <button type="button" class="line" aria-label={`跳到第 ${f.i + 1} 行`} disabled={!taskDoc}
                onclick={() => jump(f.i)}>#{f.i + 1}</button>
              <span>{f.err || '未知错误'}</span>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </section>
{/if}

<style>
  .tab { display: flex; flex-direction: column; height: 100%; min-width: 0; min-height: 0; color: var(--ink-hi); font-size: var(--fs-caption); }
  .toolbar, .options { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
  .toolbar { flex: none; padding-bottom: var(--sp-2); }
  .options { min-width: 0; margin: 0; padding: 0; border: 0; }
  .options[disabled] { opacity: 0.65; }
  .options label { display: inline-flex; align-items: center; gap: var(--sp-1); color: var(--ink-mid); }
  .options input { margin: 0; accent-color: var(--accent); }
  .settings { margin-inline-start: auto; }
  .results { flex: 1; min-height: 0; overflow: auto; border-top: 1px solid var(--border-hair); }
  .progress { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); padding-block: var(--sp-1); }
  progress { flex: 1 1 10ch; height: var(--sp-2); accent-color: var(--accent); }
  .status { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: 0; color: var(--ink-mid); font-variant-numeric: tabular-nums; }
  .task-name { max-width: 24ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink-hi); }
  ul { list-style: none; margin: 0; padding: 0; }
  .stats { display: flex; flex-wrap: wrap; gap: var(--sp-1); }
  .stats li { padding: 0 var(--sp-2); border: 1px solid var(--border-soft); border-radius: var(--r-sm); background: var(--surface-base); color: var(--ink-mid); font-variant-numeric: tabular-nums; }
  .stats .done { border-color: var(--st-approved-bd); background: var(--st-approved-bg); color: var(--st-approved); }
  .stats .failed { border-color: var(--st-issue-bd); background: var(--st-issue-bg); color: var(--st-issue); }
  .summary { margin: 0; padding-block: var(--sp-1); color: var(--ink-mid); overflow-wrap: anywhere; white-space: pre-line; }
  .failures { margin-top: var(--sp-1); border-top: 1px solid var(--border-hair); }
  .failures li { display: flex; gap: var(--sp-2); align-items: baseline; padding: var(--sp-1) var(--sp-2); border-bottom: 1px solid var(--border-hair); color: var(--ink-mid); overflow-wrap: anywhere; }
  .line { flex: none; min-height: var(--sp-6); padding: 0 var(--sp-1); border: 1px solid transparent; border-radius: var(--r-xs); background: transparent; color: var(--accent); font: inherit; font-family: var(--font-mono); cursor: pointer; }
  .line:hover:enabled { border-color: var(--accent-border); background: var(--accent-soft); }
  .line:disabled { color: var(--ink-dim); cursor: default; }
</style>
