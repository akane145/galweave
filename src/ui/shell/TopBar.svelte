<script>
  import Icon from '../primitives/Icon.svelte';
  import Button from '../primitives/Button.svelte';
  import Segmented from '../primitives/Segmented.svelte';
  import { WORKSPACE_MODES } from '../../core/workspace-modes.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import {
    workspace,
    toggleProjectDrawer,
    toggleInspector,
    toggleEditorLayout,
  } from '../../state/workspace.svelte.js';
  import { appCommands, currentCommandContext, IS_NO_MT, shortcutHint, shortcutLabel } from '../../state/app-commands.js';
  import { mtState, getMtTaskView, jumpToActiveBatchDoc } from '../../state/mt.svelte.js';
  import { mergeRecordPackDocIntoTarget } from '../../services/document-service.js';
  import { openKbManager } from '../../state/proof-kb.svelte.js';

  const doc = $derived.by(() => {
    void documentsStore.listVersion;
    void documentsStore.contentVersion;
    return documentsStore.active;
  });
  const docDirty = $derived.by(() => {
    void documentsStore.listVersion;
    void documentsStore.contentVersion;
    return !!doc?.dirty;
  });
  const docProofEnabled = $derived.by(() => {
    void documentsStore.listVersion;
    void documentsStore.contentVersion;
    return !!doc?.proofEnabled;
  });
  const ctx = $derived(currentCommandContext());
  const modeOptions = $derived(Object.entries(WORKSPACE_MODES).map(([id, { label }]) => {
    const hint = shortcutLabel(`mode.${id}`);
    return { id, label, title: hint ? `${label} (${hint})` : label };
  }));
  const mtTaskView = $derived(!IS_NO_MT && mtState.batchRunning ? getMtTaskView() : null);
  const backgroundMt = $derived(!!mtTaskView && mtState.batchDocId !== documentsStore.activeId);
  const canMergeRecordPack = $derived.by(() => {
    void documentsStore.listVersion;
    return !!doc?.recordKey && documentsStore.list.some((d) => d && !d.recordKey && d.id !== doc.id);
  });
</script>

<header class="topbar" aria-label="主工具栏">
  <div class="left">
    <div id="projectDrawerToggleWrap" class="drawer-toggle-wrap">
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        active={workspace.projectDrawerOpen}
        ariaLabel="展开或收起项目抽屉"
        ariaPressed={workspace.projectDrawerOpen}
        title={shortcutHint('view.projectDrawer', '项目抽屉')}
        onclick={toggleProjectDrawer}
      >
        <Icon name="panel-left" size={17} />
      </Button>
    </div>

    <div class="brand-doc">
      <span class="monogram" aria-hidden="true">GW</span>
      {#if doc}
        <button
          type="button"
          class="doc-pill"
          title={shortcutHint('view.projectDrawer', '查看已打开文档与项目目录')}
          onclick={toggleProjectDrawer}
        >
          <span class="doc-name">{doc.name}</span>
          {#if docDirty}
            <span class="dirty-dot" title="有未保存改动" aria-label="未保存"></span>
          {/if}
          {#if doc.recordKey}
            <span class="doc-tag">记录包</span>
          {/if}
        </button>
      {:else}
        <span class="app-name">Galweave</span>
      {/if}
    </div>

    {#if doc}
      <div class="divider" aria-hidden="true"></div>
      <div class="edit-mini">
        <Button
          variant="ghost"
          size="sm"
          disabled={!docDirty && !doc.recordKey}
          title={shortcutHint('file.save', doc.recordKey ? '导出记录包' : '保存原文件')}
          onclick={() => appCommands.execute('file.save', ctx)}
        >
          <Icon name="save" size={15} />
          <span>{doc.recordKey ? '导出记录包' : '保存'}</span>
        </Button>
        {#if canMergeRecordPack}
          <Button
            variant="secondary"
            size="sm"
            title="对比并合并当前记录包到已打开的原项目脚本"
            onclick={() => void mergeRecordPackDocIntoTarget(doc)}
          >
            <Icon name="check-circle" size={15} />
            <span>合并到原稿</span>
          </Button>
        {/if}
        <Button
          variant="ghost"
          size="sm"
          title="导出译文副本（5 种格式）"
          onclick={() => appCommands.execute('file.export', ctx)}
        >
          <Icon name="upload" size={15} />
          <span class="hide-narrow">导出</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          disabled={!documentsStore.canUndo}
          ariaLabel="撤销"
          title={shortcutHint('edit.undo', '撤销')}
          onclick={() => appCommands.execute('edit.undo', ctx)}
        >
          <Icon name="undo" size={15} />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          disabled={!documentsStore.canRedo}
          ariaLabel="重做"
          title={shortcutHint('edit.redo', '重做')}
          onclick={() => appCommands.execute('edit.redo', ctx)}
        >
          <Icon name="redo" size={15} />
        </Button>
      </div>
    {/if}
  </div>

  <Segmented
    options={modeOptions}
    value={workspace.mode}
    ariaLabel="工作模式"
    onchange={(id) => appCommands.execute(`mode.${id}`, ctx)}
  />

  <div class="right">
    {#if doc}
      <Button
        variant="ghost"
        size="sm"
        active={workspace.findBarOpen}
        title={shortcutHint('nav.find', '本文件查找')}
        onclick={() => appCommands.execute('nav.find', ctx)}
      >
        <Icon name="search" size={15} />
        <span class="hide-narrow">查找</span>
      </Button>

      {#if !IS_NO_MT && backgroundMt}
        <Button variant="primary" size="sm" title={`切回 ${mtState.batchDocName} 并查看机翻任务`} onclick={jumpToActiveBatchDoc}>
          <Icon name="sparkles" size={15} />
          <span>后台机翻 ·</span>
          <span class="doc-name mt-doc-name">{mtState.batchDocName}</span>
          <span class="tabular">{mtTaskView.progressText || '准备中'}</span>
        </Button>
      {:else if !IS_NO_MT}
        <Button
          variant={mtState.batchRunning ? 'primary' : 'secondary'}
          size="sm"
          title={mtState.batchRunning ? '查看正在运行的批量机翻任务' : '批量机翻与任务面板'}
          onclick={() => appCommands.execute('mt.batch', ctx)}
        >
          <Icon name="sparkles" size={15} />
          <span class="tabular">
            {mtState.batchRunning && mtTaskView?.progressText ? `机翻 ${mtTaskView.progressText}` : '机翻'}
          </span>
        </Button>
      {/if}

      <Button
        variant="ghost"
        size="sm"
        active={docProofEnabled}
        ariaPressed={docProofEnabled}
        title="开启或关闭当前文档校对"
        onclick={() => appCommands.execute('proof.toggle', ctx)}
      >
        <Icon name="check-circle" size={15} />
        <span class="hide-narrow">文档校对</span>
      </Button>

      <Button
        variant="ghost"
        size="sm"
        iconOnly
        active={workspace.editorLayout === 'split'}
        ariaLabel="切换纵排台本与双栏对照"
        title={workspace.editorLayout === 'split' ? '当前：双栏对照（点击切回纵排台本）' : '当前：纵排台本（点击切换宽屏双栏对照）'}
        onclick={toggleEditorLayout}
      >
        <Icon name={workspace.editorLayout === 'split' ? 'columns' : 'rows'} size={16} />
      </Button>
    {/if}

    <div class="divider" aria-hidden="true"></div>

    <Button
      variant="ghost"
      size="sm"
      iconOnly
      active={workspace.kbOpen}
      ariaLabel="打开校对译注库"
      title={shortcutHint('row.kbCapture', '校对译注库 · 收入当前译文')}
      onclick={() => openKbManager()}
    >
      <Icon name="bookmark" size={16} />
    </Button>

    <Button
      variant="ghost"
      size="sm"
      title={shortcutHint('app.commandPalette', '命令面板')}
      onclick={() => (workspace.paletteOpen = true)}
    >
      <Icon name="command" size={15} />
      <kbd class="kbd tabular hide-narrow">Ctrl K</kbd>
    </Button>

    <Button
      variant="ghost"
      size="sm"
      iconOnly
      active={workspace.inspectorOpen}
      ariaLabel="展开或收起语境助手"
      ariaPressed={workspace.inspectorOpen}
      title={shortcutHint('view.inspector', '语境助手')}
      onclick={() => toggleInspector()}
    >
      <Icon name="panel-right" size={17} />
    </Button>

    <Button
      variant="ghost"
      size="sm"
      iconOnly
      active={workspace.settingsOpen}
      ariaLabel="打开设置中心"
      title={shortcutHint('app.settings', '设置中心')}
      onclick={() => (workspace.settingsOpen = true)}
    >
      <Icon name="sliders" size={16} />
    </Button>
  </div>
</header>

<style>
  .topbar {
    height: var(--topbar-h);
    padding: 0 var(--sp-3);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    background: var(--surface-base);
    border-bottom: 1px solid var(--border-hair);
    flex-shrink: 0;
    user-select: none;
  }

  .left,
  .right,
  .brand-doc,
  .edit-mini {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .monogram {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border-radius: var(--r-xs);
    background: var(--surface-raised);
    border: 1px solid var(--border-soft);
    color: var(--ink-speaker);
    font-family: var(--font-mono);
    font-size: 12px;
    font-weight: 600;
    letter-spacing: -0.04em;
    flex-shrink: 0;
  }

  .app-name {
    font-size: var(--fs-body);
    font-weight: 600;
    color: var(--ink-hi);
    letter-spacing: 0.01em;
  }

  .doc-pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    max-width: 260px;
    height: 28px;
    padding: 0 8px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--ink-hi);
    font-family: var(--font-ui);
    font-size: var(--fs-body);
    font-weight: 500;
    cursor: pointer;
  }

  .doc-pill:hover {
    background: var(--ov-hover);
  }

  .doc-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .mt-doc-name { max-width: 18ch; }

  .dirty-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--st-pending);
    flex-shrink: 0;
  }

  .doc-tag {
    font-size: var(--fs-caption);
    padding: 1px 6px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    flex-shrink: 0;
  }

  .divider {
    width: 1px;
    height: 16px;
    background: var(--border-soft);
    margin: 0 2px;
    flex-shrink: 0;
  }

  .kbd {
    font-size: var(--fs-caption);
    padding: 1px 5px;
    border-radius: var(--r-xs);
    background: var(--surface-raised);
    border: 1px solid var(--border-hair);
    color: var(--ink-mid);
  }

  @media (max-width: 1040px) {
    .hide-narrow {
      display: none;
    }
  }
</style>
