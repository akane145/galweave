<script>
  import Icon from '../primitives/Icon.svelte';
  import { workspace } from '../../state/workspace.svelte.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import { requestJumpToRow } from '../../state/editor.svelte.js';
  import { appCommands, COMMAND_SCOPE_LABELS, currentCommandContext, focusedShortcutContext } from '../../state/app-commands.js';

  let query = $state('');
  let selectedIdx = $state(0);
  let inputEl = $state(null);
  let paletteEl = $state(null);
  let previousFocus = $state(null);

  const ctx = $derived({
    ...currentCommandContext(), ...focusedShortcutContext(previousFocus), mode: workspace.mode, modalOpen: false,
  });
  const jumpLineNum = $derived.by(() => {
    const m = /^[:：]\s*(\d+)$/.exec(query.trim());
    if (!m) return null;
    const n = Number(m[1]);
    const total = documentsStore.active?.paras?.length || 0;
    if (!Number.isInteger(n) || n < 1 || total === 0) return null;
    return Math.min(total, n);
  });

  const results = $derived.by(() => {
    if (jumpLineNum !== null) {
      return [
        {
          id: `__jump:${jumpLineNum}`,
          title: `跳到第 ${jumpLineNum} 行`,
          group: '快速跳行',
          shortcuts: ['Enter'],
          enabled: true,
          _jumpTo: jumpLineNum - 1,
        },
      ];
    }
    return appCommands.search(query, ctx);
  });

  function paletteFocusables() {
    if (!paletteEl) return [];
    return Array.from(
      paletteEl.querySelectorAll('input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])'),
    );
  }

  $effect(() => {
    if (!workspace.paletteOpen) return;
    const prev = document.activeElement;
    previousFocus = prev;
    query = '';
    selectedIdx = 0;
    queueMicrotask(() => inputEl?.focus());
    const onFocusIn = (ev) => {
      if (paletteEl && !paletteEl.contains(ev.target)) {
        inputEl?.focus();
      }
    };
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      if (prev && typeof prev.focus === 'function' && prev.isConnected) prev.focus();
    };
  });

  $effect(() => {
    if (selectedIdx >= results.length) {
      selectedIdx = results.length > 0 ? 0 : -1;
    }
  });

  function close() {
    workspace.paletteOpen = false;
  }

  function runItem(cmd) {
    if (!cmd || !cmd.enabled) return;
    close();
    if (Number.isInteger(cmd._jumpTo)) {
      requestJumpToRow(cmd._jumpTo, { docId: documentsStore.activeId || '', center: true, focus: true });
      return;
    }
    appCommands.execute(cmd.id, ctx);
  }

  function onPaletteKeydown(e) {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === 'Tab') {
      const list = paletteFocusables();
      if (!list.length) {
        e.preventDefault();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
      return;
    }
    if (e.key === 'ArrowDown' && results.length) {
      e.preventDefault();
      selectedIdx = (selectedIdx + 1) % results.length;
    } else if (e.key === 'ArrowUp' && results.length) {
      e.preventDefault();
      selectedIdx = (selectedIdx - 1 + results.length) % results.length;
    } else if (e.key === 'Enter' && document.activeElement === inputEl && results[selectedIdx]) {
      e.preventDefault();
      runItem(results[selectedIdx]);
    }
  }
</script>

{#if workspace.paletteOpen}
  <div
    class="palette-scrim"
    role="presentation"
    onmousedown={(e) => {
      if (e.target === e.currentTarget) close();
    }}
  >
    <div
      bind:this={paletteEl}
      class="palette"
      role="dialog"
      aria-modal="true"
      aria-label="全局命令面板"
      tabindex="-1"
      onkeydown={onPaletteKeydown}
    >
      <div class="input-wrap">
        <Icon name="search" size={16} />
        <input
          bind:this={inputEl}
          bind:value={query}
          type="text"
          placeholder="输入命令、功能名或 :行号 快速跳转…"
          aria-label="搜索命令"
          autocomplete="off"
          spellcheck="false"
        />
        <kbd class="esc tabular">Esc</kbd>
      </div>

      <div class="list" role="listbox" aria-label="匹配命令">
        {#if results.length === 0}
          <div class="empty">没有匹配的命令</div>
        {:else}
          {#each results as cmd, i (cmd.id)}
            <button
              type="button"
              class="row"
              class:selected={i === selectedIdx}
              disabled={!cmd.enabled}
              role="option"
              aria-selected={i === selectedIdx}
              onmouseenter={() => (selectedIdx = i)}
              onclick={() => runItem(cmd)}
            >
              <span class="group">{cmd.group}{cmd.scope && cmd.scope !== 'global' ? ` · ${COMMAND_SCOPE_LABELS[cmd.scope]}` : ''}</span>
              <span class="title">{cmd.title}</span>
              {#if cmd.shortcuts?.[0]}
                <kbd class="shortcut tabular">{cmd.shortcuts.join(' / ')}</kbd>
              {/if}
            </button>
          {/each}
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .palette-scrim {
    position: fixed;
    inset: 0;
    z-index: var(--z-palette);
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding-top: min(14vh, 110px);
    background: var(--ov-scrim);
  }

  .palette {
    width: min(560px, calc(100vw - 32px));
    border-radius: var(--r-lg);
    background: var(--surface-overlay);
    box-shadow: var(--shadow-modal);
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }

  .input-wrap {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 14px;
    border-bottom: 1px solid var(--border-hair);
    color: var(--ink-mid);
  }

  .input-wrap input {
    flex: 1;
    border: 0;
    background: transparent;
    color: var(--ink-hi);
    font-family: var(--font-ui);
    font-size: var(--fs-body);
    outline: none;
  }

  .esc,
  .shortcut {
    font-size: var(--fs-caption);
    padding: 2px 6px;
    border-radius: var(--r-xs);
    background: var(--surface-raised);
    border: 1px solid var(--border-hair);
    color: var(--ink-mid);
  }

  .list {
    max-height: min(52vh, 380px);
    overflow: auto;
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 8px 10px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--ink);
    font-family: var(--font-ui);
    font-size: var(--fs-body);
    text-align: left;
    cursor: pointer;
  }

  .row.selected:not(:disabled) {
    background: var(--accent-soft);
    color: var(--ink-hi);
  }

  .row:disabled {
    opacity: 0.42;
    cursor: not-allowed;
  }

  .group {
    font-size: var(--fs-caption);
    min-width: 44px;
    color: var(--ink-dim);
  }

  .title {
    flex: 1;
  }

  .empty {
    padding: var(--sp-6);
    text-align: center;
    font-size: var(--fs-caption);
    color: var(--ink-dim);
  }
</style>
