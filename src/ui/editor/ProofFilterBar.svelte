<script>
  import { shortcutHint } from '../../state/app-commands.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import {
    approveAndContinue,
    exportProofReport,
    getProofOverview,
    holdAndNext,
    jumpProofQueue,
    proofState,
    setProofFilter,
    setProofQueueKind,
  } from '../../state/proof.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
  import Segmented from '../primitives/Segmented.svelte';

  const queueKinds = [
    { id: 'pending', label: '待校对' },
    { id: 'issues', label: '问题' },
    { id: 'annotations', label: '批注' },
  ];
  const enabled = $derived.by(() => {
    void documentsStore.listVersion;
    void documentsStore.contentVersion;
    void proofState.version;
    return !!documentsStore.active?.proofEnabled;
  });
  const hasActiveRow = $derived.by(() => {
    const doc = documentsStore.activeId ? documentsStore.getActiveRaw() : null;
    return !!doc?.paras[documentsStore.activeRowIndex];
  });
  const overview = $derived(enabled ? getProofOverview() : null);
  const filters = $derived(overview ? [
    { id: 'all', label: '全部' },
    { id: 'pending', label: `待校对 (${overview.stats.pending})` },
    { id: 'issue', label: `有问题 (${overview.stats.issue})` },
    { id: 'approved', label: `已通过 (${overview.stats.approved})` },
  ] : []);

  let exporting = $state(false);

  async function exportReport() {
    exporting = true;
    try {
      await exportProofReport();
    } finally {
      exporting = false;
    }
  }
</script>

{#if overview}
  <div class="bar" role="group" aria-label="编辑舞台校对工具">
    <Segmented options={filters} value={proofState.filter} onchange={setProofFilter} ariaLabel="校对行过滤" />

    <div class="queue">
      <span class="progress" aria-live="polite">
        {#if !overview.queue.length}
          队列已清空
        {:else if overview.queuePos < 0}
          队列 {overview.queue.length} 条
        {:else}
          队列 {overview.queuePos + 1} / {overview.queue.length}
        {/if}
      </span>
      <select aria-label="校对队列来源" bind:value={() => proofState.queueKind, setProofQueueKind}>
        {#each queueKinds as kind (kind.id)}<option value={kind.id}>{kind.label}</option>{/each}
      </select>
    </div>

    <div class="actions">
      <Button size="sm" variant="ghost" disabled={!overview.queue.length} onclick={() => jumpProofQueue(-1)}>上一条</Button>
      <Button size="sm" variant="ghost" disabled={!overview.queue.length || !hasActiveRow} onclick={() => holdAndNext()}>保留·下一条</Button>
      <Button size="sm" variant="primary" disabled={!hasActiveRow} title={shortcutHint('proof.approveNext', '通过并继续')} onclick={() => approveAndContinue()}>
        <Icon name="check" size={14} /> 通过并继续
      </Button>
      <Button size="sm" busy={exporting} onclick={exportReport}>
        <Icon name="download" size={14} /> 导出意见
      </Button>
    </div>
  </div>
{/if}

<style>
  .bar {
    position: sticky;
    inset-block-start: 0;
    z-index: 2;
    display: flex;
    align-items: center;
    flex: 0 0 auto;
    gap: var(--sp-3);
    min-width: 0;
    padding: var(--sp-2) var(--sp-3);
    overflow-x: auto;
    border-bottom: 1px solid var(--border-soft);
    background: var(--surface-panel);
    font-size: var(--fs-caption);
    white-space: nowrap;
  }

  .queue, .actions { display: flex; align-items: center; gap: var(--sp-2); }
  .queue { padding-inline-start: var(--sp-3); border-inline-start: 1px solid var(--border-soft); }
  .progress { color: var(--ink-mid); font-variant-numeric: tabular-nums; }
  .actions { margin-inline-start: auto; }
  select {
    height: var(--hit-visual);
    padding-inline: var(--sp-2);
    border: 1px solid var(--border-soft);
    border-radius: var(--r-pill);
    background: var(--surface-raised);
    color: var(--ink);
    font: inherit;
  }
</style>
