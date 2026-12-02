<script>
  import { toastState, dismissToast } from '../../state/toast.svelte.js';
  import Icon from './Icon.svelte';

  function iconOf(kind) {
    if (kind === 'success') return 'check-circle';
    if (kind === 'warning' || kind === 'error') return 'alert-triangle';
    return 'circle';
  }
</script>

{#if toastState.items.length > 0}
  <div class="toast-host" role="status" aria-live="polite" aria-atomic="false">
    {#each toastState.items as item (item.id)}
      <div class="toast toast--{item.kind}">
        <Icon name={iconOf(item.kind)} size={15} />
        <span class="toast-msg">{item.message}</span>
        <button
          type="button"
          class="toast-close"
          aria-label="关闭提示"
          onclick={() => dismissToast(item.id)}
        >
          <Icon name="x" size={14} />
        </button>
      </div>
    {/each}
  </div>
{/if}

<style>
  .toast-host {
    position: fixed;
    right: var(--sp-4);
    bottom: calc(var(--statusbar-h) + var(--sp-3));
    z-index: var(--z-toast);
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    max-width: 420px;
    pointer-events: none;
  }

  .toast {
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: 9px 12px;
    border-radius: var(--r-md);
    background: var(--surface-overlay);
    color: var(--ink-hi);
    font-size: var(--fs-caption);
    box-shadow: var(--shadow-popover);
    border-left: 3px solid var(--accent);
  }

  .toast--success {
    border-left-color: var(--st-approved);
  }

  .toast--warning {
    border-left-color: var(--st-pending);
  }

  .toast--error {
    border-left-color: var(--st-issue);
  }

  .toast-msg {
    flex: 1;
    line-height: 1.45;
  }

  .toast-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--ink-mid);
    cursor: pointer;
  }

  .toast-close:hover {
    background: var(--ov-hover);
    color: var(--ink-hi);
  }
</style>
