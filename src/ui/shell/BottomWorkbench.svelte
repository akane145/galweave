<script>
  import Segmented from '../primitives/Segmented.svelte';
  import Icon from '../primitives/Icon.svelte';
  import Button from '../primitives/Button.svelte';
  import CrossFileSearchTab from '../workbench/CrossFileSearchTab.svelte';
  import CorpusTab from '../workbench/CorpusTab.svelte';
  import InconsistencyTab from '../workbench/InconsistencyTab.svelte';
  import ReplacePreviewTab from '../workbench/ReplacePreviewTab.svelte';
  import MtTaskTab from '../workbench/MtTaskTab.svelte';
  import NormalizePreviewTab from '../workbench/NormalizePreviewTab.svelte';
  import RawSourceTab from '../workbench/RawSourceTab.svelte';
  import { workbenchState } from '../../state/workbench.svelte.js';
  import { workspace } from '../../state/workspace.svelte.js';
  import { IS_NO_MT, shortcutHint } from '../../state/app-commands.js';
  import { mtState, getMtTaskView } from '../../state/mt.svelte.js';
  import { partitionWorkspaceTabs, workspaceTabModes } from '../../core/workspace-modes.js';

  const mtView = $derived(!IS_NO_MT && mtState.batchRunning ? getMtTaskView() : null);

  const tabs = $derived(
    [
      { id: 'search', label: '跨文件搜索' },
      { id: 'corpus', label: '历史语料' },
      { id: 'dup', label: '译法查重' },
      { id: 'replace', label: '差异审阅', badge: workbenchState.diffReview ? '待审阅' : undefined },
      ...(IS_NO_MT ? [] : [{ id: 'mt', label: mtState.batchRunning ? '批量机翻 · 运行中' : '批量机翻' }]),
      { id: 'normalize', label: '标点预览' },
      { id: 'raw', label: '原始文本' },
    ].map((tab) => ({ ...tab, modes: workspaceTabModes('workbench', tab.id) })),
  );
  const visibleTabs = $derived(
    partitionWorkspaceTabs(tabs, 'workbench', workspace.mode, workspace.workbenchTab, { noMt: IS_NO_MT }),
  );

  let dragging = false;
  let stopDragCleanup = null;

  function stopResize() {
    if (stopDragCleanup) {
      const fn = stopDragCleanup;
      stopDragCleanup = null;
      fn();
    }
  }

  function startResize(e) {
    if (e.button !== 0) return;
    e.preventDefault();
    stopResize();
    dragging = true;
    const prevSelect = document.body.style.userSelect;
    document.body.style.userSelect = 'none';
    const startY = e.clientY;
    const startH = workspace.workbenchHeight;
    const maxH = Math.round(window.innerHeight * 0.55);
    const onMove = (ev) => {
      if (!dragging) return;
      workspace.workbenchHeight = Math.round(Math.max(160, Math.min(maxH, startH + (startY - ev.clientY))));
    };
    const cleanup = () => {
      dragging = false;
      document.body.style.userSelect = prevSelect;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      window.removeEventListener('blur', cleanup);
      if (stopDragCleanup === cleanup) stopDragCleanup = null;
    };
    stopDragCleanup = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
    window.addEventListener('blur', cleanup);
  }

  $effect(() => () => stopResize());
</script>

{#if workspace.workbenchOpen}
  <section
    class="workbench"
    style="height: {workspace.workbenchHeight}px"
    aria-label="非阻塞底部工作区"
  >
    <div
      class="resize-handle"
      role="separator"
      aria-orientation="horizontal"
      title="拖动调整高度（双击复位）"
      onpointerdown={startResize}
      ondblclick={() => (workspace.workbenchHeight = 240)}
    ></div>

    <header class="head">
      <div class="head-left">
        <Segmented
          options={visibleTabs.primary}
          overflow={visibleTabs.overflow}
          overflowAbove
          value={workspace.workbenchTab}
          ariaLabel="底部工作区标签"
          onchange={(id) => (workspace.workbenchTab = id)}
        />
        {#if mtView?.progressText}
          <span class="mt-pill tabular">{mtView.progressText}</span>
        {/if}
      </div>
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        ariaLabel="收起底部工作区"
        title={shortcutHint('view.workbench', '收起')}
        onclick={() => (workspace.workbenchOpen = false)}
      >
        <Icon name="x" size={15} />
      </Button>
    </header>

    <div class="body">
      {#if workspace.workbenchTab === 'search'}
        <CrossFileSearchTab />
      {:else if workspace.workbenchTab === 'corpus'}
        <CorpusTab />
      {:else if workspace.workbenchTab === 'dup'}
        <InconsistencyTab />
      {:else if workspace.workbenchTab === 'replace'}
        <ReplacePreviewTab />
      {:else if workspace.workbenchTab === 'mt' && !IS_NO_MT}
        <MtTaskTab />
      {:else if workspace.workbenchTab === 'normalize'}
        <NormalizePreviewTab />
      {:else if workspace.workbenchTab === 'raw'}
        <RawSourceTab />
      {:else}
        <CrossFileSearchTab />
      {/if}
    </div>
  </section>
{/if}

<style>
  .workbench {
    position: relative;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    background: var(--surface-panel);
    border-top: 1px solid var(--border-soft);
  }

  .resize-handle {
    position: absolute;
    left: 0;
    right: 0;
    top: -3px;
    height: 6px;
    cursor: row-resize;
    touch-action: none;
    user-select: none;
    z-index: 2;
  }

  .resize-handle:hover {
    background: var(--accent-border);
  }

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    padding: 6px var(--sp-3);
    border-bottom: 1px solid var(--border-hair);
    background: var(--surface-base);
  }

  .head-left {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-width: 0;
  }

  .mt-pill {
    padding: 2px 8px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    border: 1px solid var(--accent-border);
    color: var(--accent);
    font-size: var(--fs-caption);
    font-weight: 500;
    white-space: nowrap;
  }

  .body {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    padding: var(--sp-2) var(--sp-3);
  }
</style>
