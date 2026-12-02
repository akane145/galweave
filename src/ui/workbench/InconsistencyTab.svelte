<script>
  import { openWorkbenchTarget, previewUnifyInconsistency, runInconsistencyScan, workbenchState } from '../../state/workbench.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
</script>

<section class="tab" aria-label="译法不一致">
  <header class="toolbar">
    <Button size="sm" variant="primary" onclick={runInconsistencyScan} busy={workbenchState.dupScanning}>
      <Icon name="search" size={14} /> 扫描译法不一致
    </Button>
    <label class="folder-option">
      <input type="checkbox" bind:checked={workbenchState.includeFolder} />
      包含项目目录未打开文件
    </label>
    <p class="status" role="status">
      {#if workbenchState.dupScanning}
        正在扫描…
      {:else}
        已扫描 {workbenchState.dupScannedDocs} 份文档，发现 <strong>{workbenchState.dupGroups.length}</strong> 组多译法
      {/if}
    </p>
  </header>

  <div class="results" aria-busy={workbenchState.dupScanning}>
    {#each workbenchState.dupGroups as group (group.orig)}
      <article class="group">
        <header class="group-head">
          <strong lang="ja">{group.orig}</strong>
          <span>共 {group.totalCount} 次</span>
        </header>
        <ul>
          {#each group.variants as variant (variant.trans)}
            <li class="variant">
              <div class="variant-text">
                <span>{variant.trans}</span>
                <small>{variant.count} 次</small>
                <Button size="sm" variant="ghost" onclick={() => previewUnifyInconsistency(group, variant.trans)}>
                  统一为此译法
                </Button>
              </div>
              <div class="refs">
                {#each variant.refs as ref (ref)}
                  <button type="button" class="chip" title={ref.path ?? ref.name} onclick={() => openWorkbenchTarget(ref)}>
                    <Icon name="file-text" size={14} />
                    <span class="filename">{ref.name}</span>
                    <span class="line">#{ref.rowIndex + 1}</span>
                  </button>
                {/each}
              </div>
            </li>
          {/each}
        </ul>
      </article>
    {/each}
  </div>
</section>

<style>
  .tab { display: flex; flex-direction: column; height: 100%; min-height: 0; min-width: 0; color: var(--ink-hi); font-size: var(--fs-caption); }
  .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); flex: none; padding-bottom: var(--sp-2); }
  .folder-option { display: inline-flex; align-items: center; gap: var(--sp-1); color: var(--ink-mid); cursor: pointer; }
  input { margin: 0; accent-color: var(--accent); }
  .status { margin: 0; color: var(--ink-mid); }
  .status strong { color: var(--ink-hi); }
  .results { flex: 1; min-height: 0; overflow: auto; }
  .group + .group { margin-top: var(--sp-2); }
  .group-head { display: flex; align-items: baseline; gap: var(--sp-2); padding: var(--sp-1) var(--sp-2); border-bottom: 1px solid var(--border-soft); background: var(--surface-raised); color: var(--ink-mid); }
  .group-head strong { color: var(--ink-orig); font: 600 var(--fs-body) var(--font-orig); overflow-wrap: anywhere; white-space: pre-wrap; }
  .group-head span { flex: none; }
  ul { list-style: none; margin: 0; padding: 0; }
  .variant { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); gap: var(--sp-2); padding: var(--sp-1) var(--sp-2); border-bottom: 1px solid var(--border-hair); }
  .variant-text { color: var(--ink-trans); font-family: var(--font-trans); white-space: pre-wrap; overflow-wrap: anywhere; }
  small { color: var(--ink-dim); font-size: var(--fs-caption); white-space: nowrap; }
  .refs { display: flex; flex-wrap: wrap; align-items: flex-start; gap: var(--sp-1); }
  .chip { display: inline-flex; align-items: center; gap: var(--sp-1); max-width: 100%; min-height: var(--sp-6); padding: 0 var(--sp-1); border: 1px solid var(--border-soft); border-radius: var(--r-sm); background: var(--surface-base); color: var(--ink-mid); font: inherit; cursor: pointer; }
  .chip:hover { border-color: var(--accent-border); background: var(--accent-soft); color: var(--ink-hi); }
  .filename { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .line { flex: none; color: var(--accent); font-family: var(--font-mono); }
</style>
