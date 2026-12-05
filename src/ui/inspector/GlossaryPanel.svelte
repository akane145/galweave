<script>
  import { SUGGEST_SHORTCUT } from '../../core/keymap.js';
  import { PERSONA_FIELDS } from '../../core/glossary.js';
  import { parseBatchGlossaryText } from '../../core/glossary-batch.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import {
    glossaryState, openGlossaryExtractor, applyGlossaryToActiveDoc,
    importGlossaryFromText, importGlossaryFromPaste, exportGlossaryFile, currentGlossaryNamespace,
    addNameEntry, removeNameEntry, addTermEntry, removeTermEntry,
    savePersonaEntry, removePersonaEntry, addSnippetEntry, removeSnippetEntry,
  } from '../../state/glossary.svelte.js';
  import { importGlossaryFromObsidianTexts } from '../../state/proof.svelte.js';
  import { previewGlossaryMigration } from '../../state/workbench.svelte.js';
  import { toast } from '../../state/toast.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Dialog from '../primitives/Dialog.svelte';
  import Icon from '../primitives/Icon.svelte';
  import Segmented from '../primitives/Segmented.svelte';

  const pairActions = {
    names: { src: '日文原名', dst: '中文译名', empty: '暂无人名。', add: addNameEntry, remove: removeNameEntry },
    terms: { src: '原文词条', dst: '译文', empty: '暂无词条。', add: addTermEntry, remove: removeTermEntry },
    snippets: { src: '缩写', dst: '展开文本', empty: '暂无快捷片段。', add: addSnippetEntry, remove: removeSnippetEntry },
  };

  let segment = $state('names');
  let fileInput = $state(null);
  let mdFileInput = $state(null);
  let importingNotes = $state(false);
  let pasteOpen = $state(false);
  let pasteText = $state('');
  let pasteKind = $state('terms');
  let importingPaste = $state(false);
  let transfer = $state(null);
  let pendingPersona = $state(null);
  let pendingMigration = $state(null);
  let activeDoc = $derived(documentsStore.active);
  let noParsedSpeakers = $derived(activeDoc && !activeDoc.paras.some((para) => para?.name));
  let draftSpeaker = $derived(
    pendingPersona && pendingPersona.docId === activeDoc?.id && pendingPersona.scope === glossaryState.scopeLabel
    && !Object.hasOwn(glossaryState.data.personas, pendingPersona.speaker) ? pendingPersona.speaker : '',
  );
  let entries = $derived({
    names: Object.entries(glossaryState.data.names),
    terms: Object.entries(glossaryState.data.terms),
    personas: Object.entries(glossaryState.data.personas),
    snippets: Object.entries(glossaryState.snippets.merged),
  });
  let options = $derived([
    { id: 'names', label: '人名', badge: String(entries.names.length) },
    { id: 'terms', label: '词条', badge: String(entries.terms.length) },
    { id: 'personas', label: '人设', badge: String(entries.personas.length) },
    { id: 'snippets', label: '片段', badge: String(entries.snippets.length) },
  ]);
  const pasteKinds = [
    { id: 'terms', label: '词条' },
    { id: 'names', label: '人名' },
  ];
  const pasteExample = '魔法陣\t魔法阵\nアリス=爱丽丝';
  const pastePreview = $derived.by(() => {
    const { entries, skippedLines } = parseBatchGlossaryText(pasteText);
    const existing = glossaryState.data[pasteKind];
    const count = entries.filter(({ src }) => !Object.hasOwn(existing, src)).length;
    return { count, skipped: skippedLines + entries.length - count };
  });

  async function importFile(event) {
    const input = event.currentTarget;
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    try {
      await importGlossaryFromText(await file.text(), /\.csv$/i.test(file.name));
    } catch {
      toast.error('无法读取术语表文件。');
    }
  }

  function chooseImport() {
    transfer.open = false;
    fileInput.click();
  }

  function openPasteImport() {
    transfer.open = false;
    pasteKind = segment === 'names' ? 'names' : 'terms';
    pasteOpen = true;
  }

  function closePasteImport() {
    if (importingPaste) return;
    pasteOpen = false;
    pasteText = '';
  }

  async function commitPasteImport() {
    if (importingPaste || glossaryState.loading || !pastePreview.count) return;
    importingPaste = true;
    try {
      await importGlossaryFromPaste(pasteText, pasteKind);
      segment = pasteKind;
    } finally {
      importingPaste = false;
    }
    closePasteImport();
  }

  function chooseObsidianImport() {
    transfer.open = false;
    mdFileInput?.click();
  }

  async function importObsidianNotes(event) {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []).filter((file) => /\.md$/i.test(file.name));
    input.value = '';
    if (!files.length || importingNotes) return;
    const nsSnapshot = currentGlossaryNamespace();
    importingNotes = true;
    try {
      const notes = await Promise.all(files.map(async (file) => ({ name: file.name, content: await file.text() })));
      await importGlossaryFromObsidianTexts(notes, nsSnapshot);
    } catch (error) {
      toast.error(error?.message || '导入 Obsidian 术语失败。');
    } finally {
      importingNotes = false;
    }
  }

  async function exportFile(format) {
    transfer.open = false;
    try {
      await exportGlossaryFile(format);
    } catch {
      toast.error('无法导出术语表文件。');
    }
  }

  async function addPair(event, add) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const src = values.get('src').trim();
    const dst = values.get('dst').trim();
    if (!src || !dst) return;
    const res = await add(src, dst);
    if (res && typeof res === 'object' && res.oldDst && res.oldDst !== res.newDst && activeDoc?.paras?.length) {
      pendingMigration = { src: res.src, oldDst: res.oldDst, newDst: res.newDst, kind: res.kind };
    } else {
      pendingMigration = null;
    }
    form.reset();
    form.elements.namedItem('src').focus();
  }

  function addPersona(event) {
    event.preventDefault();
    if (draftSpeaker) return;
    const form = event.currentTarget;
    const speaker = new FormData(form).get('speaker').trim();
    if (!speaker) return;
    if (Object.hasOwn(glossaryState.data.personas, speaker)) {
      toast.info('该说话人已有设定，可在下方编辑。');
      return;
    }
    pendingPersona = { speaker, docId: activeDoc?.id, scope: glossaryState.scopeLabel };
    form.reset();
  }

  function savePersona(event, speaker, draft) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const fields = Object.fromEntries(PERSONA_FIELDS.map(({ key }) => [key, values.get(key).trim()]));
    if (draft && !Object.values(fields).some(Boolean)) {
      toast.info('请至少填写一项人设。');
      return;
    }
    void savePersonaEntry(speaker, fields);
    if (draft) pendingPersona = null;
  }
</script>

<section class="glossary" aria-label="术语表">
  <header class="toolbar">
    <h2>{glossaryState.scopeLabel}</h2>
    <div class="actions">
      <Button size="sm" onclick={openGlossaryExtractor} disabled={glossaryState.loading || !activeDoc?.paras.length}>
        <Icon name="sparkles" size={14} /> 提取候选
      </Button>
      <Button size="sm" onclick={applyGlossaryToActiveDoc} disabled={glossaryState.loading || !activeDoc?.paras.length}>
        <Icon name="check" size={14} /> 应用
      </Button>
      <details bind:this={transfer}>
        <summary>导入 / 导出 <Icon name="chevron-down" size={14} /></summary>
        <div class="transfer-actions">
          <Button size="sm" variant="ghost" onclick={chooseImport} disabled={glossaryState.loading}>导入 JSON / CSV</Button>
          <Button size="sm" variant="ghost" onclick={openPasteImport} disabled={glossaryState.loading}>批量粘贴导入（Excel/TSV）…</Button>
          <Button size="sm" variant="ghost" onclick={chooseObsidianImport} busy={importingNotes} disabled={glossaryState.loading}>导入 Obsidian (.md)</Button>
          <Button size="sm" variant="ghost" onclick={() => exportFile('json')} disabled={glossaryState.loading}>导出 JSON</Button>
          <Button size="sm" variant="ghost" onclick={() => exportFile('csv')} disabled={glossaryState.loading}>导出 CSV</Button>
        </div>
      </details>
      <input type="file" accept=".json,.csv" hidden bind:this={fileInput} onchange={importFile} />
      <input type="file" accept=".md" multiple hidden bind:this={mdFileInput} onchange={importObsidianNotes} />
    </div>
  </header>

  <div class="segments">
    <Segmented {options} value={segment} onchange={(id) => { segment = id; }} ariaLabel="术语表分类" />
  </div>

  {#if glossaryState.loading}
    <p class="hint" role="status">正在加载术语表…</p>
  {:else if segment === 'personas'}
    {#if noParsedSpeakers}
      <p class="warning" role="status">
        <Icon name="alert-triangle" size={16} />
        <span><strong>当前脚本未解析出说话人。</strong>仍可编辑人设，但机翻时不会自动注入这些设定。</span>
      </p>
    {/if}
    <form class="single-form" onsubmit={addPersona}>
      <input type="text" name="speaker" aria-label="说话人姓名" placeholder="说话人姓名" required />
      <Button size="sm" type="submit" disabled={Boolean(draftSpeaker)}><Icon name="plus" size={14} /> 添加</Button>
    </form>
    {#if draftSpeaker}
      {#key draftSpeaker}
        {@render personaCard(draftSpeaker, {}, true)}
      {/key}
    {:else if entries.personas.length === 0}
      <p class="hint empty">暂无人设。输入说话人姓名即可添加。</p>
    {/if}
    {#key activeDoc?.id}
      {#each entries.personas as [speaker, persona] (speaker)}
        {@render personaCard(speaker, persona)}
      {/each}
    {/key}
  {:else}
    {@const actions = pairActions[segment]}
    {#key segment}
      <form class="pair-form" onsubmit={(event) => addPair(event, actions.add)}>
        <input type="text" name="src" aria-label={actions.src} placeholder={actions.src} required />
        <input type="text" name="dst" aria-label={actions.dst} placeholder={actions.dst} required />
        <Button size="sm" type="submit"><Icon name="plus" size={14} /> 添加</Button>
      </form>
    {/key}
    {#if pendingMigration}
      <p class="warning" role="status">
        <span>
          已将「{pendingMigration.src}」译法更新为「{pendingMigration.newDst}」
        </span>
        <Button size="sm" onclick={() => {
          const m = pendingMigration;
          pendingMigration = null;
          previewGlossaryMigration({ ...m, scope: 'open' });
        }}>预览迁移旧译文</Button>
      </p>
    {/if}
    {#if segment === 'snippets'}
      <p class="hint">输入缩写后按 <kbd>{SUGGEST_SHORTCUT}</kbd> 展开；同名片段以项目设置为准。</p>
    {/if}
    {#if entries[segment].length}
      <ul class="entry-list">
        {#each entries[segment] as [src, dst] (src)}
          <li class="entry">
            <span class="source">{src}</span>
            <span class="translation">{dst}</span>
            <Button size="sm" variant="ghost" iconOnly ariaLabel={`删除 ${src}`} title="删除" onclick={() => actions.remove(src)}>
              <Icon name="x" size={14} />
            </Button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="hint empty">{actions.empty}可在上方添加。</p>
    {/if}
  {/if}
</section>

<Dialog open={pasteOpen} title="批量粘贴导入" description={glossaryState.scopeLabel} onclose={closePasteImport}>
  <div class="paste-fields">
    <Segmented options={pasteKinds} value={pasteKind} ariaLabel="导入分类" onchange={(id) => (pasteKind = id)} />
    <label>
      每行一对原文和译文
      <textarea rows="7" bind:value={pasteText} data-autofocus disabled={importingPaste}
        placeholder={pasteExample}></textarea>
    </label>
    <p class="hint" role="status">可导入 {pastePreview.count} 条 · 跳过 {pastePreview.skipped} 行</p>
  </div>
  {#snippet footer()}
    <Button size="sm" onclick={closePasteImport} disabled={importingPaste}>取消</Button>
    <Button size="sm" variant="primary" onclick={commitPasteImport} busy={importingPaste}
      disabled={glossaryState.loading || !pastePreview.count}>确认导入</Button>
  {/snippet}
</Dialog>

{#snippet personaCard(speaker, persona, draft = false)}
  <form class="persona" onsubmit={(event) => savePersona(event, speaker, draft)}>
    <header class="persona-head">
      <h3>{persona.displayName ? `${persona.displayName}（${speaker}）` : speaker}</h3>
      <Button size="sm" variant="ghost" iconOnly ariaLabel={draft ? '取消新增人设' : `删除 ${speaker} 的人设`}
        title={draft ? '取消新增' : '删除人设'} onclick={() => {
          if (draft) pendingPersona = null;
          else void removePersonaEntry(speaker);
        }}>
        <Icon name="x" size={14} />
      </Button>
    </header>
    <div class="persona-fields">
      {#each PERSONA_FIELDS as { key, label, hint, max } (key)}
        <label>
          {label}
          <input name={key} type="text" value={persona?.[key] ?? ''} placeholder={hint} maxlength={max} />
        </label>
      {/each}
    </div>
    <div class="persona-footer">
      <Button size="sm" type="submit">保存人设</Button>
    </div>
  </form>
{/snippet}

<style>
  .glossary { display: grid; min-width: 0; gap: var(--sp-3); padding: var(--sp-4); background: var(--surface-panel); color: var(--ink); font-size: var(--fs-body); }
  .toolbar { display: grid; gap: var(--sp-2); }
  h2, h3 { margin: 0; color: var(--ink-hi); font-size: var(--fs-body); overflow-wrap: anywhere; }
  .actions, .transfer-actions { display: flex; align-items: flex-start; flex-wrap: wrap; gap: var(--sp-2); }
  summary { display: flex; align-items: center; gap: var(--sp-1); padding: var(--sp-1) var(--sp-2); border: 1px solid var(--border-soft); border-radius: var(--r-sm); background: var(--surface-base); color: var(--ink); font-size: var(--fs-caption); cursor: pointer; }
  summary::-webkit-details-marker { display: none; }
  .transfer-actions { margin-top: var(--sp-2); padding: var(--sp-1); border: 1px solid var(--border-soft); border-radius: var(--r-sm); background: var(--surface-overlay); }
  .segments { min-width: 0; overflow-x: auto; padding: var(--sp-1) 0; }
  .segments :global(.seg-badge) { padding-inline: var(--sp-1); border-radius: var(--r-pill); background: var(--surface-base); font-variant-numeric: tabular-nums; }
  .pair-form, .entry { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; align-items: center; gap: var(--sp-2); }
  .single-form { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: var(--sp-2); }
  input:not([type='file']), textarea { box-sizing: border-box; width: 100%; min-width: 0; padding: var(--sp-1) var(--sp-2); border: 1px solid var(--border-strong); border-radius: var(--r-sm); background: var(--surface-canvas); color: var(--ink-hi); font: inherit; }
  input::placeholder, textarea::placeholder { color: var(--ink-dim); }
  input:focus-visible, textarea:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .paste-fields, .paste-fields label { display: grid; gap: var(--sp-2); color: var(--ink-mid); font-size: var(--fs-body); }
  .paste-fields textarea { resize: vertical; }
  .entry-list { margin: 0; padding: 0; list-style: none; border-top: 1px solid var(--border-hair); }
  .entry { border-bottom: 1px solid var(--border-hair); padding: var(--sp-2) 0; overflow-wrap: anywhere; }
  .source { color: var(--ink-orig); }
  .translation { color: var(--ink-trans); white-space: pre-wrap; }
  .hint { margin: 0; color: var(--ink-dim); font-size: var(--fs-caption); line-height: 1.5; }
  .empty { padding: var(--sp-3); border: 1px dashed var(--border-soft); border-radius: var(--r-md); }
  .warning { display: flex; align-items: flex-start; gap: var(--sp-2); margin: 0; padding: var(--sp-3); border: 1px solid var(--st-pending); border-radius: var(--r-md); background: var(--surface-base); color: var(--st-pending); font-size: var(--fs-caption); line-height: 1.5; }
  .warning span { flex: 1; }
  .persona { display: grid; gap: var(--sp-2); padding: var(--sp-3); border: 1px solid var(--border-soft); border-radius: var(--r-md); background: var(--surface-base); }
  .persona-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); }
  .persona-head h3 { color: var(--ink-speaker); }
  .persona-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-2); }
  .persona-fields label { display: grid; gap: var(--sp-1); color: var(--ink-mid); font-size: var(--fs-caption); }
  .persona-fields label:last-child { grid-column: 1 / -1; }
  .persona-footer { justify-self: end; }
</style>
