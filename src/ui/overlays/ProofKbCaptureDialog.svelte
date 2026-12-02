<script>
  import Dialog from '../primitives/Dialog.svelte';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
  import Segmented from '../primitives/Segmented.svelte';
  import {
    KB_PRESET_TAGS,
    KB_TYPE_LABELS,
    cleanStringList,
  } from '../../core/proof-kb.js';
  import { workspace } from '../../state/workspace.svelte.js';
  import {
    closeKbCapture,
    proofKbState,
    saveKbDraft,
  } from '../../state/proof-kb.svelte.js';
  import { platform } from '../../platform/adapter.js';

  const typeOptions = [
    { id: 'case', label: KB_TYPE_LABELS.case },
    { id: 'pattern', label: KB_TYPE_LABELS.pattern },
    { id: 'pitfall', label: KB_TYPE_LABELS.pitfall },
  ];

  const isDesktop = platform.isDesktop();

  let type = $state('case');
  let title = $state('');
  let project = $state('');
  let route = $state('');
  let character = $state('');
  let original = $state('');
  let before = $state('');
  let after = $state('');
  let note = $state('');
  let triggersText = $state('');
  let antiPattern = $state('');
  let antiPatternEnabled = $state(false);
  let selectedTags = $state([]);
  let customTag = $state('');
  let syncObsidian = $state(false);
  let openObsidian = $state(false);
  let rowAnnotations = $state([]);
  let beforeSource = $state('');
  let location = $state('');
  let sourceDoc = $state('');
  let sourceKind = $state('row');
  let context = $state('');
  let lastDraftRef = null;

  $effect(() => {
    if (!workspace.kbCaptureOpen) {
      lastDraftRef = null;
      return;
    }
    const d = proofKbState.captureDraft;
    if (!d || d === lastDraftRef) return;
    lastDraftRef = d;
    type = d.type || 'case';
    title = d.title || '';
    project = d.project || '';
    route = d.route || '';
    character = d.character || '';
    original = d.original || '';
    before = d.before || '';
    after = d.after || '';
    note = d.note || '';
    triggersText = Array.isArray(d.triggers) ? d.triggers.join(', ') : '';
    antiPattern = d.antiPattern || '';
    antiPatternEnabled = !!d.antiPatternEnabled;
    selectedTags = Array.isArray(d.tags) ? d.tags.slice() : [];
    customTag = '';
    syncObsidian = false;
    openObsidian = false;
    rowAnnotations = Array.isArray(d.rowAnnotations) ? d.rowAnnotations : [];
    beforeSource = d.beforeSource || '';
    location = d.location || '';
    sourceDoc = d.sourceDoc || '';
    sourceKind = d.sourceKind || 'row';
    context = d.context || '';
  });

  function toggleTag(tag) {
    if (selectedTags.includes(tag)) {
      selectedTags = selectedTags.filter((t) => t !== tag);
    } else if (selectedTags.length < 20) {
      selectedTags = [...selectedTags, tag];
    }
  }

  function appendAnnotationToNote(text) {
    if (!text) return;
    note = note.trim() ? `${note.trim()}\n${text}` : text;
  }

  async function submit(downloadOnly = false) {
    if (proofKbState.saving) return;
    const extraTags = cleanStringList(customTag, { maxItems: 10, maxLen: 40 });
    const allTags = cleanStringList([...selectedTags, ...extraTags], { maxItems: 20, maxLen: 40 });
    const triggers = cleanStringList(triggersText, { maxItems: 12, maxLen: 60 });
    const saved = await saveKbDraft(
      {
        type,
        title,
        project,
        route,
        character,
        location,
        sourceDoc,
        sourceKind,
        original,
        before,
        after,
        note,
        context,
        triggers,
        antiPattern,
        antiPatternEnabled: Boolean(antiPattern.trim() && antiPatternEnabled),
        tags: allTags,
        status: 'pending',
      },
      {
        syncObsidian: downloadOnly || syncObsidian,
        downloadOnly,
        openObsidian: !downloadOnly && openObsidian,
      },
    );
    if (saved) closeKbCapture();
  }

  function handleFormKeydown(e) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      void submit(false);
    }
  }
</script>

<Dialog
  open={workspace.kbCaptureOpen}
  title="收入校对译注库"
  description={location ? `${location} · 按 Ctrl+Enter 快速保存` : '沉淀改译案例、地道句式与避坑规范（Ctrl+Enter 快速保存）'}
  width={660}
  onclose={closeKbCapture}
>
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <form class="capture-form" onsubmit={(e) => { e.preventDefault(); void submit(false); }} onkeydown={handleFormKeydown}>
    <div class="top-row">
      <Segmented options={typeOptions} value={type} ariaLabel="译注类型" onchange={(id) => (type = id)} />
      {#if beforeSource}
        <span class="src-pill">改前来源：{beforeSource}</span>
      {/if}
    </div>

    <div class="grid-2">
      <label>
        <span>作品名（按目录自动记忆）</span>
        <input type="text" list="kb-recent-projects" bind:value={project} placeholder="如：白昼梦的青之旅" />
        <datalist id="kb-recent-projects">
          {#each proofKbState.recentProjects as name (name)}
            <option value={name}></option>
          {/each}
        </datalist>
      </label>
      <div class="grid-2-tight">
        <label>
          <span>路线 / 章节（可选）</span>
          <input type="text" bind:value={route} placeholder="共通线 / 角色线" />
        </label>
        <label>
          <span>说话人（可选）</span>
          <input type="text" bind:value={character} placeholder="角色名" />
        </label>
      </div>
    </div>

    <label>
      <span>日文原文{type === 'case' ? ' *' : '（例句，可选）'}</span>
      <textarea rows="2" lang="ja" bind:value={original} placeholder="日文原句"></textarea>
    </label>

    {#if type === 'case'}
      <div class="grid-2">
        <label>
          <span>改前译文 / 机翻初稿（可空）</span>
          <textarea rows="2" bind:value={before} placeholder="留空表示直接收藏优秀译句"></textarea>
        </label>
        <label>
          <span>采用译文 *</span>
          <textarea rows="2" bind:value={after} placeholder="润色定稿后的中文译文"></textarea>
        </label>
      </div>
    {:else if type === 'pattern'}
      <div class="grid-2">
        <label>
          <span>触发词（逗号分隔，命中原文自动提示）</span>
          <input type="text" lang="ja" bind:value={triggersText} data-autofocus placeholder="如：さすがに, わけじゃない" />
        </label>
        <label>
          <span>常用参考译法</span>
          <input type="text" bind:value={after} placeholder="如：不愧是… / 倒也不是说…" />
        </label>
      </div>
    {:else}
      <div class="grid-2">
        <label>
          <span>触发词（原文出现时提醒，逗号分隔）</span>
          <input type="text" lang="ja" bind:value={triggersText} data-autofocus placeholder="如：大丈夫, やっぱり" />
        </label>
        <label>
          <span>易错反例词（可选，译文出现时温和提示）</span>
          <div class="anti-row">
            <input type="text" bind:value={antiPattern} placeholder="如：没关系" />
            <label class="inline-check" title="启用后，仅当原文命中触发词且译文含反例词时在语境侧栏温和提示">
              <input type="checkbox" bind:checked={antiPatternEnabled} disabled={!antiPattern.trim()} />
              <span>提醒</span>
            </label>
          </div>
        </label>
      </div>
    {/if}

    <label>
      <span>心得与处理原则{type === 'pitfall' ? ' *' : ''}</span>
      <textarea rows="3" bind:value={note} data-autofocus={type === 'case' ? true : undefined} placeholder="为什么这样改？什么语境下适用？"></textarea>
    </label>

    {#if rowAnnotations.length}
      <div class="anno-picks">
        <span class="sub-label">点击引用当前行批注：</span>
        {#each rowAnnotations as a, idx (a.id || idx)}
          <button type="button" class="anno-chip" onclick={() => appendAnnotationToNote(a.text)}>
            + {a.text.slice(0, 40)}{a.text.length > 40 ? '…' : ''}
          </button>
        {/each}
      </div>
    {/if}

    {#if type === 'case'}
      <label>
        <span>触发词（可选，填关键词以便以后遇到自动弹出此案例）</span>
        <input type="text" lang="ja" bind:value={triggersText} placeholder="用逗号分隔，如：気が置けない, まんざらでもない" />
      </label>
    {/if}

    <div class="tags-block">
      <span class="sub-label">标签</span>
      <div class="tag-chips" role="group" aria-label="快捷标签">
        {#each KB_PRESET_TAGS as tag (tag)}
          <button type="button" class="tag-chip" aria-pressed={selectedTags.includes(tag)} onclick={() => toggleTag(tag)}>
            {tag}
          </button>
        {/each}
      </div>
      <input type="text" bind:value={customTag} placeholder="补充自定义标签（逗号分隔）" />
    </div>

    <div class="sync-row">
      <label class="inline-check">
        <input type="checkbox" bind:checked={syncObsidian} />
        <span>同时导出到 Obsidian（`galnote: 1` 只创建不覆盖）</span>
      </label>
      {#if syncObsidian && isDesktop}
        <label class="inline-check">
          <input type="checkbox" bind:checked={openObsidian} />
          <span>导出后在 Obsidian 打开</span>
        </label>
      {/if}
    </div>
  </form>

  {#snippet footer()}
    <Button variant="ghost" size="sm" disabled={proofKbState.saving} onclick={closeKbCapture}>取消</Button>
    <Button variant="ghost" size="sm" disabled={proofKbState.saving} onclick={() => void submit(true)}>
      <Icon name="download" size={14} /> 保存并下载 MD
    </Button>
    <Button variant="primary" size="sm" busy={proofKbState.saving} onclick={() => void submit(false)}>
      <Icon name="bookmark" size={14} /> 收入译注库
    </Button>
  {/snippet}
</Dialog>

<style>
  .capture-form {
    display: grid;
    gap: var(--sp-3);
    font-size: var(--fs-body);
    color: var(--ink);
  }
  .top-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    flex-wrap: wrap;
  }
  .src-pill {
    padding: 2px 8px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--fs-caption);
  }
  .grid-2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-2);
  }
  .grid-2-tight {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-2);
  }
  label {
    display: grid;
    gap: 4px;
    min-width: 0;
  }
  label > span,
  .sub-label {
    font-size: var(--fs-caption);
    color: var(--ink-mid);
  }
  input[type='text'],
  textarea {
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    padding: 6px 8px;
    border: 1px solid var(--border-strong);
    border-radius: var(--r-sm);
    background: var(--surface-canvas);
    color: var(--ink-hi);
    font: inherit;
    resize: vertical;
  }
  input:focus-visible,
  textarea:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .anti-row {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
  }
  .inline-check {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-caption);
    color: var(--ink-mid);
    cursor: pointer;
    white-space: nowrap;
  }
  .inline-check input {
    margin: 0;
    accent-color: var(--accent);
  }
  .anno-picks {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .anno-chip {
    padding: 2px 8px;
    border: 1px dashed var(--border-strong);
    border-radius: var(--r-pill);
    background: var(--surface-base);
    color: var(--ink-mid);
    font-size: var(--fs-caption);
    cursor: pointer;
  }
  .anno-chip:hover {
    border-color: var(--accent-border);
    color: var(--accent);
  }
  .tags-block {
    display: grid;
    gap: 6px;
  }
  .tag-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .tag-chip {
    padding: 2px 9px;
    border: 1px solid var(--border-soft);
    border-radius: var(--r-pill);
    background: var(--surface-base);
    color: var(--ink-mid);
    font-size: var(--fs-caption);
    cursor: pointer;
  }
  .tag-chip[aria-pressed='true'] {
    border-color: var(--accent-border);
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 500;
  }
  .sync-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-3);
    padding-top: var(--sp-1);
    border-top: 1px solid var(--border-hair);
  }
  @media (max-width: 640px) {
    .grid-2,
    .grid-2-tight {
      grid-template-columns: 1fr;
    }
  }
</style>
