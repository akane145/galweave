<script>
  import Icon from './Icon.svelte';

  let {
    options = [],
    value = '',
    onchange = undefined,
    size = 'sm',
    ariaLabel = '选项切换',
  } = $props();
</script>

<div class="gw-seg gw-seg--{size}" role="tablist" aria-label={ariaLabel}>
  {#each options as opt (opt.id)}
    <button
      type="button"
      role="tab"
      class="seg-item"
      class:active={value === opt.id}
      aria-selected={value === opt.id}
      title={opt.title || opt.label}
      onclick={() => onchange?.(opt.id)}
    >
      {#if opt.icon}
        <Icon name={opt.icon} size={14} />
      {/if}
      <span>{opt.label}</span>
      {#if opt.badge !== undefined && opt.badge !== null && opt.badge !== 0}
        <em class="seg-badge tabular">{opt.badge}</em>
      {/if}
    </button>
  {/each}
</div>

<style>
  .gw-seg {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border-radius: var(--r-sm);
    background: var(--surface-raised);
    border: 1px solid var(--border-hair);
  }

  .seg-item {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    padding: 0 9px;
    border: 0;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--ink-mid);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
  }

  .gw-seg--md .seg-item {
    height: 30px;
    padding: 0 12px;
    font-size: var(--fs-body);
  }

  .seg-item:hover:not(.active) {
    color: var(--ink-hi);
    background: var(--ov-hover);
  }

  .seg-item.active {
    background: var(--surface-panel);
    color: var(--ink-hi);
    box-shadow: 0 0 0 1px var(--border-soft);
  }

  .seg-badge {
    font-style: normal;
    font-size: var(--fs-caption);
    color: var(--ink-mid);
  }

  .seg-item.active .seg-badge {
    color: var(--accent);
  }
</style>
