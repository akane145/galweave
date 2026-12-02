<script>
  import { contextMenuState, closeContextMenu } from '../../state/contextmenu.svelte.js';

  let menuEl = $state(null);

  const clampedPos = $derived.by(() => {
    if (!contextMenuState.open || typeof window === 'undefined') return { left: 0, top: 0 };
    const w = menuEl?.offsetWidth || 220;
    const h = menuEl?.offsetHeight || 260;
    const left = Math.min(contextMenuState.x, Math.max(8, window.innerWidth - w - 8));
    const top = Math.min(contextMenuState.y, Math.max(8, window.innerHeight - h - 8));
    return { left, top };
  });

  function choose(item) {
    if (!item || item.disabled || item.sep) return;
    const handler = contextMenuState.onSelect;
    closeContextMenu();
    handler?.(item);
  }
</script>

{#if contextMenuState.open}
  <div
    class="menu-backdrop"
    role="presentation"
    onmousedown={closeContextMenu}
    oncontextmenu={(e) => {
      e.preventDefault();
      closeContextMenu();
    }}
  >
    <div
      bind:this={menuEl}
      class="menu"
      role="menu"
      tabindex="-1"
      style="left: {clampedPos.left}px; top: {clampedPos.top}px;"
      onmousedown={(e) => e.stopPropagation()}
      onkeydown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeContextMenu();
        }
      }}
    >
      {#each contextMenuState.items as item, idx (item.id || item.action || idx)}
        {#if item.sep}
          <div class="sep" role="separator"></div>
        {:else}
          <button
            type="button"
            class="item"
            class:danger={item.danger}
            role="menuitem"
            disabled={!!item.disabled}
            onclick={() => choose(item)}
          >
            <span class="label">{item.label}</span>
            {#if item.hint}
              <span class="hint tabular">{item.hint}</span>
            {/if}
          </button>
        {/if}
      {/each}
    </div>
  </div>
{/if}

<style>
  .menu-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-popover);
  }

  .menu {
    position: fixed;
    min-width: 204px;
    max-width: 280px;
    padding: 4px;
    border-radius: var(--r-md);
    background: var(--surface-overlay);
    box-shadow: var(--shadow-popover);
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    width: 100%;
    padding: 7px 10px;
    border: 0;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--ink);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    text-align: left;
    cursor: pointer;
  }

  .item:hover:not(:disabled) {
    background: var(--ov-hover);
    color: var(--ink-hi);
  }

  .item.danger {
    color: var(--st-issue);
  }

  .item:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .hint {
    color: var(--ink-dim);
    font-size: var(--fs-caption);
  }

  .sep {
    height: 1px;
    margin: 4px 6px;
    background: var(--border-hair);
  }
</style>
