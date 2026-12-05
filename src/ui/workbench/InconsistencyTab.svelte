<script>
  import { annotateInconsistencyGroups } from '../../core/inconsistency-decisions.js';
  import {
    deferInconsistencyGroup,
    getInconsistencyScopeKey,
    inconsistencyState,
    keepInconsistencyGroup,
    restoreInconsistencyGroup,
    setInconsistencyFilter,
    setInconsistencySpeakerFilter,
  } from '../../state/inconsistency.svelte.js';
  import { openWorkbenchTarget, previewUnifyInconsistency, runInconsistencyScan, workbenchState } from '../../state/workbench.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';

  let expanded = $state.raw(new Set());
  let picked = $state.raw(new Set());
  let scopeKey = $derived(getInconsistencyScopeKey());
  let currentScan = $derived(workbenchState.dupScopeKey === scopeKey);
  let decisionsLoaded = $derived(inconsistencyState.loadedKey === scopeKey);
  let review = $derived(annotateInconsistencyGroups(
    currentScan ? workbenchState.dupGroups : [],
    decisionsLoaded ? inconsistencyState.store : null,
    decisionsLoaded ? new Set(inconsistencyState.deferredOrigs) : null,
  ));
  let speakerOptions = $derived([
    ['all', '全部'],
    ['same-speaker', `同说话人优先 (${review.summary.sameSpeaker})`],
    ['cross-speaker', `跨说话人 (${review.summary.crossSpeaker})`],
  ]);
  let activeCount = $derived(review.summary.unreviewed + review.summary.recheck + review.summary.deferred);
  let statusOptions = $derived([
    ['active', `待处理 (${activeCount})`],
    ['recheck', `需复核 (${review.summary.recheck})`],
    ['kept', `已保留 (${review.summary.kept})`],
  ]);
  let groups = $derived(review.groups.filter((group) => {
    const { filter, speakerFilter, showKept } = inconsistencyState;
    if (speakerFilter !== 'all' && speakerFilter !== group.conflictKind) return false;
    if (filter === 'all') return true;
    if (filter === 'active') return showKept || group.decisionStatus !== 'kept';
    return filter === group.decisionStatus;
  }));

  $effect(() => {
    if (workbenchState.dupGroups && scopeKey) {
      expanded = new Set();
      picked = new Set();
    }
  });

  function toggled(set, item) {
    return new Set(set.has(item) ? [...set].filter((value) => value !== item) : [...set, item]);
  }

  async function keep(group) {
    if (await keepInconsistencyGroup(group)) {
      expanded = new Set([...expanded].filter((orig) => orig !== group.orig));
      const keptRefs = new Set(group.variants.flatMap(({ refs }) => refs));
      picked = new Set([...picked].filter((ref) => !keptRefs.has(ref)));
    }
  }
</script>

<section class="tab" aria-label="译法不一致">
  <header class="toolbar">
    <div class="controls">
      <Button size="sm" variant="primary" onclick={runInconsistencyScan} busy={workbenchState.dupScanning}>
        <Icon name="search" size={14} /> 扫描译法不一致
      </Button>
      <label class="option">
        <input type="checkbox" bind:checked={workbenchState.includeFolder} />
        包含项目目录未打开文件
      </label>
      <p class="status" role="status">
        {#if workbenchState.dupScanning}
          正在扫描…
        {:else if currentScan}
          已扫描 {workbenchState.dupScannedDocs} 份文档，发现 {review.summary.total} 组多译法
        {/if}
      </p>
    </div>
    <div class="controls">
      <div class="segmented" role="group" aria-label="说话人筛选">
        {#each speakerOptions as [value, label] (value)}
          <Button size="sm" variant="ghost" active={inconsistencyState.speakerFilter === value}
            ariaPressed={inconsistencyState.speakerFilter === value}
            onclick={() => setInconsistencySpeakerFilter(value)}>{label}</Button>
        {/each}
      </div>
      <div class="segmented" role="group" aria-label="审阅状态筛选">
        {#each statusOptions as [value, label] (value)}
          <Button size="sm" variant="ghost" active={inconsistencyState.filter === value}
            ariaPressed={inconsistencyState.filter === value}
            onclick={() => setInconsistencyFilter(value)}>{label}</Button>
        {/each}
      </div>
      {#if inconsistencyState.filter === 'active' && review.summary.kept}
        <label class="option">
          <input type="checkbox" bind:checked={inconsistencyState.showKept} /> 显示已保留
        </label>
      {/if}
    </div>
  </header>

  <div class="results" aria-busy={workbenchState.dupScanning}>
    {#each groups as group (group.orig)}
      {@const isKept = group.decisionStatus === 'kept'}
      {@const isExpanded = expanded.has(group.orig)}
      <article class="group">
        <header class="group-head">
          <strong lang="ja">{group.orig}</strong>
          <span>共 {group.totalCount} 次</span>
          <span class="badge" class:warning={group.hasSameSpeakerConflict}>
            {group.hasSameSpeakerConflict ? '同说话人异译' : '跨说话人差异'}
          </span>
          {#if group.decisionStatus === 'recheck'}
            <span class="badge warning">需复核</span>
            <span class="reason">{group.decisionReason}</span>
          {:else if group.decisionStatus === 'deferred'}
            <span class="badge">稍后判断</span>
          {:else if isKept}
            <span class="badge">已保留</span>
          {/if}
          <div class="group-actions">
            {#if isKept}
              <Button size="sm" variant="ghost" ariaExpanded={isExpanded}
                onclick={() => expanded = toggled(expanded, group.orig)}>{isExpanded ? '收起' : '展开查看'}</Button>
            {:else}
              <Button size="sm" variant="ghost" disabled={workbenchState.dupScanning}
                onclick={() => keep(group)}>保留此差异</Button>
            {/if}
            {#if group.decision}
              <Button size="sm" variant="ghost" disabled={workbenchState.dupScanning}
                onclick={() => restoreInconsistencyGroup(group.orig)}>取消保留</Button>
            {:else if group.decisionStatus === 'deferred'}
              <Button size="sm" variant="ghost" onclick={() => restoreInconsistencyGroup(group.orig)}>继续判断</Button>
            {:else}
              <Button size="sm" variant="ghost" disabled={!decisionsLoaded || workbenchState.dupScanning}
                onclick={() => deferInconsistencyGroup(group)}>稍后判断</Button>
            {/if}
          </div>
        </header>
        {#if !isKept || isExpanded}
          {@const selected = group.variants.flatMap(({ refs }) => refs.filter((ref) => picked.has(ref)))}
          <ul>
            {#each group.variants as variant (variant.trans)}
              {@const allInTarget = selected.length > 0 && selected.every((ref) => variant.refs.includes(ref))}
              <li class="variant">
                <div class="variant-text">
                  <span>{variant.trans}</span>
                  <small>{variant.count} 次</small>
                  <Button size="sm" variant="ghost" disabled={allInTarget || workbenchState.dupScanning || workbenchState.diffPreviewing || workbenchState.diffCommitting}
                    onclick={() => previewUnifyInconsistency(group, variant.trans, {
                      selectedRefs: selected.length ? selected : undefined,
                    })}>{selected.length ? '统一选中位置' : '统一为此译法'}</Button>
                </div>
                <ul class="refs">
                  {#each variant.refs as ref (ref)}
                    <li class="ref">
                      <input type="checkbox" checked={picked.has(ref)}
                        aria-label={`选择 ${ref.relPath} 第 ${ref.rowIndex + 1} 行`}
                        onchange={() => picked = toggled(picked, ref)} />
                      <span class="badge" title={ref.rawSpeaker || undefined}>{ref.speaker || '旁白'}</span>
                      <button type="button" class="chip" title={ref.path ?? ref.relPath} onclick={() => openWorkbenchTarget(ref)}>
                        <Icon name="file-text" size={14} />
                        <span class="filename">{ref.relPath}</span>
                        <span class="line">#{ref.rowIndex + 1}</span>
                      </button>
                      <div class="context">
                        {#if ref.prevOrig}<span title={ref.prevOrig}>↑ {ref.prevOrig}</span>{/if}
                        {#if ref.nextOrig}<span title={ref.nextOrig}>↓ {ref.nextOrig}</span>{/if}
                      </div>
                    </li>
                  {/each}
                </ul>
              </li>
            {/each}
          </ul>
        {/if}
      </article>
    {:else}
      {#if !workbenchState.dupScanning}
        <p class="empty">{currentScan ? '当前筛选下没有译法差异。' : '扫描脚本以审阅译法差异。'}</p>
      {/if}
    {/each}
  </div>
</section>

<style>
  .tab { display: flex; flex-direction: column; height: 100%; min-height: 0; min-width: 0; color: var(--ink-hi); font-size: var(--fs-caption); }
  .toolbar { display: grid; gap: var(--sp-1); padding-bottom: var(--sp-2); }
  .controls, .group-head, .group-actions, .variant-text { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
  .option { display: inline-flex; align-items: center; gap: var(--sp-1); color: var(--ink-mid); cursor: pointer; }
  input { margin: 0; accent-color: var(--accent); }
  .status, .empty { margin: 0; color: var(--ink-mid); }
  .segmented { display: inline-flex; flex-wrap: wrap; padding: 1px; border: 1px solid var(--border-soft); border-radius: var(--r-sm); background: var(--surface-base); }
  .results { flex: 1; min-height: 0; overflow: auto; }
  .group { border: 1px solid var(--border-soft); border-radius: var(--r-sm); }
  .group + .group { margin-top: var(--sp-2); }
  .group-head { padding: var(--sp-1) var(--sp-2); background: var(--surface-raised); border-radius: inherit; color: var(--ink-mid); }
  .group-head strong { color: var(--ink-orig); font: 600 var(--fs-body) var(--font-orig); overflow-wrap: anywhere; white-space: pre-wrap; }
  .group-actions { margin-inline-start: auto; gap: var(--sp-1); }
  .badge { padding: 1px var(--sp-1); border: 1px solid var(--border-soft); border-radius: var(--r-sm); background: var(--surface-base); color: var(--ink-mid); overflow-wrap: anywhere; }
  .badge.warning { border-color: var(--st-pending-bd); background: var(--st-pending-bg); color: var(--st-pending); }
  .reason { color: var(--ink-mid); }
  ul { list-style: none; margin: 0; padding: 0; }
  .variant { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); align-items: start; gap: var(--sp-2); padding: var(--sp-1) var(--sp-2); border-top: 1px solid var(--border-hair); }
  .variant-text { color: var(--ink-trans); font-family: var(--font-trans); white-space: pre-wrap; overflow-wrap: anywhere; }
  small { color: var(--ink-dim); font-size: var(--fs-caption); white-space: nowrap; }
  .refs { display: grid; gap: var(--sp-1); min-width: 0; }
  .ref { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-1); min-width: 0; }
  .chip { display: inline-flex; align-items: center; gap: var(--sp-1); min-width: 0; max-width: 100%; min-height: var(--sp-6); padding: 0 var(--sp-1); border: 1px solid var(--border-soft); border-radius: var(--r-sm); background: var(--surface-base); color: var(--ink-mid); font: inherit; cursor: pointer; }
  .chip:hover { border-color: var(--accent-border); background: var(--accent-soft); color: var(--ink-hi); }
  .filename { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .line { flex: none; color: var(--accent); font-family: var(--font-mono); }
  .context { display: flex; flex: 1 1 13rem; flex-wrap: wrap; gap: 0 var(--sp-2); min-width: 0; color: var(--ink-dim); overflow-wrap: anywhere; }
  .empty { padding: var(--sp-2); }
  @media (max-width: 640px) {
    .variant { grid-template-columns: minmax(0, 1fr); }
  }
</style>
