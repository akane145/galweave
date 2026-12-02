<script>
  import { tick, untrack } from 'svelte';
  import { HISTORY_MAX, patchFromSnapshot, snapshotTimeLabel } from '../../core/history.js';
  import { dialogState, isAnySystemDialogOpen } from '../../state/dialogs.svelte.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import {
    captureDocSnapshot,
    historyState,
    refreshHistoryList,
    restoreSelectedSnapshot,
    selectHistorySnapshot,
  } from '../../state/history.svelte.js';
  import { formatOverwriteSummary } from '../../state/phase5-logic.js';
  import { workspace } from '../../state/workspace.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';

  const titleId = $props.id();
  const previewLimit = 40;
  const activeId = $derived(documentsStore.activeId);
  const doc = $derived(documentsStore.active);
  const systemDialogOpen = $derived(isAnySystemDialogOpen());
  let panel = $state(null);
  let ready = $state(false);
  let working = $state(false);
  let selecting = $state(false);
  let captureFailed = $state(false);
  let operation = Promise.resolve();

  const entries = $derived(ready && historyState.docId === doc?.id
    ? historyState.entries.slice(0, HISTORY_MAX)
    : []);
  const selected = $derived(!selecting && entries.some((entry) => entry.id === historyState.selectedId)
    ? historyState.selectedSnap : null);
  const differences = $derived.by(() => {
    void documentsStore.contentVersion;
    const active = documentsStore.active;
    return selected && active ? patchFromSnapshot(selected, active.paras) : [];
  });
  const overwriteSummary = $derived(historyState.overwriteSummary?.totalImpact === differences.length
    ? historyState.overwriteSummary
    : formatOverwriteSummary({ changed: differences }));

  $effect(() => {
    if (!workspace.historyOpen) return;
    const id = activeId;
    ready = false;
    captureFailed = false;
    let cancelled = false;
    untrack(() => {
      operation = operation.then(async () => {
        if (cancelled) return;
        if (historyState.docId !== id) historyState.selectedId = '';
        await refreshHistoryList();
        if (!cancelled) ready = true;
      });
    });
    return () => { cancelled = true; };
  });

  $effect(() => {
    if (!panel) return;
    const previous = document.activeElement;
    panel.querySelector('.close').focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  });

  function close() {
    if (!systemDialogOpen) workspace.historyOpen = false;
  }

  function onKeydown(event) {
    if (systemDialogOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Tab') {
      const buttons = panel.querySelectorAll('button:not(:disabled)');
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      if (document.activeElement === panel || document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    }
  }

  function run(task) {
    if (!ready || working || !doc) return;
    working = true;
    const currentDoc = doc;
    operation = (async () => {
      try {
        await task(currentDoc);
      } finally {
        working = false;
      }
    })();
  }

  function capture(active) {
    captureFailed = false;
    return captureDocSnapshot(active, 'manual').then((saved) => {
      captureFailed = !saved;
    });
  }

  async function select(id, active) {
    selecting = true;
    try {
      await selectHistorySnapshot(id, active);
    } finally {
      selecting = false;
    }
  }

  async function restore(active) {
    const { label, totalImpact } = overwriteSummary;
    const result = restoreSelectedSnapshot(active);
    if (dialogState.mode === 'confirm' && historyState.overwriteSummary?.totalImpact !== totalImpact) {
      // Keep the confirmation and undo flow in history state, using the count from the actual patch.
      const [, ...details] = dialogState.message.split('\n');
      dialogState.message = [label, ...details].join('\n');
    }
    await result;
    await tick();
    if (panel && !panel.contains(document.activeElement)) panel.querySelector('.close').focus();
  }
</script>

{#if workspace.historyOpen}
  <div class="scrim" role="presentation" onmousedown={(event) => {
    if (event.target === event.currentTarget) close();
  }}>
    <div class="drawer" role="dialog" aria-modal={!systemDialogOpen} aria-labelledby={titleId} tabindex="-1"
      bind:this={panel} inert={systemDialogOpen} onkeydown={onKeydown}>
      <header>
        <div class="title">
          <h2 id={titleId}><Icon name="history" size={18} /> 版本历史时间线</h2>
          <p>{doc?.name || '当前没有打开的文档'}</p>
        </div>
        <button class="close" type="button" aria-label="关闭版本历史" onclick={close}>
          <Icon name="x" size={18} />
        </button>
        <div class="capture">
          <Button size="sm" busy={historyState.saving && !systemDialogOpen}
            disabled={!ready || working || !doc?.paras?.length} onclick={() => run(capture)}>
            <Icon name="plus" size={14} /> 立即创建快照
          </Button>
          {#if captureFailed}<span role="status">快照保存失败，请重试。</span>{/if}
        </div>
      </header>

      {#if !ready || historyState.loading}
        <p class="empty" role="status">正在读取版本历史…</p>
      {:else if !entries.length}
        <p class="empty">{doc ? '当前文档暂无快照。' : '打开文档后可查看版本历史。'}</p>
      {:else}
        <div class="body">
          <nav aria-label="快照时间线">
            <ol>
              {#each entries as entry (entry.id)}
                <li>
                  <button
                    type="button"
                    class="entry"
                    aria-current={historyState.selectedId === entry.id ? 'true' : undefined}
                    aria-disabled={working || historyState.saving}
                    onclick={() => {
                      if (!historyState.saving) run((active) => select(entry.id, active));
                    }}
                  >
                    <Icon name="clock" size={14} />
                    <span>{snapshotTimeLabel(entry.id) || entry.label}</span>
                  </button>
                </li>
              {/each}
            </ol>
          </nav>
          <section class="details" aria-label="快照差异">
            {#if selecting}
              <p role="status">正在读取快照…</p>
            {:else if !selected}
              <p>无法读取所选快照。</p>
            {:else}
              <p class="summary">{overwriteSummary.label}</p>
              {#if differences.length}
                <div class="table-scroll">
                  <table>
                    <thead><tr><th scope="col">行号</th><th scope="col">快照旧值</th><th scope="col">当前值</th></tr></thead>
                    <tbody>
                      {#each differences.slice(0, previewLimit) as change (change.i)}
                        {@const row = doc.paras[change.i]}
                        {@const textChanged = !row.isName && (change.translation ?? '') !== (row.translation ?? '')}
                        {@const nameChanged = (change.nameTr ?? '') !== (row.nameTr ?? '')}
                        <tr>
                          <th scope="row">{change.i + 1}</th>
                          <td>{@render values(change.translation, change.nameTr, textChanged, nameChanged)}</td>
                          <td>{@render values(row.translation, row.nameTr, textChanged, nameChanged)}</td>
                        </tr>
                      {/each}
                    </tbody>
                  </table>
                </div>
                {#if differences.length > previewLimit}
                  <p class="muted">显示前 {previewLimit} 行，共 {differences.length} 行差异。</p>
                {/if}
              {/if}
            {/if}
          </section>
        </div>
      {/if}

      <footer>
        <Button variant="primary" disabled={!ready || working || historyState.loading || historyState.saving || !differences.length}
          onclick={() => run(restore)}>
          <Icon name="rotate-ccw" size={16} /> 恢复此快照（含覆写确认与撤销保护）
        </Button>
      </footer>
    </div>
  </div>
{/if}

{#snippet values(text, name, textChanged, nameChanged)}
  {#if textChanged}<div>{text || '（空）'}</div>{/if}
  {#if nameChanged}<div><span class="muted">译名</span> {name || '（空）'}</div>{/if}
{/snippet}

<style>
  .scrim {
    position: fixed;
    inset: 0;
    z-index: var(--z-drawer);
    display: flex;
    justify-content: flex-end;
    background: var(--ov-scrim);
  }
  .drawer {
    width: min(100%, 720px);
    height: 100%;
    display: flex;
    flex-direction: column;
    background: var(--surface-overlay);
    color: var(--ink);
    box-shadow: var(--shadow-modal);
    animation: slide-in var(--dur-base) var(--ease-out);
  }
  @keyframes slide-in { from { transform: translateX(100%); } }
  @media (prefers-reduced-motion: reduce) { .drawer { animation: none; } }
  header {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: var(--sp-3);
    padding: var(--sp-4);
    border-bottom: 1px solid var(--border-hair);
  }
  h2, p { margin: 0; }
  h2 { font-size: var(--fs-h2); color: var(--ink-hi); }
  .title p, .muted, .capture span { color: var(--ink-mid); font-size: var(--fs-caption); }
  .title p { margin-top: var(--sp-1); overflow-wrap: anywhere; }
  .capture { grid-column: 1 / -1; display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2); }
  .close, .entry {
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    color: var(--ink);
    cursor: pointer;
  }
  .close { width: var(--hit-min); height: var(--hit-min); }
  .close:hover, .entry:hover { background: var(--ov-hover); }
  .empty { padding: var(--sp-4); color: var(--ink-mid); }
  .body { flex: 1; min-height: 0; display: grid; grid-template-columns: 190px minmax(0, 1fr); }
  nav, .details { min-height: 0; overflow: auto; padding: var(--sp-3); }
  nav { background: var(--surface-panel); border-inline-end: 1px solid var(--border-hair); }
  ol { list-style: none; padding: 0; margin: 0; display: grid; gap: var(--sp-1); }
  .entry {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    width: 100%;
    min-height: var(--hit-min);
    padding: var(--sp-1) var(--sp-2);
    text-align: start;
    font: inherit;
    font-size: var(--fs-caption);
    font-variant-numeric: tabular-nums;
  }
  .entry[aria-current="true"] { background: var(--accent-soft); border-color: var(--accent-border); color: var(--ink-hi); }
  .entry[aria-disabled="true"] { cursor: wait; }
  .summary { font-weight: 600; color: var(--ink-hi); }
  .table-scroll { overflow: auto; margin-block: var(--sp-3); }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: var(--fs-caption); }
  th, td {
    padding: var(--sp-2);
    border-bottom: 1px solid var(--border-hair);
    text-align: start;
    vertical-align: top;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  th:first-child { width: 4em; }
  footer {
    margin-top: auto;
    display: flex;
    justify-content: flex-end;
    padding: var(--sp-3);
    border-top: 1px solid var(--border-hair);
    background: var(--surface-panel);
  }
  @media (max-width: 600px) {
    .body { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, auto) minmax(0, 1fr); }
    nav { max-height: 30vh; border-inline-end: 0; border-bottom: 1px solid var(--border-hair); }
  }
</style>
