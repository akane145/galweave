<script>
  import { documentsStore } from '../../state/documents.svelte.js';
  import { requestJumpToRow } from '../../state/editor.svelte.js';
  import {
    commitReplacePlan, previewReplacePlan, selectAllReplacePicks, toggleReplacePick, workbenchState,
  } from '../../state/workbench.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
  import Segmented from '../primitives/Segmented.svelte';

  const scopes = [
    { id: 'all', label: '全部译文' },
    { id: 'trans', label: '仅译文' },
    { id: 'name', label: '仅译名' },
  ];
  let plan = $derived(workbenchState.replacePlan);
  let picked = $derived(workbenchState.replacePicked);
  let previewDoc = $derived(documentsStore.getById(workbenchState.replaceDocId));
  let activePreview = $derived(previewDoc && previewDoc.id === documentsStore.activeId);

  function clearPreview() {
    workbenchState.replacePlan = null;
    workbenchState.replacePicked = [];
  }

  function submitPreview(event) {
    event.preventDefault();
    previewReplacePlan({ find: workbenchState.replaceFind, replace: workbenchState.replaceWith });
  }

  function apply() {
    const replacement = workbenchState.replaceWith;
    if (commitReplacePlan() && workbenchState.replaceWith !== replacement) {
      previewReplacePlan({ find: workbenchState.replaceFind, replace: replacement });
    }
  }

  function jump(i) {
    if (documentsStore.activate(workbenchState.replaceDocId)) requestJumpToRow(i);
  }
</script>

<section class="tab" aria-label="替换预览">
  <form class="toolbar" onsubmit={submitPreview}>
    <input type="text" aria-label="查找" placeholder="查找" bind:value={workbenchState.replaceFind} oninput={clearPreview} />
    <input type="text" aria-label="替换为" placeholder="替换为（可留空）" bind:value={workbenchState.replaceWith} oninput={clearPreview} />
    <Segmented options={scopes} value={workbenchState.replaceScope} ariaLabel="替换范围" onchange={(id) => {
      if (workbenchState.replaceScope === id) return;
      workbenchState.replaceScope = id;
      clearPreview();
    }} />
    <Button size="sm" active={workbenchState.replaceCase} ariaPressed={workbenchState.replaceCase} onclick={() => {
      workbenchState.replaceCase = !workbenchState.replaceCase;
      clearPreview();
    }}>区分大小写</Button>
    <Button size="sm" type="submit" disabled={!documentsStore.activeId || !workbenchState.replaceFind}>
      <Icon name="replace" size={14} /> 生成预览
    </Button>
  </form>

  {#if plan}
    <div class="actions">
      <Button size="sm" variant="ghost" disabled={picked.length === plan.rows.length} onclick={() => selectAllReplacePicks(true)}>全选</Button>
      <Button size="sm" variant="ghost" disabled={!picked.length} onclick={() => selectAllReplacePicks(false)}>全不选</Button>
      <span class="status" role="status">已勾选 {picked.length} / {plan.rows.length} 行</span>
      {#if !activePreview && plan.rows.length}
        <span class="note">{previewDoc ? `请切回 ${previewDoc.name} 应用` : '预览文档已关闭，请重新生成预览'}</span>
      {/if}
      <Button size="sm" variant="primary" disabled={!activePreview || !picked.length} onclick={apply}>
        <Icon name="check" size={14} /> 应用所选替换（可单次撤销）
      </Button>
    </div>

    <div class="results">
      {#if plan.rows.length}
        <ul aria-label="替换前后对照">
          {#each plan.rows as row (row.i)}
            <li class="row">
              <input type="checkbox" aria-label={`选择第 ${row.i + 1} 行替换`}
                checked={picked.includes(row.i)} onchange={() => toggleReplacePick(row.i)} />
              <button type="button" class="line" aria-label={`跳到第 ${row.i + 1} 行`} disabled={!previewDoc}
                onclick={() => jump(row.i)}>#{row.i + 1}</button>
              <span class="orig" lang="ja" title={row.orig}>
                {#if row.speaker}<em class="speaker-tag">{row.speaker}</em> {/if}
                {row.orig || '—'}
                {#if row.approved}<em class="approved-tag">已定稿</em>{/if}
              </span>
              <div class="diff">
                <del aria-label="改前">{row.before || '（空）'}</del>
                <Icon name="arrow-right" size={14} />
                <ins aria-label="改后">{row.after || '（空）'}</ins>
              </div>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="empty">没有可替换的行。</p>
      {/if}
    </div>
  {:else}
    <p class="empty">{documentsStore.activeId ? '生成预览后，勾选要替换的行。' : '打开脚本后可预览替换。'}</p>
  {/if}
</section>

<style>
  .tab { display: flex; flex-direction: column; height: 100%; min-width: 0; min-height: 0; color: var(--ink-hi); font-size: var(--fs-caption); }
  .toolbar, .actions { display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: var(--sp-2); padding-bottom: var(--sp-2); }
  .actions { padding-top: var(--sp-1); border-top: 1px solid var(--border-hair); }
  input[type='text'] { flex: 1 1 14ch; min-width: 14ch; height: var(--sp-8); padding: 0 var(--sp-2); border: 1px solid var(--border-soft); border-radius: var(--r-sm); background: var(--surface-base); color: var(--ink-hi); font: inherit; }
  input::placeholder { color: var(--ink-dim); }
  input[type='checkbox'] { margin: 0; accent-color: var(--accent); cursor: pointer; }
  .status { margin-inline-end: auto; color: var(--ink-mid); }
  .note { color: var(--st-pending); }
  .empty { margin: 0; padding: var(--sp-2); color: var(--ink-mid); }
  .results { flex: 1; min-height: 0; overflow: auto; }
  ul { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--border-hair); }
  .row { display: grid; grid-template-columns: auto minmax(6ch, auto) minmax(0, 1fr) minmax(0, 2fr); align-items: start; gap: var(--sp-2); padding: var(--sp-1) var(--sp-2); border-bottom: 1px solid var(--border-hair); }
  .row > input { align-self: start; margin-top: var(--sp-1); }
  .line { min-height: var(--sp-6); padding: 0 var(--sp-1); border: 1px solid transparent; border-radius: var(--r-xs); background: transparent; color: var(--accent); font: inherit; font-family: var(--font-mono); cursor: pointer; }
  .line:hover:enabled { border-color: var(--accent-border); background: var(--accent-soft); }
  .line:disabled { color: var(--ink-dim); cursor: default; }
  .orig { padding-block: var(--sp-1); color: var(--ink-orig); font-family: var(--font-orig); overflow-wrap: anywhere; white-space: pre-wrap; }
  .diff { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; gap: var(--sp-1); color: var(--ink-dim); }
  del, ins { align-self: stretch; padding: var(--sp-1) var(--sp-2); border-radius: var(--r-xs); color: var(--ink-trans); font-family: var(--font-trans); overflow-wrap: anywhere; white-space: pre-wrap; }
  del { background: var(--st-issue-bg); text-decoration-color: var(--diff-del); }
  ins { background: var(--st-approved-bg); text-decoration: none; }
  .speaker-tag, .approved-tag { font-style: normal; font-size: var(--fs-caption); padding: 0 4px; border-radius: var(--r-xs); background: var(--surface-raised); border: 1px solid var(--border-hair); }
  .speaker-tag { color: var(--ink-speaker); }
  .approved-tag { color: var(--st-approved); margin-left: 4px; }
</style>
