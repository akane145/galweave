<script>
  import Icon from '../primitives/Icon.svelte';
  import { documentsStore } from '../../state/documents.svelte.js';
  import { settingsStore } from '../../state/settings.svelte.js';
  import { editorState } from '../../state/editor.svelte.js';
  import { IS_NO_MT, mtState, getMtTaskView, jumpToActiveBatchDoc } from '../../state/mt.svelte.js';
  import { workspace, toggleWorkbench, toggleZenMode } from '../../state/workspace.svelte.js';
  import { appCommands, currentCommandContext, shortcutHint, shortcutLabel } from '../../state/app-commands.js';
  import { navigationShortcuts, SUGGEST_SHORTCUT } from '../../core/keymap.js';
  import { openEncodingDialog } from '../../state/dialogs.svelte.js';
  import { effectiveSourceEncoding, normalizeEncoding } from '../../core/encoding.js';
  import { WORKSPACE_MODES } from '../../core/workspace-modes.js';

  const doc = $derived.by(() => {
    void documentsStore.listVersion;
    void documentsStore.contentVersion;
    void documentsStore.structureVersion;
    return documentsStore.active;
  });

  const docDirty = $derived.by(() => {
    void documentsStore.listVersion;
    void documentsStore.contentVersion;
    return !!doc?.dirty;
  });

  const progress = $derived.by(() => {
    void documentsStore.contentVersion;
    void documentsStore.structureVersion;
    const paras = doc?.paras || [];
    const total = paras.length;
    let done = 0;
    for (const p of paras) {
      if (p?.done) done++;
    }
    const pct = total ? Math.round((done / total) * 100) : 0;
    return { done, total, pct };
  });

  const densityLabel = $derived(
    settingsStore.current.density === 'compact'
      ? '紧凑'
      : settingsStore.current.density === 'loose'
        ? '宽松'
        : '标准',
  );

  const srcEnc = $derived.by(() => {
    void documentsStore.listVersion;
    void documentsStore.structureVersion;
    return effectiveSourceEncoding(doc?.sourceEncoding, doc?.sourceBom);
  });
  const writeEnc = $derived.by(() => {
    void documentsStore.listVersion;
    void documentsStore.structureVersion;
    return normalizeEncoding(doc?.writeEncoding || srcEnc);
  });
  const encMismatch = $derived(!!doc && srcEnc !== writeEnc);
  const encodingLabel = $derived(
    encMismatch ? `${srcEnc.toUpperCase()} → ${writeEnc.toUpperCase()}` : srcEnc.toUpperCase(),
  );
  const backgroundMtView = $derived(!IS_NO_MT && mtState.batchRunning && mtState.batchDocId !== documentsStore.activeId
    ? getMtTaskView() : null);
  const hints = [
    ['nav.nextUntranslated', '下一未译'],
    ['file.save', '保存'],
    ['app.commandPalette', '命令'],
  ];
</script>

<footer class="statusbar" aria-label="状态栏">
  <div class="left">
    <span class="mode-indicator" title="当前工作模式">{WORKSPACE_MODES[workspace.mode].label}模式</span>
    <span class="status-dot" class:dirty={docDirty} aria-hidden="true"></span>
    {#if doc}
      <span class="tabular">
        {docDirty ? '未保存' : '已就绪'} · {progress.done}/{progress.total} ({progress.pct}%)
      </span>
    {:else}
      <span>准备就绪</span>
    {/if}
    {#if !IS_NO_MT && backgroundMtView}
      <button type="button" class="pill active tabular" title={`切回 ${mtState.batchDocName} 并查看机翻任务`}
        onclick={jumpToActiveBatchDoc}>
        <span>后台机翻 ·</span>
        <span class="mt-doc-name">{mtState.batchDocName}</span>
        <span>{backgroundMtView.progressText || '准备中'}</span>
      </button>
    {/if}
  </div>

  <div class="center hide-sm" aria-label="快捷键提示">
    <span class="hint"><kbd>{SUGGEST_SHORTCUT}</kbd> {editorState.suggestOpen ? '采纳' : '下一行'}</span>
    <span class="hint"><kbd>{navigationShortcuts(settingsStore.current.keymap.navScheme).next}</kbd> 下一行</span>
    {#each hints as [id, label] (id)}
      {@const shortcut = shortcutLabel(id)}
      {#if shortcut}<span class="hint"><kbd>{shortcut}</kbd> {label}</span>{/if}
    {/each}
  </div>

  <div class="right">
    {#if doc}
      <button
        type="button"
        class="pill"
        class:active={workspace.historyOpen}
        title="查看版本历史时间线"
        onclick={() => (workspace.historyOpen = !workspace.historyOpen)}
      >
        <Icon name="history" size={13} />
        <span>历史</span>
      </button>
    {/if}

    <button
      type="button"
      class="pill"
      class:active={workspace.statsOpen}
      title="查看翻译进度与统计仪表盘"
      onclick={() => (workspace.statsOpen = !workspace.statsOpen)}
    >
      <Icon name="bar-chart" size={13} />
      <span>统计</span>
    </button>

    <button
      type="button"
      class="pill"
      class:active={workspace.workbenchOpen}
      title={shortcutHint('view.workbench', '展开或收起底部工作区')}
      onclick={() => toggleWorkbench()}
    >
      <Icon name="panel-bottom" size={13} />
      <span>工作区</span>
    </button>

    <button
      type="button"
      class="pill"
      title="点击循环切换阅读密度"
      onclick={() => appCommands.execute('view.cycleDensity', currentCommandContext())}
    >
      <span>{densityLabel}</span>
    </button>

    <button
      type="button"
      class="pill tabular"
      class:warn={encMismatch}
      title={encMismatch ? '写出编码与读入编码不同，点击查看或修改' : '当前文件编码（点击切换或重新解码）'}
      onclick={() => (doc ? openEncodingDialog() : appCommands.execute('app.settings', currentCommandContext()))}
    >
      <span>{encodingLabel}</span>
    </button>

    <button
      type="button"
      class="pill"
      title={shortcutHint('view.zen', '进入禅意专注模式')}
      onclick={toggleZenMode}
    >
      <Icon name="maximize" size={13} />
    </button>
  </div>
</footer>

<style>
  .statusbar {
    height: var(--statusbar-h);
    padding: 0 var(--sp-3);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    background: var(--surface-base);
    border-top: 1px solid var(--border-hair);
    font-size: var(--fs-caption);
    color: var(--ink-mid);
    flex-shrink: 0;
    user-select: none;
  }

  .left,
  .center,
  .right {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .status-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--st-approved);
    flex-shrink: 0;
  }

  .status-dot.dirty {
    background: var(--st-pending);
  }

  .hint {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--ink-dim);
  }

  .hint kbd {
    font-family: var(--font-mono);
    font-size: var(--fs-caption);
    padding: 0 4px;
    border-radius: 3px;
    background: var(--surface-raised);
    color: var(--ink-mid);
  }

  .pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 22px;
    padding: 0 7px;
    border: 0;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--ink-mid);
    font-family: inherit;
    font-size: var(--fs-caption);
    cursor: pointer;
  }

  .pill:hover {
    background: var(--ov-hover);
    color: var(--ink-hi);
  }

  .pill.active {
    background: var(--accent-soft);
    color: var(--accent);
  }

  .mode-indicator {
    padding: 2px 7px;
    border-radius: var(--r-xs);
    background: var(--accent-soft);
    color: var(--accent);
    white-space: nowrap;
  }

  .pill.warn {
    background: var(--st-pending-bg);
    color: var(--st-pending);
  }

  .mt-doc-name {
    max-width: 18ch;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  @media (max-width: 1040px) {
    .hide-sm {
      display: none;
    }
  }
</style>
