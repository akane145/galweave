<script>
  import { shortcutHint } from '../../state/app-commands.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import { requestJumpToRow } from '../../state/editor.svelte.js';
  import { makeQaIgnoreKey } from '../../core/qa.js';
  import { resolveUniqueChangeRowIndex } from '../../core/proof-kb.js';
  import {
    batchArchiveChangesToKb,
    openKbCaptureFromRow,
    openKbManager,
    proofKbState,
  } from '../../state/proof-kb.svelte.js';
  import {
    addProjectKanaWhitelist,
    approveAndContinue,
    CHANGE_SOURCES,
    exportProofReport,
    formatTransPreview,
    getMtDiffSummary,
    getProofOverview,
    holdAndNext,
    ISSUE_CATEGORIES,
    ISSUE_CATEGORY_LABELS,
    jumpProofQueue,
    proofState,
    restoreProofChange,
    restoreRowQaIgnore,
    revertRowToMtBaseline,
    setProofEnabled,
    setProofIssueCategory,
    setProofPanelMode,
    setProofQueueKind,
    toggleRowQaIgnore,
  } from '../../state/proof.svelte.js';
  import { IS_NO_MT } from '../../state/app-commands.js';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
  import Segmented from '../primitives/Segmented.svelte';

  const mt = $derived(!IS_NO_MT ? getMtDiffSummary() : null);
  const hasMtBaseline = $derived(!!mt?.total);
  const modes = $derived([
    { id: 'queue', label: '队列' },
    { id: 'issues', label: '问题' },
    { id: 'changes', label: '改动' },
    ...(!IS_NO_MT && hasMtBaseline ? [{ id: 'mt', label: 'MT对比' }] : []),
  ]);
  $effect(() => {
    if (proofState.panelMode === 'mt' && (IS_NO_MT || !hasMtBaseline)) {
      setProofPanelMode('queue');
    }
  });
  const queueKinds = [
    { id: 'pending', label: '待校对' },
    { id: 'issues', label: '异常与问题' },
    { id: 'annotations', label: '有批注' },
  ];
  const diagnosticCategories = ISSUE_CATEGORIES.filter((kind) => kind !== 'manual' && kind !== 'annotation');

  const doc = $derived.by(() => {
    void documentsStore.listVersion;
    void documentsStore.contentVersion;
    void documentsStore.structureVersion;
    return documentsStore.active;
  });
  const enabled = $derived.by(() => {
    void documentsStore.listVersion;
    void documentsStore.contentVersion;
    void proofState.version;
    return !!doc?.proofEnabled;
  });
  const activeRow = $derived(documentsStore.activeRowIndex);
  const hasActiveRow = $derived(!!doc?.paras[activeRow]);
  const overview = $derived(getProofOverview());
  const { diag, stats, catCounts, queue } = $derived(overview);
  const queueCategories = $derived(ISSUE_CATEGORIES.filter((key) => key === 'all' || catCounts[key] > 0));
  const diagnosticCategory = $derived(diagnosticCategories.includes(proofState.issueCategory) ? proofState.issueCategory : 'all');
  const issues = $derived(diagnosticCategory === 'all' ? diag.items : diag.items.filter((item) => item.kind === diagnosticCategory));
  const changes = $derived(proofState.activeDocId === doc?.id ? proofState.changes : []);

  let exporting = $state(false);
  let selectedChangeIds = $state([]);
  let batchArchiving = $state(false);

  $effect(() => {
    const validIds = new Set(changes.map((c) => c.id));
    if (selectedChangeIds.some((id) => !validIds.has(id))) {
      selectedChangeIds = selectedChangeIds.filter((id) => validIds.has(id));
    }
  });

  async function exportReport() {
    exporting = true;
    try {
      await exportProofReport();
    } finally {
      exporting = false;
    }
  }

  function changeRow(change) {
    return resolveUniqueChangeRowIndex(change, doc?.paras);
  }

  function togglePickChange(id) {
    if (selectedChangeIds.includes(id)) {
      selectedChangeIds = selectedChangeIds.filter((x) => x !== id);
    } else {
      selectedChangeIds = [...selectedChangeIds, id];
    }
  }

  async function archivePickedChanges() {
    if (!doc || !selectedChangeIds.length || batchArchiving) return;
    const picked = changes.filter((c) => selectedChangeIds.includes(c.id));
    if (!picked.length) return;
    batchArchiving = true;
    try {
      const res = await batchArchiveChangesToKb(doc, picked);
      if (res) selectedChangeIds = [];
    } finally {
      batchArchiving = false;
    }
  }
</script>

{#snippet categoryChips(categories, selected, showCounts)}
  <div class="chips" role="group" aria-label="问题分类">
    {#each categories as key (key)}
      <button type="button" class="chip" aria-pressed={selected === key} onclick={() => setProofIssueCategory(key)}>
        {ISSUE_CATEGORY_LABELS[key]}{showCounts ? ` (${catCounts[key]})` : ''}
      </button>
    {/each}
  </div>
{/snippet}

{#snippet comparison(before, after, beforeLabel, afterLabel)}
  <dl class="comparison">
    <div><dt>{beforeLabel}</dt><dd class="before">{before || '（空）'}</dd></div>
    <div><dt>{afterLabel}</dt><dd class="after">{after || '（空）'}</dd></div>
  </dl>
{/snippet}

<div class="feed">
  <section class="card" aria-label="校对总览">
    <header>
      <h3><Icon name="check-circle" size={16} /> 校对进度</h3>
      <label class="toggle">
        <input type="checkbox" role="switch" checked={enabled} disabled={!doc} onchange={(event) => setProofEnabled(event.currentTarget.checked)} />
        校对模式
      </label>
    </header>
    <dl class="stats">
      <div class="pending"><dt>待校对</dt><dd>{stats.pending}</dd></div>
      <div class="issue"><dt>有问题</dt><dd>{stats.issue}</dd></div>
      <div class="approved"><dt>已通过</dt><dd>{stats.approved}</dd></div>
      <div><dt>未解批注</dt><dd>{stats.openAnnotations}</dd></div>
    </dl>
    <div class="actions">
      <Button size="sm" variant="ghost" onclick={() => openKbManager()}>
        <Icon name="bookmark" size={14} /> 译注库 ({proofKbState.entries.length})
      </Button>
      <Button size="sm" disabled={!doc} busy={exporting} onclick={exportReport}>
        <Icon name="download" size={14} /> 导出校对意见
      </Button>
    </div>
  </section>

  <div class="mode-tabs">
    <Segmented options={modes} value={proofState.panelMode} onchange={setProofPanelMode} ariaLabel="校对视图" />
  </div>

  {#if !doc}
    <p class="muted">打开文档后即可开始校对。</p>
  {:else if proofState.panelMode === 'queue'}
    <section class="card" aria-label="连续校对队列">
      <header>
        <label class="queue-kind">
          队列来源
          <select bind:value={() => proofState.queueKind, setProofQueueKind}>
            {#each queueKinds as kind (kind.id)}<option value={kind.id}>{kind.label}</option>{/each}
          </select>
        </label>
        <span class="badge">{queue.length} 行</span>
      </header>
      {#if proofState.queueKind === 'issues'}
        {@render categoryChips(queueCategories, proofState.issueCategory, true)}
      {/if}
      <div class="actions">
        <Button size="sm" variant="ghost" disabled={!queue.length} onclick={() => jumpProofQueue(-1)}>上一条</Button>
        <Button size="sm" variant="ghost" disabled={!queue.length || !hasActiveRow} onclick={() => holdAndNext()}>保留·下一条</Button>
        <Button size="sm" variant="primary" disabled={!hasActiveRow} onclick={() => approveAndContinue()}>
          <Icon name="check" size={14} /> {enabled ? shortcutHint('proof.approveNext', '通过并继续') : '通过并继续'}
        </Button>
      </div>
      <ul class="list">
        {#each queue.slice(0, 40) as i (i)}
          <li>
            <button type="button" class="entry queue-entry" aria-current={i === activeRow ? 'true' : undefined} onclick={() => requestJumpToRow(i)}>
              <span class="line">第 {i + 1} 行</span>
              <span class="queue-preview" lang="ja">{doc.paras[i].content || doc.paras[i].name || doc.paras[i].orig}</span>
            </button>
          </li>
        {:else}
          <li class="muted">当前队列已清空。</li>
        {/each}
      </ul>
      {#if queue.length > 40}<p class="muted">已显示前 40 行，共 {queue.length} 行。</p>{/if}
    </section>
  {:else if proofState.panelMode === 'issues'}
    <section class="card" aria-label="问题与漏翻清单">
      {@render categoryChips(diagnosticCategories, diagnosticCategory, false)}
      <ul class="list">
        {#each issues as item (item)}
          <li>
            <button type="button" class="entry" onclick={() => requestJumpToRow(item.i)}>
              <span class="meta">
                <span class="line">第 {item.i + 1} 行</span>
                <span class="badge issue">{ISSUE_CATEGORY_LABELS[item.kind]}</span>
              </span>
              <span class="diagnosis">{item.label}</span>
              <span class="snippet original" lang="ja">{item.origPreview || doc.paras[item.i].content || '（原文为空）'}</span>
              <span class="snippet target">{item.transPreview || formatTransPreview(doc.paras[item.i]) || '（译文为空）'}</span>
            </button>
            <div class="diagnostic-actions">
              <Button size="sm" variant="ghost" onclick={(event) => { event.stopPropagation(); toggleRowQaIgnore(item.i, item); }}>本行忽略</Button>
              {#if item.kind === 'kana'}
                <Button size="sm" variant="ghost" onclick={(event) => { event.stopPropagation(); void addProjectKanaWhitelist(item.value); }}>加白名单</Button>
              {/if}
            </div>
          </li>
        {:else}
          <li class="muted">此分类暂无诊断。</li>
        {/each}
      </ul>
      {#if diag.ignoredItems.length}
        <details class="ignored-items">
          <summary>已忽略提示 ({diag.ignoredItems.length})</summary>
          <ul class="list">
            {#each diag.ignoredItems as item (item)}
              <li class="ignored-item">
                <span>第 {item.i + 1} 行 · {item.label}</span>
                <Button size="sm" variant="ghost" onclick={() => restoreRowQaIgnore(item.i, makeQaIgnoreKey(item))}>恢复</Button>
              </li>
            {/each}
          </ul>
        </details>
      {/if}
    </section>
  {:else if proofState.panelMode === 'changes'}
    <section class="card" aria-label="修改记录">
      {#if changes.length}
        <div class="batch-bar">
          <span class="muted">已选 {selectedChangeIds.length} / {changes.length}</span>
          <div class="actions">
            <Button size="sm" variant="ghost" onclick={() => {
              selectedChangeIds = selectedChangeIds.length === changes.length ? [] : changes.map((c) => c.id);
            }}>
              {selectedChangeIds.length === changes.length ? '取消全选' : '全选'}
            </Button>
            <Button size="sm" variant="primary" disabled={!selectedChangeIds.length} busy={batchArchiving} onclick={archivePickedChanges}>
              <Icon name="bookmark" size={14} /> 批量收入译注库
            </Button>
          </div>
        </div>
      {/if}
      {#each changes as change (change.id)}
        {@const row = changeRow(change)}
        <article class="record">
          <div class="meta">
            <input
              type="checkbox"
              aria-label={`选择第 ${row >= 0 ? row + 1 : change.line} 行改动`}
              checked={selectedChangeIds.includes(change.id)}
              onchange={() => togglePickChange(change.id)}
            />
            <button type="button" class="line line-link" disabled={row < 0} onclick={() => requestJumpToRow(row)}>第 {row >= 0 ? row + 1 : change.line} 行</button>
            <span class="badge">{change.field === 'nameTr' ? '译名' : '译文'}</span>
            <span class="badge">{CHANGE_SOURCES[change.source] ?? '编辑'}</span>
          </div>
          {@render comparison(change.before, change.after, '修改前', '修改后')}
          <div class="actions">
            <Button size="sm" variant="ghost" disabled={row < 0} onclick={() => restoreProofChange(change.id)}>
              <Icon name="undo" size={14} /> 还原
            </Button>
            <Button size="sm" disabled={row < 0} onclick={() => void openKbCaptureFromRow({ doc, rowIndex: row, change })}>
              <Icon name="bookmark" size={14} /> 收入译注库
            </Button>
          </div>
        </article>
      {:else}
        <p class="muted">暂无修改记录。</p>
      {/each}
    </section>
  {:else if mt}
    <section class="card" aria-label="机翻对比">
      <dl class="stats mt-stats">
        <div><dt>机翻基线</dt><dd>{mt.total}</dd></div>
        <div class="approved"><dt>直接采纳</dt><dd>{mt.kept}</dd></div>
        <div><dt>采纳率</dt><dd>{mt.keepRate}</dd></div>
      </dl>
      {#if mt.summary.categories.length}
        <dl class="chips">
          {#each mt.summary.categories as category (category.key)}
            <div class="badge category"><dt>{category.label}</dt><dd>{category.count}</dd></div>
          {/each}
        </dl>
      {/if}
      {#each mt.edits.slice(0, 50) as edit (edit.i)}
        <article class="record">
          <header>
            <button type="button" class="line line-link" onclick={() => requestJumpToRow(edit.i)}>第 {edit.i + 1} 行</button>
            <div class="actions">
              <Button size="sm" variant="ghost" onclick={() => revertRowToMtBaseline(edit.i)}>
                <Icon name="undo" size={14} /> 回退初稿
              </Button>
              <Button size="sm" onclick={() => void openKbCaptureFromRow({
                doc,
                rowIndex: edit.i,
                expectedOrig: doc.paras?.[edit.i]?.orig,
                mtBaselineText: edit.before,
                forceMtSource: true,
              })}>
                <Icon name="bookmark" size={14} /> 收入译注库
              </Button>
            </div>
          </header>
          {@render comparison(edit.before, edit.after, '机翻初稿', '当前译文')}
        </article>
      {:else}
        <p class="muted">{mt.total ? '暂无机翻后修改的行。' : '暂无机翻基线。'}</p>
      {/each}
      {#if mt.edits.length > 50}<p class="muted">已显示前 50 行，共 {mt.edits.length} 行。</p>{/if}
    </section>
  {/if}
</div>

<style>
  .diagnostic-actions { display: flex; flex-wrap: wrap; gap: var(--sp-1); padding-inline: var(--sp-2); }
  .ignored-items { border-top: 1px solid var(--border-hair); padding-top: var(--sp-2); }
  .ignored-items summary { cursor: pointer; color: var(--ink-mid); }
  .ignored-item { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); }
  .ignored-item span { overflow-wrap: anywhere; }
  .feed, .card, .record, .list, .entry {
    display: grid;
    gap: var(--sp-2);
    min-width: 0;
  }

  .feed { gap: var(--sp-3); color: var(--ink); font-size: var(--fs-body); }
  .card { padding: var(--sp-3); background: var(--surface-panel); border: 1px solid var(--border-soft); border-radius: var(--r-md); }
  header, h3, .toggle, .actions, .meta, .chips, .queue-kind, .category {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }

  header { justify-content: space-between; }
  h3, p, dl, dd, ul { margin: 0; }
  h3 { color: var(--ink-hi); font-size: var(--fs-body); }
  .toggle, .queue-kind, .muted, dt { color: var(--ink-mid); font-size: var(--fs-caption); }
  .batch-bar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--sp-2); padding-bottom: var(--sp-2); border-bottom: 1px solid var(--border-hair); }
  .toggle input { margin: 0; accent-color: var(--accent-fill); }
  .stats { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-1); }
  .stats.mt-stats { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .stats div { padding: var(--sp-1) var(--sp-2); background: var(--surface-base); border-radius: var(--r-xs); }
  .stats dd { font-size: var(--fs-lead); font-weight: 600; }
  .pending { color: var(--st-pending); }
  .issue { color: var(--st-issue); }
  .approved { color: var(--st-approved); }
  .stats dd, .line, .badge { font-variant-numeric: tabular-nums; }
  .mode-tabs { overflow-x: auto; padding: var(--sp-1); margin: calc(-1 * var(--sp-1)); }

  .chip, .badge {
    padding: var(--sp-1) var(--sp-2);
    border: 1px solid var(--border-hair);
    border-radius: var(--r-pill);
    background: var(--surface-raised);
    font-size: var(--fs-caption);
  }

  .badge.issue { border-color: var(--st-issue-bd); background: var(--st-issue-bg); }
  .chip { color: var(--ink-mid); font-family: inherit; cursor: pointer; }
  .chip[aria-pressed="true"], .entry[aria-current="true"] {
    color: var(--ink-hi);
    background: var(--accent-soft);
    border-color: var(--accent-border);
  }

  .list { padding: 0; list-style: none; }
  .record, .entry {
    padding: var(--sp-2);
    border: 1px solid var(--border-hair);
    border-radius: var(--r-sm);
    background: var(--surface-base);
  }

  .entry { width: 100%; color: inherit; font: inherit; text-align: start; cursor: pointer; }
  .queue-entry { grid-template-columns: auto minmax(0, 1fr); align-items: center; }
  .queue-preview { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .line { color: var(--accent); font-size: var(--fs-caption); white-space: nowrap; }
  .line-link { padding: var(--sp-1); border: 0; border-radius: var(--r-xs); background: transparent; cursor: pointer; }
  .line-link:disabled { color: var(--ink-dim); cursor: default; }
  .entry:hover, .chip:hover, .line-link:hover:not(:disabled) { border-color: var(--accent-border); background: var(--accent-soft); }
  .diagnosis { color: var(--ink-hi); font-weight: 600; overflow-wrap: anywhere; }
  .original { color: var(--ink-orig); }
  .target { color: var(--ink-trans); }
  .snippet { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
  .comparison { display: grid; gap: var(--sp-2); }
  .comparison div { padding-inline-start: var(--sp-2); border-inline-start: 2px solid var(--border-soft); }
  .comparison dd { white-space: pre-wrap; overflow-wrap: anywhere; }
  .before { color: var(--diff-del); }
  .after { color: var(--diff-add); }

  select {
    min-width: 0;
    padding: var(--sp-1) var(--sp-2);
    border: 1px solid var(--border-soft);
    border-radius: var(--r-xs);
    background: var(--surface-base);
    color: var(--ink-hi);
    font: inherit;
  }
</style>
