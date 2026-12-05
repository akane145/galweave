<script>
  import { onMount } from 'svelte';
  import { summarizeDeliveryChecklist } from '../../core/delivery-checklist.js';
  import { EXPORT_FORMATS } from '../../core/exporter.js';
  import { platform } from '../../platform/adapter.js';
  import {
    deliveryState,
    getDeliveryDirectoryItems,
    getFilteredDeliveryItems,
    jumpToChecklistIssue,
    refreshDeliveryChecklist,
    runChecklistExport,
  } from '../../state/delivery.svelte.js';
  import { listProjectSubDirs } from '../../state/project.svelte.js';
  import { settingsStore } from '../../state/settings.svelte.js';
  import { closeDeliveryChecklist } from '../../state/workspace.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';

  const filters = [
    { id: 'all', label: '全部' },
    { id: 'blocked', label: '未就绪' },
    { id: 'ready', label: '可交付' },
  ];
  const issues = [
    { kind: 'untranslated', count: 'untranslated', row: 'firstUntranslatedRow', label: '未译行' },
    { kind: 'control', count: 'controlIssues', row: 'firstControlRow', label: '控制符异常' },
    { kind: 'annotation', count: 'unresolvedAnnotations', row: 'firstAnnotationRow', label: '未解批注' },
  ];
  const writebackLabels = { dirty: '未保存', autosave: '有未写回自动保存', '': '已同步' };
  const isDesktop = platform.isDesktop();
  const dirs = $derived(listProjectSubDirs());
  const items = $derived(getFilteredDeliveryItems());
  const summary = $derived(summarizeDeliveryChecklist(getDeliveryDirectoryItems()));
  const report = $derived(deliveryState.lastExportReport);
  const metrics = $derived([
    { label: '总脚本数', value: summary.totalFiles },
    { label: '已就绪', value: summary.readyFiles, tone: 'ready' },
    { label: '仍有阻断项', value: summary.blockedFiles, tone: 'blocked' },
    { label: '总未译行', value: summary.untranslatedRows },
    { label: '控制符异常', value: summary.controlIssues },
    { label: '未解批注', value: summary.unresolvedAnnotations },
    { label: '未写回稿', value: summary.unsavedFiles },
  ]);
  let heading;

  onMount(() => {
    heading?.focus({ preventScroll: true });
  });
</script>

<section class="delivery" aria-labelledby="delivery-heading">
  <header class="heading">
    <h1 id="delivery-heading" bind:this={heading} tabindex="-1">项目交付清单</h1>
    <Button variant="ghost" onclick={() => closeDeliveryChecklist({ restoreMode: true })}>返回台本编辑</Button>
  </header>

  <div class="toolbar">
    <label class="select-label">
      <span>范围</span>
      <select bind:value={deliveryState.subDir}>
        <option value="">全部项目</option>
        {#each dirs as dir (dir)}
          <option value={dir === 'all' ? 'all/' : dir}>{dir}</option>
        {/each}
      </select>
    </label>
    <div class="segments" role="group" aria-label="交付状态筛选">
      {#each filters as filter (filter.id)}
        <Button size="sm" variant="ghost" active={deliveryState.filter === filter.id}
          ariaPressed={deliveryState.filter === filter.id} onclick={() => (deliveryState.filter = filter.id)}>
          {filter.label}
        </Button>
      {/each}
    </div>
    <label class="select-label">
      <input type="checkbox" checked={settingsStore.current.deliveryAutoModeLanding}
        onchange={(event) => settingsStore.setImmediate({ deliveryAutoModeLanding: event.currentTarget.checked })} />
      跳转时自动切换工作模式
    </label>
    <div class="scan-actions">
      <span class="muted tabular" role="status">
        {#if deliveryState.scanning}
          正在扫描{deliveryState.scanTotal ? ` ${deliveryState.scanDone} / ${deliveryState.scanTotal}` : '…'}
        {/if}
      </span>
      <Button size="sm" busy={deliveryState.scanning} disabled={deliveryState.exporting} onclick={refreshDeliveryChecklist}>
        重新扫描
      </Button>
    </div>
  </div>

  <dl class="metrics" aria-label="当前目录交付概览">
    {#each metrics as metric (metric.label)}
      <div>
        <dt>{metric.label}</dt>
        <dd class="tabular" class:ready={metric.tone === 'ready'} class:blocked={metric.tone === 'blocked' && metric.value > 0}>
          {metric.value}
        </dd>
      </div>
    {/each}
  </dl>

  <!-- svelte-ignore a11y_no_noninteractive_tabindex (键盘用户可以聚焦并滚动表格) -->
  <div class="table-frame" role="region" aria-label="交付清单表格" tabindex="0" aria-busy={deliveryState.scanning}>
    <table aria-label="脚本交付状态">
      <thead>
        <tr>
          <th scope="col">相对路径</th>
          {#each issues as issue (issue.kind)}
            <th scope="col" class="number">{issue.label}</th>
          {/each}
          <th scope="col">写回状态</th>
          <th scope="col">编码与可导出状态</th>
        </tr>
      </thead>
      <tbody>
        {#each items as item (item.key)}
          <tr>
            <th scope="row" class="path-cell">
              <span class="path">{item.relPath}</span>
              <span class="detail">{item.isOpen ? '已打开' : '未打开'}</span>
            </th>
            {#each issues as issue (issue.kind)}
              <td class="number tabular">
                {#if item[issue.count] > 0}
                  <button type="button" class="issue-count" onclick={() => jumpToChecklistIssue(item, issue.kind)}
                    aria-label={`${item.relPath}，${issue.label} ${item[issue.count]}，跳到第 ${item[issue.row] + 1} 行`}>
                    {item[issue.count]}
                  </button>
                {:else}
                  <span class="muted">0</span>
                {/if}
              </td>
            {/each}
            <td class:blocked={item.unsaved}>{writebackLabels[item.unsavedKind]}</td>
            <td>
              {#if !item.canExportOriginal}
                <span class="blocked">跳过原格式 · {item.blockReason}</span>
              {:else if item.ready}
                <span class="ready">原格式可交付</span>
              {:else}
                <span>可导出原格式副本</span>
              {/if}
              {#each item.codecIssues as issue (`${issue.id}:${issue.line}`)}
                <span class="detail blocked">第 {issue.line} 行 · {issue.id} · 只读 · {issue.reasons.join('、')}</span>
              {/each}
              {#if item.encodingWarning}
                <span class="detail blocked">{item.encodingWarning}</span>
              {/if}
              {#if item.overflowIssues || item.kanaIssues}
                <div class="detail">
                  {#if item.overflowIssues}
                    <button type="button" class="issue-count" onclick={() => jumpToChecklistIssue(item, 'overflow')}
                      aria-label={`${item.relPath}，超限 ${item.overflowIssues}，跳到第 ${item.firstOverflowRow + 1} 行`}>
                      超限 {item.overflowIssues}
                    </button>
                  {/if}
                  {#if item.kanaIssues}
                    <button type="button" class="issue-count" onclick={() => jumpToChecklistIssue(item, 'kana')}
                      aria-label={`${item.relPath}，假名残留 ${item.kanaIssues}，跳到第 ${item.firstKanaRow + 1} 行`}>
                      假名残留 {item.kanaIssues}
                    </button>
                  {/if}
                </div>
              {/if}
            </td>
          </tr>
        {:else}
          <tr>
            <td colspan="6" class="empty">
              {#if deliveryState.scanning}正在读取脚本与校对进度…
              {:else if summary.totalFiles}当前筛选没有匹配的脚本。
              {:else}当前范围没有可检查的脚本。{/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>

  <div class="export-bar">
    <label class="select-label">
      <span>导出格式</span>
      <select bind:value={deliveryState.exportFormat} disabled={deliveryState.exporting}>
        {#each EXPORT_FORMATS as format (format.id)}
          <option value={format.id}>{format.label}</option>
        {/each}
      </select>
    </label>
    <span class="muted tabular">当前范围 {items.length} 份</span>
    <Button variant="primary" busy={deliveryState.exporting} disabled={deliveryState.scanning || !items.length}
      onclick={() => runChecklistExport()}>
      <Icon name="download" size={14} />
      {isDesktop ? '保留目录层级批量导出（桌面）' : '批量导出'}
    </Button>
  </div>

  {#if report}
    <section class="report" aria-labelledby="export-report-heading">
      <h2 id="export-report-heading">导出结果</h2>
      <p role="status" class="tabular">
        {report.browserNote ? '已发起下载' : '已导出'} {report.exported.length} 份 · 已跳过 {report.skipped.length} 份 · 失败 {report.failed.length} 份
      </p>
      {#if report.dirPath}<p class="muted">{report.dirPath}</p>{/if}
      {#if report.browserNote}<p class="muted">{report.browserNote}</p>{/if}
      <ul>
        {#each report.exported as file (file)}
          <li><span class="ready">{report.browserNote ? '已发起下载' : '已导出'}</span> {file.relPath} → {file.outRelPath}</li>
        {/each}
        {#each report.skipped as file (file)}
          <li><span class="blocked">已跳过</span> {file.relPath} · {file.reason}</li>
        {/each}
        {#each report.failed as file (file)}
          <li><span class="blocked">失败</span> {file.relPath} · {file.reason}</li>
        {/each}
      </ul>
    </section>
  {/if}
</section>

<style>
  .delivery {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: clamp(16px, 3vw, 40px);
    display: flex;
    flex-direction: column;
    gap: 16px;
    background: var(--surface-base);
    color: var(--ink);
  }

  .heading, .toolbar, .scan-actions, .export-bar, .select-label {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
  }

  .heading { justify-content: space-between; }
  h1 { margin: 0; font-size: 1.5rem; font-weight: 650; color: var(--ink-hi); }
  .scan-actions, .export-bar :global(.gw-btn) { margin-inline-start: auto; }
  .muted, .detail, .select-label { color: var(--ink-mid); }

  select {
    max-width: 100%;
    min-height: 32px;
    padding: 4px 8px;
    color: var(--ink-hi);
    background: var(--surface-panel);
    border: 1px solid var(--border-strong);
    border-radius: var(--r-sm);
    font: inherit;
  }

  .segments {
    display: inline-flex;
    gap: 2px;
    padding: 2px;
    background: var(--surface-panel);
    border: 1px solid var(--border-soft);
    border-radius: var(--r-sm);
  }

  .metrics {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(104px, 1fr));
    gap: 1px;
    margin: 0;
    overflow: hidden;
    border: 1px solid var(--border-soft);
    border-radius: var(--r-md);
    background: var(--border-soft);
    flex-shrink: 0;
  }

  .metrics div { background: var(--surface-panel); padding: 12px 14px; }
  dt { color: var(--ink-mid); font-size: var(--fs-caption); }
  dd { margin: 3px 0 0; color: var(--ink-hi); font-size: 1.4rem; font-weight: 620; }
  .ready { color: var(--st-approved); }
  .blocked { color: var(--st-issue); }

  .table-frame {
    flex: 1 1 auto;
    min-height: 130px;
    overflow: auto;
    border: 1px solid var(--border-soft);
    border-radius: var(--r-md);
    background: var(--surface-panel);
  }

  table { width: 100%; min-width: 720px; border-collapse: collapse; }
  th, td { text-align: start; padding: 10px 12px; vertical-align: top; }
  thead { position: sticky; top: 0; z-index: 1; background: var(--surface-raised); color: var(--ink-hi); }
  thead th { font-weight: 600; }
  tbody tr + tr { border-top: 1px solid var(--border-hair); }
  tbody tr:hover { background: var(--ov-hover); }
  .number { width: 92px; text-align: end; white-space: nowrap; }
  .path-cell { width: 27%; font-weight: 500; color: var(--ink-hi); }
  .path, .report { overflow-wrap: anywhere; }
  .detail { display: block; margin-top: 3px; font-size: var(--fs-caption); }
  .detail .issue-count + .issue-count { margin-inline-start: 6px; }
  .detail.blocked { color: var(--st-issue); }

  .issue-count {
    min-width: 28px;
    min-height: 24px;
    margin-block: -3px;
    color: var(--accent);
    background: var(--accent-soft);
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    font: inherit;
    cursor: pointer;
  }

  .issue-count:hover { border-color: var(--accent-border); }
  .empty { text-align: center; padding: 26px 12px; color: var(--ink-mid); }
  .export-bar { flex-shrink: 0; padding-block: 4px; }

  .report {
    flex-shrink: 0;
    max-height: 28vh;
    overflow: auto;
    padding: 16px;
    background: var(--surface-panel);
    border: 1px solid var(--border-soft);
    border-radius: var(--r-md);
  }

  .report h2 { color: var(--ink-hi); font-size: 1rem; margin: 0 0 8px; }
  .report p { margin: 4px 0; }
  .report ul { padding-inline-start: 20px; margin: 8px 0 0; }
</style>
