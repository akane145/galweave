<script>
  import { documentsStore } from '../../state/documents.svelte.js';
  import { requestJumpToRow } from '../../state/editor.svelte.js';
  import {
    NORM_RULES, commitNormalizePlan, previewNormalizePlan, selectAllNormPicks, toggleNormPick, toggleNormRule, workbenchState,
  } from '../../state/workbench.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';

  let items = $derived(workbenchState.normItems);
  let picked = $derived(workbenchState.normPicked);
  let previewDoc = $derived(documentsStore.getById(workbenchState.normDocId));
  let activePreview = $derived(previewDoc && previewDoc.id === documentsStore.activeId);

  function jump(i) {
    if (documentsStore.activate(workbenchState.normDocId)) requestJumpToRow(i);
  }
</script>

<section class="tab" aria-label="标点规范化预览">
  <header class="toolbar">
    <div class="rules" role="group" aria-label="规范化规则">
      {#each NORM_RULES as r (r.id)}
        <label class="rule" title={r.label}>
          <input type="checkbox" aria-label={r.label} checked={workbenchState.normEnabledIds.includes(r.id)}
            onchange={() => toggleNormRule(r.id)} />
          {r.label.split('：', 1)[0]}
        </label>
      {/each}
    </div>
    <Button size="sm" disabled={!documentsStore.activeId} onclick={() => previewNormalizePlan()}>
      <Icon name="refresh-cw" size={14} /> 刷新预览
    </Button>
    <div class="selection" role="group" aria-label="预览行选择">
      <Button size="sm" variant="ghost" disabled={picked.length === items.length} onclick={() => selectAllNormPicks(true)}>全选</Button>
      <Button size="sm" variant="ghost" disabled={!picked.length} onclick={() => selectAllNormPicks(false)}>全不选</Button>
    </div>
    <Button size="sm" variant="primary" disabled={!activePreview || !picked.length} onclick={commitNormalizePlan}>
      <Icon name="check" size={14} /> 应用所选规范化（可单次撤销）
    </Button>
  </header>

  {#if !activePreview && items.length}
    <p class="note" role="status">{previewDoc ? `请切回 ${previewDoc.name} 应用` : '预览文档已关闭，请刷新预览'}</p>
  {/if}

  <div class="results">
    {#if items.length}
      <ul aria-label="规范化前后对照">
        {#each items as item (item.i)}
          <li class="row">
            <input type="checkbox" aria-label={`选择第 ${item.i + 1} 行规范化`}
              checked={picked.includes(item.i)} onchange={() => toggleNormPick(item.i)} />
            <button type="button" class="line" aria-label={`跳到第 ${item.i + 1} 行`} disabled={!previewDoc}
              onclick={() => jump(item.i)}>#{item.i + 1}</button>
            <del aria-label="改前">{item.from}</del>
            <Icon name="arrow-right" size={14} />
            <ins aria-label="改后">{item.to}</ins>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="empty" role="status">
        {#if activePreview}
          没有需要规范化的行。
        {:else if documentsStore.activeId}
          刷新预览以检查当前脚本的标点。
        {:else}
          打开脚本后可预览标点规范化。
        {/if}
      </p>
    {/if}
  </div>
</section>

<style>
  .tab { display: flex; flex-direction: column; height: 100%; min-width: 0; min-height: 0; color: var(--ink-hi); font-size: var(--fs-caption); }
  .toolbar, .rules, .selection { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
  .toolbar { flex: none; padding-bottom: var(--sp-2); }
  .rule { display: inline-flex; align-items: center; gap: var(--sp-1); min-height: var(--sp-6); padding: 0 var(--sp-2); border: 1px solid var(--border-soft); border-radius: var(--r-sm); background: var(--surface-base); color: var(--ink-mid); cursor: pointer; }
  .rule:has(input:checked) { background: var(--accent-soft); border-color: var(--accent-border); color: var(--ink-hi); }
  input { margin: 0; accent-color: var(--accent); cursor: pointer; }
  .note, .empty { margin: 0; padding: var(--sp-1) var(--sp-2) var(--sp-2); color: var(--ink-mid); }
  .note { color: var(--st-pending); }
  .results { flex: 1; min-height: 0; overflow: auto; }
  ul { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--border-hair); }
  .row { display: grid; grid-template-columns: auto minmax(6ch, auto) minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; gap: var(--sp-2); padding: var(--sp-1) var(--sp-2); border-bottom: 1px solid var(--border-hair); color: var(--ink-dim); }
  .row > input, .line { align-self: start; }
  .row > input { margin-top: var(--sp-1); }
  .line { min-height: var(--sp-6); padding: 0 var(--sp-1); border: 1px solid transparent; border-radius: var(--r-xs); background: transparent; color: var(--accent); font: inherit; font-family: var(--font-mono); cursor: pointer; }
  .line:hover:enabled { border-color: var(--accent-border); background: var(--accent-soft); }
  .line:disabled { color: var(--ink-dim); cursor: default; }
  del, ins { align-self: stretch; padding: var(--sp-1) var(--sp-2); border-radius: var(--r-xs); color: var(--ink-trans); font-family: var(--font-trans); overflow-wrap: anywhere; white-space: pre-wrap; }
  del { background: var(--st-issue-bg); text-decoration-color: var(--diff-del); }
  ins { background: var(--st-approved-bg); text-decoration: none; }
</style>
