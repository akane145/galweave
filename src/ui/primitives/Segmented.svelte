<script>
  import { tick } from 'svelte';
  import Icon from './Icon.svelte';

  let {
    options = [],
    overflow = [],
    overflowAbove = false,
    value = '',
    onchange = undefined,
    size = 'sm',
    ariaLabel = '选项切换',
  } = $props();

  let details = $state();
  let tabList = $state();

  async function selectOverflow(id) {
    details.open = false;
    onchange?.(id);
    await tick();
    tabList?.querySelector('[aria-selected="true"]')?.focus();
  }

  function closeOnEscape(event) {
    if (event.key !== 'Escape' || !details.open) return;
    event.preventDefault();
    event.stopPropagation();
    details.open = false;
    details.querySelector('summary')?.focus();
  }
</script>

<div class="seg-group">
  <div bind:this={tabList} class="gw-seg gw-seg--{size}" role="tablist" aria-label={ariaLabel}>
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
  {#if overflow.length}
    <details bind:this={details} class="seg-overflow" class:above={overflowAbove}
      onfocusout={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}>
      <summary class="seg-item" aria-label={`更多${ariaLabel}`} title="更多标签" onkeydown={closeOnEscape}>⋯</summary>
      <div class="seg-popover">
        {#each overflow as opt (opt.id)}
          <button type="button" class="seg-item" onclick={() => selectOverflow(opt.id)} onkeydown={closeOnEscape}>
            {opt.label}
            {#if opt.badge}
              <em class="seg-badge tabular">{opt.badge}</em>
            {/if}
          </button>
        {/each}
      </div>
    </details>
  {/if}
</div>

<style>
  .seg-group {
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }

  .seg-overflow {
    position: relative;
  }

  .seg-overflow summary {
    display: grid;
    place-items: center;
    list-style: none;
    font-size: var(--fs-body);
  }

  .seg-overflow summary::-webkit-details-marker {
    display: none;
  }

  .seg-popover {
    position: absolute;
    inset-inline-end: 0;
    inset-block-start: calc(100% + 4px);
    z-index: 3;
    min-width: max-content;
    display: grid;
    padding: 4px;
    border: 1px solid var(--border-soft);
    border-radius: var(--r-sm);
    background: var(--surface-overlay);
    box-shadow: var(--shadow-modal);
  }

  .above .seg-popover {
    inset-block: auto calc(100% + 4px);
  }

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
