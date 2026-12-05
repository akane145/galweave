<script>
  import { shortcutHint } from '../../state/app-commands.js';
  import Segmented from '../primitives/Segmented.svelte';
  import Icon from '../primitives/Icon.svelte';
  import Button from '../primitives/Button.svelte';
  import LineContextFeed from '../inspector/LineContextFeed.svelte';
  import DictPanel from '../inspector/DictPanel.svelte';
  import GlossaryPanel from '../inspector/GlossaryPanel.svelte';
  import ProofPanel from '../inspector/ProofPanel.svelte';
  import { workspace } from '../../state/workspace.svelte.js';
  import { insertTextIntoActiveRow } from '../../state/editor.svelte.js';
  import { partitionWorkspaceTabs, workspaceTabModes } from '../../core/workspace-modes.js';

  const tabs = [
    { id: 'context', label: '语境' },
    { id: 'dict', label: '词典' },
    { id: 'glossary', label: '术语' },
    { id: 'proof', label: '校对' },
  ].map((tab) => ({ ...tab, modes: workspaceTabModes('inspector', tab.id) }));
  const visibleTabs = $derived(partitionWorkspaceTabs(tabs, 'inspector', workspace.mode, workspace.inspectorTab));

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
    stopResize();
    dragging = true;
    const startX = e.clientX;
    const startW = workspace.inspectorWidth;
    const onMove = (ev) => {
      if (!dragging) return;
      const next = Math.max(260, Math.min(520, startW + (startX - ev.clientX)));
      workspace.inspectorWidth = Math.round(next);
    };
    const cleanup = () => {
      dragging = false;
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

{#if workspace.inspectorOpen}
  <aside
    class="inspector"
    style="width: {workspace.inspectorWidth}px"
    aria-label="语境助手"
  >
    <div
      class="resize-handle"
      role="separator"
      aria-orientation="vertical"
      title="拖动调整宽度（双击复位）"
      onpointerdown={startResize}
      ondblclick={() => (workspace.inspectorWidth = 340)}
    ></div>

    <header class="head">
      <Segmented
        options={visibleTabs.primary}
        overflow={visibleTabs.overflow}
        value={workspace.inspectorTab}
        ariaLabel="语境助手视图"
        onchange={(id) => (workspace.inspectorTab = id)}
      />
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        ariaLabel="收起语境助手"
        title={shortcutHint('view.inspector', '收起')}
        onclick={() => (workspace.inspectorOpen = false)}
      >
        <Icon name="x" size={15} />
      </Button>
    </header>

    <div class="body">
      {#if workspace.inspectorTab === 'context'}
        <LineContextFeed oninserttext={(text, docId, rowIndex, guard) => insertTextIntoActiveRow(text, docId, rowIndex, guard)} />
      {:else if workspace.inspectorTab === 'dict'}
        <DictPanel />
      {:else if workspace.inspectorTab === 'glossary'}
        <GlossaryPanel />
      {:else}
        <ProofPanel />
      {/if}
    </div>
  </aside>
{/if}

<style>
  .inspector {
    position: relative;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    background: var(--surface-base);
    border-left: 1px solid var(--border-hair);
  }

  .resize-handle {
    position: absolute;
    top: 0;
    bottom: 0;
    left: -3px;
    width: 6px;
    cursor: col-resize;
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
    padding: 8px var(--sp-3);
    border-bottom: 1px solid var(--border-hair);
  }

  .body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: var(--sp-3);
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
</style>
