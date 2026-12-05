<script>
  import { documentsStore } from '../../state/documents.svelte.js';
  import { clearDiffReview, previewReplacePlan, workbenchState } from '../../state/workbench.svelte.js';
  import DiffReviewPanel from './DiffReviewPanel.svelte';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
  import Segmented from '../primitives/Segmented.svelte';

  const scopes = [
    { id: 'all', label: '全部译文' },
    { id: 'trans', label: '仅译文' },
    { id: 'name', label: '仅译名' },
  ];
  let showToolbar = $derived(!workbenchState.diffReview || workbenchState.diffReview.kind === 'replace');

  function submitPreview(event) {
    event.preventDefault();
    previewReplacePlan({ find: workbenchState.replaceFind, replace: workbenchState.replaceWith });
  }
</script>

<section class="tab" aria-label="差异审阅">
  {#if showToolbar}
  <form class="toolbar" onsubmit={submitPreview}>
    <input type="text" aria-label="查找" placeholder="查找" bind:value={workbenchState.replaceFind} oninput={clearDiffReview} />
    <input type="text" aria-label="替换为" placeholder="替换为（可留空）" bind:value={workbenchState.replaceWith} oninput={clearDiffReview} />
    <Segmented options={scopes} value={workbenchState.replaceScope} ariaLabel="替换范围" onchange={(id) => {
      if (workbenchState.replaceScope === id) return;
      workbenchState.replaceScope = id;
      clearDiffReview();
    }} />
    <Button size="sm" active={workbenchState.replaceCase} ariaPressed={workbenchState.replaceCase} onclick={() => {
      workbenchState.replaceCase = !workbenchState.replaceCase;
      clearDiffReview();
    }}>区分大小写</Button>
    <Button size="sm" type="submit" disabled={workbenchState.diffCommitting || !workbenchState.replaceFind || (workbenchState.diffScope === 'active' && !documentsStore.activeId)}>
      <Icon name="replace" size={14} /> 生成预览
    </Button>
  </form>
  {/if}
  <DiffReviewPanel />
</section>

<style>
  .tab { display: flex; flex-direction: column; height: 100%; min-width: 0; min-height: 0; color: var(--ink-hi); font-size: var(--fs-caption); }
  .toolbar { display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: var(--sp-2); padding-bottom: var(--sp-2); }
  input[type='text'] { flex: 1 1 14ch; min-width: 14ch; height: var(--sp-8); padding: 0 var(--sp-2); border: 1px solid var(--border-soft); border-radius: var(--r-sm); background: var(--surface-base); color: var(--ink-hi); font: inherit; }
  input::placeholder { color: var(--ink-dim); }
</style>
