<script>
  import Icon from './Icon.svelte';

  let {
    open = false,
    title = '',
    description = '',
    width = 480,
    closeOnScrim = true,
    onclose = undefined,
    children,
    footer = undefined,
  } = $props();

  let panelEl = $state(null);

  function isVisibleFocusable(el) {
    if (!el || el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false;
    if (el.closest('[inert], [hidden]')) return false;
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') return false;
    }
    return true;
  }

  function focusables() {
    if (!panelEl) return [];
    return Array.from(
      panelEl.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter(isVisibleFocusable);
  }

  $effect(() => {
    if (!open || !panelEl) return;
    const prev = document.activeElement;
    const list = focusables();
    const autoEl = panelEl.querySelector('[data-autofocus]');
    const target = (autoEl && isVisibleFocusable(autoEl) ? autoEl : null) || list[0] || panelEl;
    target?.focus?.();
    const onFocusIn = (ev) => {
      if (!panelEl || panelEl.contains(ev.target)) return;
      // 仅当自身是最顶层模态时收回逸出焦点（避免抢夺更上层系统确认框焦点）
      const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
      if (dialogs.length && dialogs[dialogs.length - 1] !== panelEl) return;
      const curList = focusables();
      (curList[0] || panelEl).focus();
    };
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      if (prev && typeof prev.focus === 'function' && prev.isConnected) prev.focus();
    };
  });

  function onKeydown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onclose?.();
      return;
    }
    if (e.key === 'Tab') {
      const list = focusables();
      if (!list.length) {
        e.preventDefault();
        panelEl?.focus?.();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      if (!panelEl.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }
</script>

{#if open}
  <div
    class="scrim"
    role="presentation"
    onmousedown={(e) => {
      if (closeOnScrim && e.target === e.currentTarget) onclose?.();
    }}
  >
    <div
      bind:this={panelEl}
      class="dialog"
      style="max-width: {width}px"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabindex="-1"
      onkeydown={onKeydown}
    >
      <header class="dialog-head">
        <div class="dialog-titles">
          <h3>{title}</h3>
          {#if description}
            <p>{description}</p>
          {/if}
        </div>
        <button type="button" class="close-btn" aria-label="关闭对话框" onclick={() => onclose?.()}>
          <Icon name="x" size={16} />
        </button>
      </header>
      <div class="dialog-body">
        {@render children?.()}
      </div>
      {#if footer}
        <footer class="dialog-foot">
          {@render footer()}
        </footer>
      {/if}
    </div>
  </div>
{/if}

<style>
  .scrim {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--sp-6);
    background: var(--ov-scrim);
  }

  .dialog {
    width: 100%;
    max-height: min(84vh, 720px);
    display: flex;
    flex-direction: column;
    border-radius: var(--r-lg);
    background: var(--surface-overlay);
    box-shadow: var(--shadow-modal);
    overflow: hidden;
  }

  .dialog-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--sp-3);
    padding: var(--sp-4) var(--sp-5) var(--sp-3);
    border-bottom: 1px solid var(--border-hair);
  }

  .dialog-titles h3 {
    margin: 0;
    font-size: var(--fs-h3);
    font-weight: 600;
    color: var(--ink-hi);
  }

  .dialog-titles p {
    margin: 4px 0 0;
    font-size: var(--fs-caption);
    color: var(--ink-mid);
  }

  .close-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--ink-mid);
    cursor: pointer;
  }

  .close-btn:hover {
    background: var(--ov-hover);
    color: var(--ink-hi);
  }

  .dialog-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: var(--sp-4) var(--sp-5);
  }

  .dialog-foot {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--sp-2);
    padding: var(--sp-3) var(--sp-5);
    border-top: 1px solid var(--border-hair);
    background: var(--surface-panel);
  }
</style>
