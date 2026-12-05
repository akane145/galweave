<script>
  import {
    addRowAnnotation,
    ANNO_TYPES,
    deleteRowAnnotation,
    resolveRowAnnotation,
    updateRowAnnotation,
  } from '../../state/proof.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
  import { appCommands, currentCommandContext, registerShortcutContext, shortcutHint } from '../../state/app-commands.js';

  let { docId, rowIndex, annotations = [], composerOpen = false, onclosecomposer } = $props();

  const types = ['issue', 'question', 'suggestion', 'note'];
  let type = $state('issue');
  let text = $state('');
  let editingId = $state(null);
  let editText = $state('');

  function closeComposer() {
    type = 'issue';
    text = '';
    onclosecomposer?.();
  }

  function submitAnnotation(event) {
    event.preventDefault();
    if (addRowAnnotation(rowIndex, type, text)) closeComposer();
  }

  function beginEdit(annotation) {
    editingId = annotation.id;
    editText = annotation.text;
  }

  function closeEdit() {
    editingId = null;
    editText = '';
  }

  function submitEdit(event, id) {
    event.preventDefault();
    if (updateRowAnnotation(rowIndex, id, editText)) closeEdit();
  }

  function annotationShortcutContext(el) {
    return { scope: 'annotation', docId, rowIndex, field: 'annotation', el };
  }

  function submitOnShortcut(event) {
    const ctx = { ...currentCommandContext(), ...annotationShortcutContext(event.currentTarget), repeat: event.repeat };
    const cmd = appCommands.matchEvent(event, ctx);
    if (!cmd) return;
    event.preventDefault();
    event.stopPropagation();
    appCommands.execute(cmd.id, ctx);
  }
</script>

{#if annotations.length || composerOpen}
  <section class="annotations" aria-label={`第 ${rowIndex + 1} 行批注`}>
    {#if annotations.length}
      <ul>
        {#each annotations as annotation (annotation.id)}
          <li class="annotation">
            <div class="meta">
              <span class="badge" data-type={annotation.type}>{ANNO_TYPES[annotation.type] ?? '备注'}</span>
              {#if annotation.resolved}<span class="muted">已解决</span>{/if}
            </div>
            {#if editingId === annotation.id}
              <form onsubmit={(event) => submitEdit(event, annotation.id)}>
                <label>
                  编辑批注
                  <textarea rows="2" bind:value={editText} use:registerShortcutContext={annotationShortcutContext}
                    onkeydown={submitOnShortcut}></textarea>
                </label>
                <div class="actions">
                  <Button size="sm" variant="ghost" onclick={closeEdit}>取消</Button>
                  <Button size="sm" type="submit" disabled={!editText.trim()}>保存</Button>
                </div>
              </form>
            {:else}
              <p class:resolved={annotation.resolved}>{annotation.text}</p>
              <div class="actions">
                {#if !annotation.resolved}
                  <Button size="sm" variant="ghost" onclick={() => resolveRowAnnotation(rowIndex, annotation.id)}>
                    <Icon name="check" size={14} /> 解决
                  </Button>
                {/if}
                <Button size="sm" variant="ghost" onclick={() => beginEdit(annotation)}>
                  <Icon name="pen" size={14} /> 编辑
                </Button>
                <Button size="sm" variant="ghost" onclick={() => deleteRowAnnotation(rowIndex, annotation.id)}>
                  <Icon name="trash" size={14} /> 删除
                </Button>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}

    {#if composerOpen}
      <form class="annotation" onsubmit={submitAnnotation}>
        <label class="type-field">
          类型
          <select bind:value={type}>
            {#each types as key (key)}<option value={key}>{ANNO_TYPES[key]}</option>{/each}
          </select>
        </label>
        <label>
          新增批注
          <textarea rows="2" bind:value={text} use:registerShortcutContext={annotationShortcutContext}
            onkeydown={submitOnShortcut}></textarea>
        </label>
        <div class="actions">
          <Button size="sm" variant="ghost" onclick={closeComposer}>取消</Button>
          <Button size="sm" variant="primary" type="submit" title={shortcutHint('annotation.submit', '添加批注')} disabled={!text.trim()}>
            <Icon name="plus" size={14} /> 添加批注
          </Button>
        </div>
      </form>
    {/if}
  </section>
{/if}

<style>
  .annotations, ul, .annotation, form, label {
    display: grid;
    gap: var(--sp-2);
    min-width: 0;
  }

  .annotations { padding-block-start: var(--sp-2); border-top: 1px solid var(--border-hair); }
  ul { padding: 0; margin: 0; list-style: none; }
  .annotation {
    padding: var(--sp-2);
    border: 1px solid var(--border-hair);
    border-radius: var(--r-sm);
    background: var(--surface-panel);
  }

  .meta, .actions { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2); }
  .actions { justify-content: flex-end; }
  .muted, label, .badge { color: var(--ink-mid); font-size: var(--fs-caption); }
  .badge {
    padding-inline: var(--sp-2);
    color: var(--badge-ink, var(--st-todo));
    background: var(--badge-bg, var(--st-todo-bg));
    border: 1px solid var(--badge-border, var(--st-todo-bd));
    border-radius: var(--r-pill);
  }

  .badge[data-type="issue"] { --badge-ink: var(--st-issue); --badge-bg: var(--st-issue-bg); --badge-border: var(--st-issue-bd); }
  .badge[data-type="question"] { --badge-ink: var(--st-pending); --badge-bg: var(--st-pending-bg); --badge-border: var(--st-pending-bd); }
  .badge[data-type="suggestion"] { --badge-ink: var(--st-approved); --badge-bg: var(--st-approved-bg); --badge-border: var(--st-approved-bd); }
  p { margin: 0; color: var(--ink); font-size: var(--fs-body); white-space: pre-wrap; overflow-wrap: anywhere; }
  p.resolved { color: var(--ink-dim); text-decoration: line-through; }
  .type-field { display: flex; align-items: center; }

  select, textarea {
    min-width: 0;
    padding: var(--sp-1) var(--sp-2);
    border: 1px solid var(--border-soft);
    border-radius: var(--r-xs);
    background: var(--surface-base);
    color: var(--ink-hi);
    font: inherit;
  }

  textarea { resize: vertical; font-size: var(--fs-body); }
</style>
