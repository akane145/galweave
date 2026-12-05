<script>
  import { recordPackGlossaryItems, resolveRecordPackRowCommit } from '../../core/diff-review.js';
  import {
    bulkRecordPackRowChoices, clearDiffReview, commitDiffReview, openWorkbenchTarget, selectAllDiffRows,
    setDiffScope, setRecordPackRowChoice, toggleDiffFileRow, toggleDiffGlossaryPick, workbenchState,
  } from '../../state/workbench.svelte.js';
  import Button from '../primitives/Button.svelte';

  const labels = {
    replace: '替换预览',
    inconsistency: '同句统一',
    'glossary-migration': '术语迁移',
    'record-pack': '记录包合并',
  };
  const choices = [
    { id: 'keep-local', label: '保留本机' },
    { id: 'take-pack', label: '采用记录包' },
    { id: 'annotations-only', label: '仅合批注' },
  ];
  const glossaryLabels = { names: '人名', terms: '术语', personas: '人设' };
  const statusLabels = { issue: '有问题', approved: '已定稿' };
  const plan = $derived(workbenchState.diffReview);
  const isPack = $derived(plan?.kind === 'record-pack');
  const busy = $derived(workbenchState.diffCommitting || workbenchState.diffPreviewing);
  const glossary = $derived(isPack ? recordPackGlossaryItems(plan.glossaryDelta) : []);
  const pickedCount = $derived(isPack
    ? plan.files[0].rows.filter((row) => {
      const { applyText, applyAnno } = resolveRecordPackRowCommit(row, workbenchState.diffRowChoices[row.i]);
      return applyText || applyAnno;
    }).length
    : Object.values(workbenchState.diffPicked).reduce((sum, rows) => sum + rows.length, 0));
  const total = $derived(isPack ? plan.files[0].rows.length : plan?.totals.totalRows || 0);
</script>

{#snippet diff(before, after, label)}
  <div class="diff" aria-label={label} role="group">
    <del aria-label="改前">{before || '（空）'}</del>
    <span aria-hidden="true">→</span>
    <ins aria-label="改后">{after || '（空）'}</ins>
  </div>
{/snippet}

<div class="review" aria-busy={busy}>
  <header class="toolbar">
    {#if plan}
      <span class="badge kind">{labels[plan.kind]}</span>
      <strong>{plan.title}</strong>
      {#if plan.subtitle}<span>{plan.subtitle}</span>{/if}
    {/if}
    {#if !plan || plan.kind === 'replace' || plan.kind === 'glossary-migration'}
      <label class="scope">范围
        <select value={workbenchState.diffScope} disabled={busy} onchange={(event) => setDiffScope(event.currentTarget.value)}>
          <option value="active">当前文档</option>
          <option value="open">已打开文档</option>
          <option value="project">项目脚本</option>
        </select>
      </label>
    {/if}
    {#if plan}
      <span class="counts" role="status">已选 {pickedCount} / {total} 行{plan.totals?.skippedFiles ? ` · 跳过 ${plan.totals.skippedFiles} 份` : ''}</span>
      <Button size="sm" variant="ghost" disabled={busy} onclick={clearDiffReview}>清除预览</Button>
      <Button size="sm" variant="primary" disabled={busy || !(pickedCount || (isPack && workbenchState.diffGlossaryPicks.length))}
        onclick={commitDiffReview}>
        {isPack ? '合并所选项到原稿' : '应用所选改动（支持单次撤销）'}
      </Button>
    {/if}
  </header>

  {#if workbenchState.diffPreviewing}
    <p role="status">正在生成差异预览…</p>
  {:else if plan}
    <div class="toolbar">
      {#if isPack && total}
        <Button size="sm" disabled={busy} onclick={() => bulkRecordPackRowChoices('auto')}>仅单边改自动采用</Button>
        <Button size="sm" disabled={busy} onclick={() => bulkRecordPackRowChoices('take-pack')}>全部采用</Button>
        <Button size="sm" disabled={busy} onclick={() => bulkRecordPackRowChoices('keep-local')}>全部保留</Button>
      {:else if total}
        <Button size="sm" disabled={busy || pickedCount === total} onclick={() => selectAllDiffRows(true)}>全选</Button>
        <Button size="sm" disabled={busy || !pickedCount} onclick={() => selectAllDiffRows(false)}>全不选</Button>
      {/if}
    </div>
    <div class="results">
      {#if glossary.length}
        <details>
          <summary>顺带合并新增术语 / 人设 ({glossary.length})</summary>
          <ul class="glossary">
            {#each glossary as entry (entry.key)}
              <li>
                <label>
                  <input type="checkbox" disabled={busy} checked={workbenchState.diffGlossaryPicks.includes(entry.key)}
                    onchange={() => toggleDiffGlossaryPick(entry.key)} />
                  <span class="badge">{glossaryLabels[entry.kind]}</span>
                  {entry.src ?? entry.speaker}
                  {#if entry.dst} → {entry.dst}{/if}
                </label>
                {#if entry.fields}
                  <p class="persona">{Object.values(entry.fields).filter(Boolean).join(' · ')}</p>
                {/if}
              </li>
            {/each}
          </ul>
        </details>
      {/if}
      {#if !total && !glossary.length}<p>没有可应用的差异。</p>{/if}
      {#each plan.files as file (file.fileKey)}
        {#if file.rows.length || file.skipped}
          <section class="file" aria-label={file.relPath || file.name}>
            <header class="file-head">
              <strong>{file.relPath || file.name}</strong>
              <span class="badge">{file.isOpen ? '已打开' : '未打开'}</span>
              {#if file.skipped}<span class="badge warning" title={file.skipReason}>锁定写回已跳过</span>{/if}
            </header>
            <ul>
              {#each file.rows as row (row.i)}
                <li class="row">
                  <div class="row-meta">
                    {#if !isPack}
                      <input type="checkbox" aria-label={`选择 ${file.relPath || file.name} 第 ${row.i + 1} 行`}
                        disabled={busy || file.skipped} checked={workbenchState.diffPicked[file.fileKey]?.includes(row.i)}
                        onchange={() => toggleDiffFileRow(file.fileKey, row.i)} />
                    {/if}
                    <button type="button" class="line" disabled={busy}
                      aria-label={`跳到 ${file.relPath || file.name} 第 ${row.i + 1} 行`}
                      onclick={() => openWorkbenchTarget({ ...file, tabKey: file.docId, rowIndex: row.i })}>#{row.i + 1}</button>
                    {#if row.speaker}<span class="badge">{row.speaker}</span>{/if}
                    {#if row.approved || row.targetApproved}<span class="badge warning">已定稿</span>{/if}
                    {#if row.conflictKind === 'both-changed'}<span class="badge warning">双边冲突</span>{/if}
                    {#if row.localOnly}<span class="badge">本机有单边修改</span>{/if}
                    <span class="original" lang="ja">{row.orig}</span>
                  </div>
                  {#if isPack}
                    {#if row.beforeTrans !== row.afterTrans}{@render diff(row.beforeTrans, row.afterTrans, '译文差异')}{/if}
                    {#if row.beforeName !== row.afterName}{@render diff(row.beforeName, row.afterName, '译名差异')}{/if}
                    {#if row.hasAnnoDiff}
                      <details>
                        <summary>新增 {row.newAnnos.length} 条批注{row.status ? ` · 状态改为${statusLabels[row.status] || row.status}` : ''}</summary>
                        {#each row.newAnnos as anno (anno.id)}<p class="original">{anno.text}</p>{/each}
                      </details>
                    {/if}
                    <fieldset class="choices" disabled={busy}>
                      <legend class="sr-only">第 {row.i + 1} 行合并方式</legend>
                      {#each choices as choice (choice.id)}
                        <label>
                          <input type="radio" name={`record-${plan.targetDocId}-${row.i}`} value={choice.id}
                            disabled={choice.id === 'annotations-only' && !row.hasAnnoDiff}
                            checked={workbenchState.diffRowChoices[row.i] === choice.id}
                            onchange={() => setRecordPackRowChoice(row.i, choice.id)} />
                          <span>{choice.label}</span>
                        </label>
                      {/each}
                    </fieldset>
                  {:else}
                    {@render diff(row.before, row.after, file.field === 'nameTr' ? '译名差异' : '译文差异')}
                  {/if}
                </li>
              {/each}
            </ul>
          </section>
        {/if}
      {/each}
    </div>
  {/if}
</div>

<style>
  .review { display: flex; flex: 1; flex-direction: column; min-height: 0; }
  .toolbar, .file-head, .row-meta, .scope, .choices { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2); }
  .toolbar { padding-bottom: var(--sp-2); }
  .counts { margin-inline-start: auto; color: var(--ink-mid); }
  .scope select { color: var(--ink-hi); background: var(--surface-base); border: 1px solid var(--border-soft); border-radius: var(--r-sm); padding: var(--sp-1); font: inherit; }
  .badge { padding: 2px var(--sp-1); border-radius: var(--r-xs); background: var(--surface-raised); color: var(--ink-mid); }
  .badge.kind { background: var(--accent-soft); color: var(--accent); }
  .badge.warning { color: var(--st-pending); }
  .results { flex: 1; min-height: 0; overflow: auto; border-top: 1px solid var(--border-hair); }
  .file-head { padding: var(--sp-2); background: var(--surface-raised); overflow-wrap: anywhere; }
  ul { list-style: none; margin: 0; padding: 0; }
  .row, .glossary li { padding: var(--sp-2); border-bottom: 1px solid var(--border-hair); }
  .row { display: grid; gap: var(--sp-1); }
  .line { border: 0; background: transparent; color: var(--accent); font: inherit; cursor: pointer; }
  .original, .diff, .persona { overflow-wrap: anywhere; white-space: pre-wrap; }
  .original { color: var(--ink-orig); }
  .diff { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: start; gap: var(--sp-2); }
  del, ins { padding: var(--sp-1) var(--sp-2); border-radius: var(--r-xs); }
  del { background: var(--st-issue-bg); }
  ins { background: var(--accent-soft); text-decoration: none; }
  details { padding: var(--sp-1) var(--sp-2); }
  summary { cursor: pointer; }
  p { margin: var(--sp-2); color: var(--ink-mid); }
  input { accent-color: var(--accent); }
  .choices { justify-self: start; gap: 0; margin: 0; padding: 2px; border: 1px solid var(--border-hair); border-radius: var(--r-sm); background: var(--surface-raised); }
  .choices label { position: relative; }
  .choices input, .sr-only { position: absolute; width: 1px; height: 1px; opacity: 0; overflow: hidden; }
  .choices span { display: block; padding: var(--sp-1) var(--sp-2); border-radius: var(--r-xs); cursor: pointer; }
  .choices input:checked + span { background: var(--accent-soft); color: var(--accent); }
  .choices input:focus-visible + span { outline: 2px solid var(--accent); }
  .choices input:disabled + span { color: var(--ink-dim); cursor: default; }
</style>
