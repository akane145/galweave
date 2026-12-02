<script>
  import { untrack } from 'svelte';
  import { countStates } from '../../core/filestats.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import { refreshStatsDashboard, statsState } from '../../state/stats.svelte.js';
  import { workspace } from '../../state/workspace.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Dialog from '../primitives/Dialog.svelte';

  const sources = [
    { key: 'human', label: '人工', color: 'var(--accent)' },
    { key: 'mt', label: '机翻', color: 'var(--st-pending)' },
    { key: 'tm', label: '翻译记忆', color: 'var(--st-approved)' },
  ];
  const proofStatuses = [
    { key: 'approved', label: '已通过', color: 'var(--st-approved)' },
    { key: 'pending', label: '待校对', color: 'var(--st-pending)' },
    { key: 'issue', label: '有问题', color: 'var(--st-issue)' },
    { key: 'todo', label: '未译', color: 'var(--st-todo)' },
  ];
  const number = new Intl.NumberFormat('zh-CN');
  const project = $derived(statsState.projectSummary);
  const doc = $derived(statsState.docSummary);
  const chart = $derived(doc?.chart ?? []);
  const peak = $derived(Math.max(1, ...chart.map((day) => day.delta)));
  const proof = $derived.by(() => {
    if (!workspace.statsOpen) return { approved: 0, pending: 0, issue: 0, todo: 0 };
    void documentsStore.contentVersion;
    const counts = { approved: 0, pending: 0, issue: 0, todo: 0 };
    for (const item of documentsStore.list) {
      const rows = item.paras ?? [];
      const translated = countStates(rows.filter((row) => row?.done));
      counts.approved += translated.approved;
      counts.pending += translated.pending;
      counts.issue += translated.issue;
      counts.todo += rows.length - translated.total;
    }
    return counts;
  });

  $effect(() => {
    if (workspace.statsOpen) untrack(() => { void refreshStatsDashboard(); });
  });

  function percent(count, total) {
    return total ? Math.round(count / total * 1000) / 10 : 0;
  }

  function activate(id) {
    if (documentsStore.activate(id)) workspace.statsOpen = false;
  }
</script>

<Dialog open={workspace.statsOpen} title="翻译进度与统计仪表盘" width={720} onclose={() => (workspace.statsOpen = false)}>
  {#if statsState.loading}
    <p class="muted" role="status">正在汇总翻译进度…</p>
  {:else}
    <div class="dashboard">
      <dl class="kpis" aria-label="进度概览">
        <div>
          <dt>完成率（已打开会话汇总）</dt>
          <dd><strong>{percent(project.doneRows, project.totalRows)}%</strong> 已开文档</dd>
          <dd class="muted">{number.format(project.doneRows)} / {number.format(project.totalRows)} 行</dd>
          <dd class="muted">
            {#if doc}
              当前 {doc.percent}% · {number.format(doc.done)} / {number.format(doc.total)} 行
            {:else}
              当前无文档
            {/if}
          </dd>
        </div>
        <div>
          <dt>已打开会话总字数</dt>
          <dd><strong>{number.format(project.origChars)}</strong> 日文字符</dd>
          <dd class="muted">{number.format(project.transChars)} 中文译文字数</dd>
        </div>
        <div>
          <dt>当前文档日均速度</dt>
          <dd><strong>{doc?.hasSpeed ? number.format(doc.speedPerDay) : '—'}</strong> 行 / 天</dd>
          <dd class="muted">预计完成 · {statsState.etaLabel}</dd>
        </div>
        <div>
          <dt>已打开会话来源占比</dt>
          <dd>人工 <strong class="ratio">{project.humanRatio}%</strong></dd>
          <dd>机翻 <strong class="ratio">{project.mtRatio}%</strong></dd>
          <dd>翻译记忆 <strong class="ratio">{project.tmRatio}%</strong></dd>
        </div>
      </dl>

      <div class="distributions">
        {@render distribution('译文来源', sources, project.bySrc, project.doneRows)}
        {@render distribution('校对状态', proofStatuses, proof, project.totalRows)}
      </div>

      <section aria-label="最近每日进度">
        <h3>最近每日进度</h3>
        {#if chart.length}
          <div class="scroll">
            <ol class="chart" aria-label="各记录日新增已译行数">
              {#each chart as day (day.date)}
                <li>
                  <span>{number.format(day.delta)} 行</span>
                  <div class="bar-track" aria-hidden="true">
                    <div class="bar" style:block-size={`${day.delta / peak * 100}%`}></div>
                  </div>
                  <time datetime={day.date}>{day.label}</time>
                </li>
              {/each}
            </ol>
          </div>
        {:else}
          <p class="muted">当前文档暂无每日进度记录。</p>
        {/if}
      </section>

      <section aria-label="已打开文档">
        <h3>已打开文档</h3>
        {#if project.perDoc.length}
          <div class="scroll">
            <table>
              <thead>
                <tr><th scope="col">文件名</th><th scope="col">进度</th><th scope="col">已译 / 总行</th><th scope="col">人工 / 机翻 / 翻译记忆</th></tr>
              </thead>
              <tbody>
                {#each project.perDoc as item (item.id)}
                  <tr class:current={item.id === documentsStore.activeId}>
                    <th scope="row">
                      <Button variant="ghost" size="sm" ariaLabel={'激活文档 ' + item.name} onclick={() => activate(item.id)}>{item.name}</Button>
                    </th>
                    <td>{percent(item.done, item.total)}%</td>
                    <td>{number.format(item.done)} / {number.format(item.total)}</td>
                    <td>{sources.map(({ key }) => percent(item.bySrc[key], item.done) + '%').join(' / ')}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {:else}
          <p class="muted">暂无已打开的文档。</p>
        {/if}
      </section>
    </div>
  {/if}
</Dialog>

{#snippet distribution(title, statuses, counts, total)}
  <section aria-label={title}>
    <h3>{title}</h3>
    <div class="stack" aria-hidden="true">
      {#each statuses as status (status.key)}
        {#if counts[status.key]}
          <span style:flex-grow={counts[status.key]} style:background={status.color}></span>
        {/if}
      {/each}
    </div>
    <ul class="legend" aria-label={title + '明细'}>
      {#each statuses as status (status.key)}
        <li><span aria-hidden="true" style:background={status.color}></span>{status.label} {percent(counts[status.key], total)}%</li>
      {/each}
    </ul>
  </section>
{/snippet}

<style>
  .dashboard { display: grid; gap: var(--sp-5); }
  .kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--sp-2); margin: 0; }
  .kpis > div {
    padding: var(--sp-3);
    border: 1px solid var(--border-soft);
    border-radius: var(--r-md);
    background: var(--surface-panel);
    overflow-wrap: anywhere;
  }
  dt, dd, .muted, .legend, .chart, table { font-size: var(--fs-caption); }
  dt, .muted, time { color: var(--ink-mid); }
  dd { margin: var(--sp-1) 0 0; }
  dd strong { color: var(--ink-hi); font-size: var(--fs-h2); }
  dd strong.ratio { font-size: var(--fs-body); }
  dd, .chart, table { font-variant-numeric: tabular-nums; }
  .distributions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-4); }
  h3 { margin: 0 0 var(--sp-2); font-size: var(--fs-body); color: var(--ink-hi); }
  p { margin: 0; }
  .stack { display: flex; height: var(--sp-2); overflow: hidden; border-radius: var(--r-pill); background: var(--surface-raised); }
  .stack span { flex-basis: 0; }
  .legend, .chart { list-style: none; padding: 0; }
  .legend { display: flex; flex-wrap: wrap; gap: var(--sp-1) var(--sp-3); margin: var(--sp-2) 0 0; }
  .legend li { display: flex; align-items: center; gap: var(--sp-1); }
  .legend li span { width: var(--sp-2); height: var(--sp-2); border-radius: var(--r-xs); }
  .scroll { overflow-x: auto; }
  .chart { display: flex; gap: var(--sp-2); width: max-content; min-width: 100%; margin: 0; }
  .chart li {
    display: grid;
    flex: 1 0 3em;
    gap: var(--sp-1);
    justify-items: center;
    white-space: nowrap;
  }
  .bar-track {
    display: flex;
    align-items: flex-end;
    justify-content: center;
    width: 100%;
    height: 80px;
    border-bottom: 1px solid var(--border-soft);
  }
  .bar { width: min(60%, 32px); border-radius: var(--r-xs) var(--r-xs) 0 0; background: var(--accent); }
  table { width: 100%; border-collapse: collapse; white-space: nowrap; }
  th, td { padding: var(--sp-2); text-align: start; border-bottom: 1px solid var(--border-hair); }
  tbody th { padding: var(--sp-1); }
  tr.current { background: var(--accent-soft); }
  @media (max-width: 650px) { .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  @media (max-width: 450px) { .distributions { grid-template-columns: 1fr; } }
</style>
