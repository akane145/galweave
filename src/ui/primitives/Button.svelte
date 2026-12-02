<script>
  let {
    variant = 'secondary',
    size = 'md',
    type = 'button',
    iconOnly = false,
    active = false,
    busy = false,
    disabled = false,
    title = undefined,
    ariaLabel = undefined,
    ariaPressed = undefined,
    ariaExpanded = undefined,
    ariaHaspopup = undefined,
    onclick = undefined,
    children,
  } = $props();
</script>

<button
  {type}
  class="gw-btn gw-btn--{variant} gw-btn--{size}"
  class:icon-only={iconOnly}
  class:is-active={active}
  class:is-busy={busy}
  disabled={disabled || busy}
  data-busy={busy ? 'true' : undefined}
  aria-busy={busy ? 'true' : undefined}
  aria-label={ariaLabel}
  aria-pressed={ariaPressed}
  aria-expanded={ariaExpanded}
  aria-haspopup={ariaHaspopup}
  {title}
  {onclick}
>
  {#if busy}
    <span class="spinner" aria-hidden="true"></span>
  {/if}
  <span class="content">
    {@render children?.()}
  </span>
</button>

<style>
  .gw-btn {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: var(--hit-visual);
    min-width: var(--hit-visual);
    padding: 0 11px;
    border-radius: var(--r-sm);
    border: 1px solid transparent;
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    font-weight: 500;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
    user-select: none;
    transition: background var(--dur-fast) var(--ease-out),
      border-color var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out);
  }

  .gw-btn--md {
    height: 32px;
    font-size: var(--fs-body);
    padding: 0 13px;
  }

  .gw-btn--sm {
    height: 28px;
    font-size: var(--fs-caption);
    padding: 0 9px;
  }

  .gw-btn.icon-only {
    padding: 0;
    width: 32px;
  }

  .gw-btn--sm.icon-only {
    width: 28px;
  }

  /* 透明扩展热区：视觉紧凑，点击宽容 */
  .gw-btn::after {
    content: '';
    position: absolute;
    inset: -4px;
  }

  .gw-btn--primary {
    background: var(--accent-fill);
    color: var(--fg-on-primary);
    border-color: transparent;
  }

  .gw-btn--primary:hover:not(:disabled) {
    background: var(--accent-fill-hover);
    color: var(--fg-on-primary-hover);
  }

  .gw-btn--secondary {
    background: var(--surface-raised);
    color: var(--ink);
    border-color: var(--border-soft);
  }

  .gw-btn--secondary:hover:not(:disabled) {
    background: var(--surface-overlay);
    border-color: var(--border-strong);
    color: var(--ink-hi);
  }

  .gw-btn--ghost {
    background: transparent;
    color: var(--ink-mid);
  }

  .gw-btn--ghost:hover:not(:disabled) {
    background: var(--ov-hover);
    color: var(--ink-hi);
  }

  .gw-btn--danger {
    background: var(--st-issue);
    color: var(--fg-on-danger);
  }

  .gw-btn--danger:hover:not(:disabled) {
    filter: brightness(1.06);
  }

  .gw-btn.is-active {
    background: var(--accent-soft);
    border-color: var(--accent-border);
    color: var(--ink-hi);
  }

  .gw-btn:disabled {
    opacity: 0.44;
    cursor: not-allowed;
  }

  .content {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .gw-btn.is-busy .content {
    opacity: 0.35;
  }

  .spinner {
    position: absolute;
    width: 13px;
    height: 13px;
    border-radius: 50%;
    border: 2px solid currentColor;
    border-right-color: transparent;
    animation: gw-spin 650ms linear infinite;
  }

  @keyframes gw-spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
