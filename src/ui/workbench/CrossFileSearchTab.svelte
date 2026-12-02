<script>
  import { openWorkbenchTarget, runCrossFileSearch, workbenchState } from '../../state/workbench.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
  import Segmented from '../primitives/Segmented.svelte';

  const scopes = [
    { id: 'all', label: '全部' },
    { id: 'orig', label: '原文' },
    { id: 'trans', label: '译文' },
    { id: 'name', label: '人名' },
  ];
  const fieldLabels = { orig: '原文', trans: '译文', name: '人名' };
  let result = $derived(workbenchState.searchResult);

  function search(event) {
    event.preventDefault();
    if (!workbenchState.searching) void runCrossFileSearch();
  }
</script>

<section class="tab" aria-label="跨文件搜索">
  <form class="toolbar" onsubmit={search}>
    <input type="search" aria-label="搜索关键词" placeholder="搜索脚本" bind:value={workbenchState.searchQuery} />
    <Segmented options={scopes} value={workbenchState.searchScope} ariaLabel="搜索范围"
      onchange={(id) => (workbenchState.searchScope = id)} />
    <Button size="sm" active={workbenchState.searchCase} ariaPressed={workbenchState.searchCase}
      onclick={() => (workbenchState.searchCase = !workbenchState.searchCase)}>区分大小写</Button>
    <label class="folder-option">
      <input type="checkbox" bind:checked={workbenchState.includeFolder} />
      包含项目目录未打开文件
    </label>
    <Button size="sm" variant="primary" type="submit" busy={workbenchState.searching}>
      <Icon name="search" size={14} /> 搜索
    </Button>
  </form>

  <p class="status" role="status">
    {#if workbenchState.searching}
      正在搜索…
    {:else}
      共找到 <strong>{result.total}</strong> 处（来自 {result.groups.length} 份文档）
      {#if result.truncated}<span class="note"> · 结果已截断</span>{/if}
    {/if}
  </p>

  <div class="results" aria-busy={workbenchState.searching}>
    {#each result.groups as group (group)}
      <section class="group" aria-label={group.name}>
        <header class="group-head">
          <Icon name="file-text" size={14} />
          <strong class="filename" title={group.path ?? group.name}>{group.name}</strong>
          {#if group.isCurrent}<span class="tag current">当前文档</span>{/if}
          <span>{group.matches.length} 处</span>
        </header>
        <ul>
          {#each group.matches as m (m.rowIndex)}
            <li>
              <button type="button" class="match" onclick={() => openWorkbenchTarget({
                tabKey: group.tabKey, path: group.path, handle: group.handle, name: group.name, rowIndex: m.rowIndex,
              })}>
                <span class="line">#{m.rowIndex + 1}</span>
                <span class="fields">
                  {#each m.matchedFields as field (field)}
                    <span class="tag">{fieldLabels[field]}</span>
                  {/each}
                </span>
                <span class="excerpt orig" lang="ja">{m.name ? `${m.name}　` : ''}{m.orig || '—'}</span>
                <span class="excerpt trans">{m.nameTr ? `${m.nameTr}　` : ''}{m.trans || '—'}</span>
                <Icon name="arrow-right" size={14} />
              </button>
            </li>
          {/each}
        </ul>
      </section>
    {/each}
  </div>
</section>

<style>
  .tab { display: flex; flex-direction: column; height: 100%; min-height: 0; min-width: 0; color: var(--ink-hi); font-size: var(--fs-caption); }
  .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); flex: none; }
  input[type='search'] { flex: 1 1 12ch; min-width: 12ch; height: var(--sp-8); padding: 0 var(--sp-2); border: 1px solid var(--border-soft); border-radius: var(--r-sm); background: var(--surface-base); color: var(--ink-hi); font: inherit; }
  input::placeholder { color: var(--ink-dim); }
  .folder-option { display: inline-flex; align-items: center; gap: var(--sp-1); color: var(--ink-mid); cursor: pointer; }
  input[type='checkbox'] { margin: 0; accent-color: var(--accent); }
  .status { margin: 0; padding: var(--sp-2) 0; color: var(--ink-mid); }
  .status strong { color: var(--ink-hi); }
  .note { color: var(--st-pending); }
  .results { flex: 1; min-height: 0; overflow: auto; }
  .group + .group { margin-top: var(--sp-2); }
  .group-head { display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-1) var(--sp-2); background: var(--surface-raised); border-bottom: 1px solid var(--border-soft); color: var(--ink-mid); }
  .filename { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink-hi); }
  .group-head > span { flex: none; }
  ul { margin: 0; padding: 0; list-style: none; }
  .match { display: grid; grid-template-columns: 5ch 14ch minmax(0, 1fr) minmax(0, 1fr) auto; align-items: center; gap: var(--sp-2); width: 100%; min-height: var(--sp-8); padding: var(--sp-1) var(--sp-2); border: 0; border-bottom: 1px solid var(--border-hair); background: transparent; color: var(--ink-mid); font: inherit; text-align: start; cursor: pointer; }
  .match:hover { background: var(--ov-hover); }
  .match:focus-visible { outline-offset: -2px; }
  .line { color: var(--accent); font-family: var(--font-mono); }
  .fields { display: flex; flex-wrap: wrap; gap: var(--sp-1); }
  .tag { padding-inline: var(--sp-1); border-radius: var(--r-xs); background: var(--surface-base); color: var(--ink-mid); white-space: nowrap; }
  .current { background: var(--accent-soft); color: var(--accent); }
  .excerpt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .orig { color: var(--ink-orig); font-family: var(--font-orig); }
  .trans { color: var(--ink-trans); font-family: var(--font-trans); }
</style>
