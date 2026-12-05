<script>
  import { shortcutHint } from '../../state/app-commands.js';
  import { onDestroy } from 'svelte';
  import Icon from '../primitives/Icon.svelte';
  import Button from '../primitives/Button.svelte';
  import Segmented from '../primitives/Segmented.svelte';
  import { extractSceneOutline } from '../../core/scene-outline.js';
  import { requestJumpToRow, setSpeakerFilter } from '../../state/editor.svelte.js';
  import { getPinnedRows, projectNavigation, setProofFilter, toggleRowPin } from '../../state/proof.svelte.js';
  import Dialog from '../primitives/Dialog.svelte';
  import { EXPORT_FORMATS } from '../../core/exporter.js';
  import { aggregateProjectProgress, summarizeParsedParas } from '../../core/project-progress.js';
  import { platform } from '../../platform/adapter.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import { confirmDialog } from '../../state/dialogs.svelte.js';
  import { openContextMenu } from '../../state/contextmenu.svelte.js';
  import { closeDeliveryChecklist, openDeliveryChecklist, workspace } from '../../state/workspace.svelte.js';
  import { deliveryChecklistNeedsScan, refreshDeliveryChecklist } from '../../state/delivery.svelte.js';
  import { findOpenProjectDocument, progressKeyForEntry, projectState, scanProjectProgress } from '../../state/project.svelte.js';
  import { appCommands, currentCommandContext } from '../../state/app-commands.js';
  import { openProjectTreeEntry, closeDocumentSession, batchExportOpenDocuments } from '../../services/document-service.js';

  const tabs = [
    { id: 'files', label: '文件' },
    { id: 'outline', label: '大纲' },
    { id: 'bookmarks', label: '书签' },
  ];
  const activeDoc = $derived(documentsStore.active);
  const outline = $derived.by(() => {
    void documentsStore.contentVersion;
    return extractSceneOutline(activeDoc?.paras, { rawText: activeDoc?.rawText || '' });
  });
  const pinnedRows = $derived(getPinnedRows(activeDoc));

  function jumpToRow(index) {
    if (!activeDoc) return;
    workspace.mainView = 'editor';
    setSpeakerFilter('');
    setProofFilter('all');
    workspace.projectDrawerOpen = false;
    requestJumpToRow(index, { docId: activeDoc.id, center: true, focus: true });
  }

  const docs = $derived(documentsStore.list);
  const activeId = $derived(documentsStore.activeId);
  const projectProgress = $derived.by(() => {
    void documentsStore.contentVersion;
    const merged = Object.create(null);
    for (const [k, v] of Object.entries(projectState.fileProgress || {})) {
      merged[k] = v;
    }
    for (const ent of projectState.entries) {
      if (!ent || ent.kind !== 'file') continue;
      const openDoc = findOpenProjectDocument(ent, docs);
      if (openDoc) {
        const key = progressKeyForEntry(ent);
        if (key && (key in merged || projectState.scanDone > 0)) {
          merged[key] = summarizeParsedParas(openDoc.paras);
        }
      }
    }
    return aggregateProjectProgress(merged);
  });
  const isDesktop = platform.isDesktop();

  let listEl = $state(null);
  let batchDialogOpen = $state(false);
  let batchExporting = $state(false);
  let selectedFormat = $state('bilingual');
  let dragState = $state(null); // { id, fromIndex, overIndex, pos: 'before' | 'after' }
  let stopDrag = null;
  let suppressClickUntil = 0;

  onDestroy(() => stopDrag?.());

  function percentOf(doc) {
    void documentsStore.contentVersion;
    if (!doc?.paras?.length) return 0;
    let done = 0;
    for (const p of doc.paras) {
      if (p?.done) done++;
    }
    return Math.round((done / doc.paras.length) * 100);
  }

  function progressForTreeEntry(entry) {
    const doc = findOpenProjectDocument(entry, docs);
    if (!doc) return projectState.fileProgress[progressKeyForEntry(entry)];
    void documentsStore.contentVersion;
    return summarizeParsedParas(doc.paras);
  }

  async function confirmBatchExport() {
    batchDialogOpen = false;
    batchExporting = true;
    try {
      await batchExportOpenDocuments(selectedFormat);
    } finally {
      batchExporting = false;
    }
  }

  function closeDrawerAndRestoreFocus() {
    workspace.projectDrawerOpen = false;
    queueMicrotask(() => {
      document.querySelector('#projectDrawerToggleWrap button')?.focus?.();
    });
  }

  async function requestCloseDoc(doc) {
    if (!doc) return;
    if (doc.dirty) {
      const ok = await confirmDialog({
        title: `关闭未保存文档「${doc.name}」`,
        message: '该文档有尚未写回原文件的改动（自动保存进度仍会保留）。确定关闭此标签页吗？',
        confirmLabel: '关闭标签',
        cancelLabel: '取消',
        danger: true,
      });
      if (!ok) return;
    }
    await closeDocumentSession(doc.id);
  }

  function computeTargetIndex(fromIndex, overIndex, pos) {
    const rawSlot = pos === 'after' ? overIndex + 1 : overIndex;
    return fromIndex < rawSlot ? rawSlot - 1 : rawSlot;
  }

  function startDocDrag(event, doc, fromIndex) {
    if (event.button !== 0 || docs.length < 2) return;
    stopDrag?.();
    const startY = event.clientY;
    const prevSelect = document.body.style.userSelect;
    let activeDrag = false;

    const resolveDropTarget = (clientY) => {
      const rows = listEl ? [...listEl.querySelectorAll('.doc-row')] : [];
      if (!rows.length) return { overIndex: fromIndex, pos: 'before' };
      const firstRect = rows[0].getBoundingClientRect();
      if (clientY <= firstRect.top) return { overIndex: 0, pos: 'before' };
      const lastIdx = rows.length - 1;
      const lastRect = rows[lastIdx].getBoundingClientRect();
      if (clientY >= lastRect.bottom) return { overIndex: lastIdx, pos: 'after' };
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i].getBoundingClientRect();
        if (clientY >= r.top && clientY <= r.bottom) {
          return { overIndex: i, pos: clientY < r.top + r.height / 2 ? 'before' : 'after' };
        }
      }
      return { overIndex: fromIndex, pos: 'before' };
    };

    const onMove = (ev) => {
      if (!activeDrag) {
        if (Math.abs(ev.clientY - startY) < 5) return;
        activeDrag = true;
        document.body.style.userSelect = 'none';
      }
      const target = resolveDropTarget(ev.clientY);
      dragState = { id: doc.id, fromIndex, ...target };
    };

    const cleanup = (commit) => {
      const current = dragState;
      dragState = null;
      if (activeDrag) {
        document.body.style.userSelect = prevSelect;
        suppressClickUntil = performance.now() + 160;
        if (commit && current && current.id === doc.id) {
          const toIndex = computeTargetIndex(current.fromIndex, current.overIndex, current.pos);
          if (toIndex !== current.fromIndex) {
            documentsStore.reorder(doc.id, toIndex);
          }
        }
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onCancel);
      if (stopDrag === abort) stopDrag = null;
    };

    const onUp = () => cleanup(true);
    const onCancel = () => cleanup(false);
    const abort = () => cleanup(false);
    stopDrag = abort;

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
    window.addEventListener('pointercancel', onCancel, { once: true });
    window.addEventListener('blur', onCancel, { once: true });
  }

  function handleDocClick(docId) {
    if (performance.now() < suppressClickUntil) return;
    closeDeliveryChecklist();
    documentsStore.activate(docId);
  }

  function handleTreeClick(entry) {
    closeDeliveryChecklist();
    return openProjectTreeEntry(entry);
  }

  function handleDeliveryClick() {
    openDeliveryChecklist();
    if (deliveryChecklistNeedsScan()) void refreshDeliveryChecklist();
  }

  function moveDoc(docId, toIndex, refocus = false) {
    if (!documentsStore.reorder(docId, toIndex)) return;
    if (refocus) {
      queueMicrotask(() => {
        listEl?.querySelector(`[data-doc-id="${docId}"] .doc-btn`)?.focus?.();
      });
    }
  }

  function handleDocKeydown(event, doc, idx) {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'ArrowUp' && idx > 0) {
      event.preventDefault();
      moveDoc(doc.id, idx - 1, true);
    } else if (event.key === 'ArrowDown' && idx < docs.length - 1) {
      event.preventDefault();
      moveDoc(doc.id, idx + 1, true);
    }
  }

  function openDocMenu(event, doc, idx) {
    event.preventDefault();
    const lastIdx = docs.length - 1;
    openContextMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        { id: 'up', label: '上移一位', hint: 'Alt+↑', disabled: idx <= 0 },
        { id: 'down', label: '下移一位', hint: 'Alt+↓', disabled: idx >= lastIdx },
        { id: 'top', label: '移到顶部', disabled: idx <= 0 },
        { id: 'bottom', label: '移到底部', disabled: idx >= lastIdx },
        { sep: true },
        { id: 'close', label: '关闭标签', danger: true },
      ],
      onSelect: (item) => {
        if (item.id === 'up') moveDoc(doc.id, idx - 1);
        else if (item.id === 'down') moveDoc(doc.id, idx + 1);
        else if (item.id === 'top') moveDoc(doc.id, 0);
        else if (item.id === 'bottom') moveDoc(doc.id, lastIdx);
        else if (item.id === 'close') void requestCloseDoc(doc);
      },
    });
  }
</script>

{#if workspace.projectDrawerOpen}
  <aside class="project-drawer" aria-label="项目与已打开文档">
    <header class="drawer-head">
      <span class="drawer-title">项目工作区</span>
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        ariaLabel="收起项目抽屉"
        title={shortcutHint('view.projectDrawer', '收起')}
        onclick={closeDrawerAndRestoreFocus}
      >
        <Icon name="x" size={15} />
      </Button>
    </header>

    <div class="drawer-tabs">
      <Segmented options={tabs} value={projectNavigation.tab} ariaLabel="项目导航"
        onchange={(tab) => (projectNavigation.tab = tab)} />
    </div>
    <div class="drawer-scroll">
      {#if projectNavigation.tab === 'outline'}
        <ul class="doc-list">
          {#each outline as scene (scene.id)}
            <li>
              <button type="button" class="tree-file scene-link" onclick={() => jumpToRow(scene.startRow)}>
                <span>{scene.title}</span>
                <small>第 {scene.startRow + 1}–{scene.endRow + 1} 行 · {scene.doneRows}/{scene.totalRows}</small>
                <progress max={scene.totalRows} value={scene.doneRows} aria-label="翻译进度"></progress>
              </button>
            </li>
          {:else}
            <li class="empty-note">{activeDoc ? '当前脚本没有场景标记。' : '打开脚本后可查看大纲。'}</li>
          {/each}
        </ul>
      {:else if projectNavigation.tab === 'bookmarks'}
        <ul class="doc-list">
          {#each pinnedRows as index (index)}
            {@const row = activeDoc.paras[index]}
            <li class="doc-row">
              <button type="button" class="doc-btn" onclick={() => jumpToRow(index)}>
                <span class="tabular">#{index + 1}</span>
                <span class="doc-label" lang="ja">{row.name ? row.name + ' · ' : ''}{row.content || row.orig}</span>
              </button>
              <Button size="sm" variant="ghost" iconOnly ariaLabel={'移除第 ' + (index + 1) + ' 行书签'}
                onclick={() => toggleRowPin(index, activeDoc)}><Icon name="x" size={13} /></Button>
            </li>
          {:else}
            <li class="empty-note">{activeDoc ? '当前脚本没有行书签。' : '打开脚本后可查看书签。'}</li>
          {/each}
        </ul>
      {:else}
      <section class="section">
        <div class="sec-head">
          <span>已打开文档</span>
          <div class="sec-tools">
            {#if docs.length > 1}
              <button
                type="button"
                class="sort-btn"
                title="按文件名自然排序（也可直接上下拖拽或右键文档调整顺序）"
                onclick={() => documentsStore.sortByName()}
              >
                按名排序
              </button>
            {/if}
            <em class="tabular">{docs.length}</em>
          </div>
        </div>

        {#if docs.length === 0}
          <p class="empty-note">尚未打开任何脚本。点击下方导入或直接拖入窗口。</p>
        {:else}
          <ul bind:this={listEl} class="doc-list" role="tablist" aria-label="已打开文档（可上下拖拽排序）">
            {#each docs as doc, idx (doc.id)}
              {@const pct = percentOf(doc)}
              {@const previewIdx = dragState ? computeTargetIndex(dragState.fromIndex, dragState.overIndex, dragState.pos) : -1}
              {@const showDropLine = !!dragState && dragState.overIndex === idx && previewIdx !== dragState.fromIndex}
              <li
                class="doc-row"
                class:active={doc.id === activeId}
                class:is-dragging={dragState?.id === doc.id}
                class:drop-before={showDropLine && dragState.pos === 'before'}
                class:drop-after={showDropLine && dragState.pos === 'after'}
                data-doc-id={doc.id}
                oncontextmenu={(e) => openDocMenu(e, doc, idx)}
              >
                <button
                  type="button"
                  class="doc-btn"
                  role="tab"
                  aria-selected={doc.id === activeId}
                  title={docs.length > 1 ? `${doc.name}（可上下拖动调整顺序，或 Alt+↑/↓）` : doc.name}
                  onpointerdown={(e) => startDocDrag(e, doc, idx)}
                  onclick={() => handleDocClick(doc.id)}
                  onkeydown={(e) => handleDocKeydown(e, doc, idx)}
                >
                  <Icon name="file-text" size={14} />
                  <span class="doc-label">{doc.name}</span>
                  {#if doc.dirty}
                    <span class="dirty-dot" title="未保存"></span>
                  {/if}
                  <span class="doc-pct tabular">{pct}%</span>
                </button>
                <button
                  type="button"
                  class="doc-close"
                  aria-label="关闭 {doc.name}"
                  onclick={() => void requestCloseDoc(doc)}
                >
                  <Icon name="x" size={13} />
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      </section>

      <section class="section">
        <div class="sec-head">
          <span class="project-title" title={projectState.folderName}>项目目录{projectState.folderName ? ` · ${projectState.folderName}` : ''}</span>
          {#if projectState.entries.length > 0}
            <Button
              variant="ghost"
              size="sm"
              busy={projectState.scanning}
              onclick={() => scanProjectProgress({ openDocs: docs })}
            >扫描进度</Button>
          {/if}
        </div>
        <div class="folder-actions">
          <Button
            variant="secondary"
            size="sm"
            busy={projectState.loading}
            onclick={() => appCommands.execute('file.openFolder', currentCommandContext())}
          >
            <Icon name="folder" size={14} />
            <span>选择文件夹…</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onclick={() => appCommands.execute('file.open', currentCommandContext())}
          >
            <Icon name="plus" size={14} />
            <span>打开单文件</span>
          </Button>
        </div>
        <Button
          size="sm"
          active={workspace.mainView === 'delivery'}
          ariaPressed={workspace.mainView === 'delivery'}
          onclick={handleDeliveryClick}
        >交付清单</Button>
        {#if projectState.entries.length > 0}
          <div class="scan-summary tabular" role="status">
            {#if projectState.scanning}
              正在扫描 {projectState.scanDone}/{projectState.scanTotal}…
            {:else if projectProgress.files > 0 || projectState.scanDone > 0}
              已扫描 {projectProgress.files} 份 · 已译 {projectProgress.done} / {projectProgress.total}（{projectProgress.percent}%）
            {/if}
          </div>
          <ul class="tree-list">
            {#each projectState.entries as ent, ei (ent.path || ent.relPath || ent.name + ':' + ei)}
              <li style="padding-left: {Math.min(ent.depth || 0, 8) * 12}px">
                {#if ent.kind === 'directory'}
                  <div class="tree-dir">
                    <Icon name="folder" size={13} />
                    <span>{ent.name}</span>
                  </div>
                {:else}
                  {@const progress = progressForTreeEntry(ent)}
                  <button
                    type="button"
                    class="tree-file"
                    onclick={() => handleTreeClick(ent)}
                  >
                    <Icon name="file-text" size={13} />
                    <span>{ent.name}</span>
                    {#if progress}
                      <em class="tree-pct tabular" title={`已译 ${progress.done} / ${progress.total}，未译 ${progress.untranslated}`}>{progress.percent}%</em>
                    {/if}
                  </button>
                {/if}
              </li>
            {/each}
          </ul>
        {:else}
          <p class="empty-note">选择脚本目录后，此处按自然序展示项目文件树。</p>
        {/if}
      </section>
      {/if}
    </div>

    <footer class="drawer-foot">
      <Button
        variant="ghost"
        size="sm"
        onclick={() => appCommands.execute('file.importRecordPack', currentCommandContext())}
      >
        <Icon name="package" size={14} />
        <span>导入记录包</span>
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={docs.length === 0}
        busy={batchExporting}
        ariaHaspopup="dialog"
        onclick={() => (batchDialogOpen = true)}
      >
        <Icon name="download" size={14} />
        <span>批量导出</span>
      </Button>
    </footer>
  </aside>
{/if}

<Dialog open={batchDialogOpen} title="批量导出" description={`已打开 ${docs.length} 份文档`} onclose={() => (batchDialogOpen = false)}>
  <label class="batch-format">
    <span>导出格式</span>
    <select bind:value={selectedFormat} data-autofocus aria-describedby="batch-export-hint">
      {#each EXPORT_FORMATS as format (format.id)}
        <option value={format.id}>{format.label}</option>
      {/each}
    </select>
  </label>
  <p id="batch-export-hint" class="batch-hint">
    {#if isDesktop}
      桌面端将交付物写入所选文件夹，遇同名文件自动改名绝不覆盖原稿；原格式沿用各文档原编码。
    {:else if selectedFormat === 'original'}
      浏览器端原格式将逐份下载可解析交付物。
    {:else}
      浏览器会将各份交付物合并为单个文件下载。
    {/if}
    {#if selectedFormat === 'original'}原格式会自动跳过禁止回写的文档。{/if}
  </p>
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (batchDialogOpen = false)}>取消</Button>
    <Button variant="primary" disabled={docs.length === 0} onclick={confirmBatchExport}>导出</Button>
  {/snippet}
</Dialog>

<style>
  .drawer-tabs { padding: var(--sp-2) var(--sp-3) 0; }
  .scene-link { display: grid; gap: var(--sp-1); }
  .scene-link span { width: 100%; }
  .scene-link small { color: var(--ink-mid); }
  .scene-link progress { width: 100%; height: 4px; accent-color: var(--accent); }
  .project-drawer {
    width: 256px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    background: var(--surface-base);
    border-right: 1px solid var(--border-hair);
    z-index: var(--z-drawer);
  }

  @media (max-width: 860px) {
    .project-drawer {
      position: absolute;
      top: 0;
      bottom: 0;
      left: 0;
      box-shadow: var(--shadow-modal);
    }
  }

  .drawer-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px var(--sp-3);
    border-bottom: 1px solid var(--border-hair);
  }

  .drawer-title {
    font-size: var(--fs-caption);
    font-weight: 600;
    color: var(--ink-hi);
    letter-spacing: 0.02em;
  }

  .drawer-scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: var(--sp-3);
    display: flex;
    flex-direction: column;
    gap: var(--sp-5);
  }

  .sec-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: var(--sp-2);
    font-size: var(--fs-caption);
    font-weight: 500;
    color: var(--ink-mid);
  }

  .sec-head em {
    font-style: normal;
    color: var(--ink-dim);
  }

  .project-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .scan-summary:not(:empty) {
    margin-bottom: var(--sp-2);
    font-size: var(--fs-caption);
    color: var(--ink-dim);
  }

  .batch-format {
    display: grid;
    gap: var(--sp-2);
    font-size: var(--fs-body);
  }

  .batch-format select {
    padding: var(--sp-2);
    border: 1px solid var(--border-soft);
    border-radius: var(--r-sm);
    background: var(--surface-raised);
    color: var(--ink-hi);
    font: inherit;
  }

  .batch-hint {
    margin: var(--sp-3) 0 0;
    font-size: var(--fs-caption);
    line-height: 1.55;
    color: var(--ink-mid);
  }

  .sec-tools {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .sort-btn {
    padding: 1px 6px;
    border: 1px solid var(--border-hair);
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--ink-mid);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    cursor: pointer;
  }

  .sort-btn:hover {
    background: var(--ov-hover);
    color: var(--ink-hi);
    border-color: var(--border-soft);
  }

  .doc-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .doc-row {
    position: relative;
    display: flex;
    align-items: center;
    border-radius: var(--r-sm);
  }

  .doc-row.is-dragging {
    opacity: 0.45;
  }

  .doc-row.drop-before::before,
  .doc-row.drop-after::after {
    content: "";
    position: absolute;
    left: 6px;
    right: 6px;
    height: 2px;
    border-radius: 1px;
    background: var(--accent);
    pointer-events: none;
  }

  .doc-row.drop-before::before {
    top: -2px;
  }

  .doc-row.drop-after::after {
    bottom: -2px;
  }

  .doc-row:hover {
    background: var(--ov-hover);
  }

  .doc-row.active {
    background: var(--accent-soft);
  }

  .doc-btn {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 7px 8px;
    border: 0;
    background: transparent;
    color: var(--ink);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    cursor: pointer;
    text-align: left;
  }

  .doc-row.active .doc-btn {
    color: var(--ink-hi);
    font-weight: 500;
  }

  .doc-label {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dirty-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--st-pending);
    flex-shrink: 0;
  }

  .doc-pct {
    color: var(--ink-dim);
    font-size: var(--fs-caption);
  }

  .doc-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    margin-right: 4px;
    border: 0;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--ink-dim);
    cursor: pointer;
    opacity: 0;
  }

  .doc-row:hover .doc-close,
  .doc-row.active .doc-close,
  .doc-close:focus-visible {
    opacity: 1;
  }

  .doc-close:hover {
    background: var(--ov-hover);
    color: var(--ink-hi);
  }

  .folder-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: var(--sp-2);
  }

  .empty-note {
    margin: 0;
    font-size: var(--fs-caption);
    color: var(--ink-dim);
    line-height: 1.55;
  }

  .tree-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .tree-dir {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 6px;
    font-size: var(--fs-caption);
    color: var(--ink-mid);
    font-weight: 500;
  }

  .tree-file {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 6px;
    border: 0;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--ink);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    text-align: left;
    cursor: pointer;
  }

  .tree-file:hover {
    background: var(--ov-hover);
    color: var(--ink-hi);
  }

  .tree-file span,
  .tree-dir span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tree-pct {
    margin-left: auto;
    flex-shrink: 0;
    font-style: normal;
    font-size: var(--fs-caption);
    color: var(--ink-dim);
  }

  .drawer-foot {
    padding: var(--sp-2) var(--sp-3);
    border-top: 1px solid var(--border-hair);
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
</style>
