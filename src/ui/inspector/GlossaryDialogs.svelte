<script>
  import Dialog from '../primitives/Dialog.svelte';
  import Button from '../primitives/Button.svelte';
  import { extractSpeakerHabits } from '../../core/glossary-extract.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import {
    glossaryState,
    commitExtractedCandidates,
    addTermEntry,
  } from '../../state/glossary.svelte.js';

  // 候选提取编辑列表（不用 Map/Set，遵守 Svelte 5 响应式与 ESLint 规范）
  let speakerRows = $state([]);
  let termRows = $state([]);

  // 快捷加入术语弹窗（译名刻意留空，防止把词典释义误存为译名）
  let quickSrc = $state('');
  let quickDst = $state('');

  $effect(() => {
    if (glossaryState.extractOpen) {
      const habits = extractSpeakerHabits(documentsStore.active?.paras || []);
      speakerRows = (glossaryState.extractCandidates.speakers || []).map((item) => {
        const h = habits[item.src];
        const habitLabel = h
          ? [h.topPronoun ? `自称 ${h.topPronoun}(${h.pronounCount})` : '', `${h.register}`].filter(Boolean).join(' · ')
          : '';
        return {
          src: item.src,
          count: item.count,
          sample: item.sample || '',
          habitLabel,
          checked: false,
          dst: '',
        };
      });
      termRows = (glossaryState.extractCandidates.terms || []).map((item) => ({
        src: item.src,
        count: item.count,
        sample: item.sample || '',
        checked: false,
        dst: '',
      }));
    }
  });

  $effect(() => {
    if (glossaryState.quickAddOpen) {
      quickSrc = glossaryState.quickAddSrc || '';
      quickDst = '';
    }
  });

  const allSpeakersChecked = $derived(
    speakerRows.length > 0 && speakerRows.every((r) => r.checked),
  );
  const allTermsChecked = $derived(
    termRows.length > 0 && termRows.every((r) => r.checked),
  );

  function toggleAllSpeakers(checked) {
    speakerRows = speakerRows.map((r) => ({ ...r, checked }));
  }

  function toggleAllTerms(checked) {
    termRows = termRows.map((r) => ({ ...r, checked }));
  }

  async function applyExtracted() {
    const selectedSpeakers = speakerRows.filter((r) => r.checked && r.dst.trim());
    const selectedTerms = termRows.filter((r) => r.checked && r.dst.trim());
    await commitExtractedCandidates(selectedSpeakers, selectedTerms);
  }

  async function saveQuickTerm(e) {
    e?.preventDefault?.();
    const ok = await addTermEntry(quickSrc, quickDst);
    if (ok) glossaryState.quickAddOpen = false;
  }
</script>

<!-- 1. 说话人与高频片假名候选提取弹窗 -->
<Dialog
  open={glossaryState.extractOpen}
  title="提取说话人与高频片假名"
  description="勾选条目并填写中文译名后一键加入术语表；未填译名的条目会自动跳过。"
  width={680}
  onclose={() => (glossaryState.extractOpen = false)}
>
  <div class="extract-grid">
    <section class="ex-section">
      <header class="ex-head">
        <h4>说话人（加入人名表）<em class="tabular">{speakerRows.length}</em></h4>
        {#if speakerRows.length > 0}
          <label class="check">
            <input
              type="checkbox"
              checked={allSpeakersChecked}
              onchange={(e) => toggleAllSpeakers(e.currentTarget.checked)}
            />
            <span>全选</span>
          </label>
        {/if}
      </header>
      {#if speakerRows.length === 0}
        <p class="empty">当前脚本中未发现尚未收录的新说话人。</p>
      {:else}
        <div class="ex-list">
          {#each speakerRows as row, idx (row.src)}
            <div class="ex-row">
              <input
                type="checkbox"
                checked={row.checked}
                aria-label="勾选说话人 {row.src}"
                onchange={(e) => {
                  speakerRows[idx].checked = e.currentTarget.checked;
                }}
              />
              <div class="ex-info">
                <div class="ex-top">
                  <strong lang="ja">{row.src}</strong>
                  <span class="cnt tabular">×{row.count}</span>
                  {#if row.habitLabel}
                    <small class="habit-tag">{row.habitLabel}</small>
                  {/if}
                </div>
                {#if row.sample}
                  <small class="sample" lang="ja">{row.sample}</small>
                {/if}
              </div>
              <input
                class="dst-in"
                type="text"
                placeholder="中文译名…"
                value={row.dst}
                aria-label="{row.src} 的中文译名"
                oninput={(e) => {
                  const val = e.currentTarget.value;
                  speakerRows[idx].dst = val;
                  if (val.trim()) speakerRows[idx].checked = true;
                }}
              />
            </div>
          {/each}
        </div>
      {/if}
    </section>

    <section class="ex-section">
      <header class="ex-head">
        <h4>高频片假名（加入词条表）<em class="tabular">{termRows.length}</em></h4>
        {#if termRows.length > 0}
          <label class="check">
            <input
              type="checkbox"
              checked={allTermsChecked}
              onchange={(e) => toggleAllTerms(e.currentTarget.checked)}
            />
            <span>全选</span>
          </label>
        {/if}
      </header>
      {#if termRows.length === 0}
        <p class="empty">未发现达到频次阈值的新片假名候选。</p>
      {:else}
        <div class="ex-list">
          {#each termRows as row, idx (row.src)}
            <div class="ex-row">
              <input
                type="checkbox"
                checked={row.checked}
                aria-label="勾选片假名 {row.src}"
                onchange={(e) => {
                  termRows[idx].checked = e.currentTarget.checked;
                }}
              />
              <div class="ex-info">
                <div class="ex-top">
                  <strong lang="ja">{row.src}</strong>
                  <span class="cnt tabular">×{row.count}</span>
                </div>
                {#if row.sample}
                  <small class="sample" lang="ja">{row.sample}</small>
                {/if}
              </div>
              <input
                class="dst-in"
                type="text"
                placeholder="约定译文…"
                value={row.dst}
                aria-label="{row.src} 的译文"
                oninput={(e) => {
                  const val = e.currentTarget.value;
                  termRows[idx].dst = val;
                  if (val.trim()) termRows[idx].checked = true;
                }}
              />
            </div>
          {/each}
        </div>
      {/if}
    </section>
  </div>

  {#snippet footer()}
    <Button variant="ghost" size="sm" onclick={() => (glossaryState.extractOpen = false)}>
      取消
    </Button>
    <Button variant="primary" size="sm" onclick={applyExtracted}>
      加入术语表
    </Button>
  {/snippet}
</Dialog>

<!-- 2. 词典卡片一键加入术语表弹窗（译名留空防误填释义） -->
<Dialog
  open={glossaryState.quickAddOpen}
  title="加入术语表"
  description="词典释义仅作参考，请亲自填写你希望统一使用的中文译名。"
  width={460}
  onclose={() => (glossaryState.quickAddOpen = false)}
>
  <form id="quickTermForm" class="quick-form" onsubmit={saveQuickTerm}>
    <label class="field">
      <span>原文词条</span>
      <input type="text" bind:value={quickSrc} required autocomplete="off" />
    </label>
    {#if glossaryState.quickAddHint}
      <div class="ref-box">
        <div class="ref-head">
          <span class="ref-label">词典释义参考</span>
          <Button
            size="sm"
            variant="ghost"
            onclick={() => {
              const first = String(glossaryState.quickAddHint || '').split(/[；;。，,\n/]/)[0]?.trim();
              if (first) quickDst = first;
            }}
          >采用首项释义</Button>
        </div>
        <p>{glossaryState.quickAddHint}</p>
      </div>
    {/if}
    <label class="field">
      <span>约定中文译名</span>
      <input
        type="text"
        bind:value={quickDst}
        placeholder="输入译文（刻意不预填释义）…"
        data-autofocus="true"
        required
        autocomplete="off"
      />
    </label>
  </form>
  {#snippet footer()}
    <Button variant="ghost" size="sm" onclick={() => (glossaryState.quickAddOpen = false)}>
      取消
    </Button>
    <Button variant="primary" size="sm" type="submit" onclick={saveQuickTerm} disabled={!quickSrc.trim() || !quickDst.trim()}>
      保存词条
    </Button>
  {/snippet}
</Dialog>

<style>
  .extract-grid {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
  }

  .ex-section {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }

  .ex-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .ex-head h4 {
    margin: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--fs-body);
    color: var(--ink-hi);
  }

  .ex-head em {
    font-style: normal;
    font-size: var(--fs-caption);
    color: var(--ink-mid);
  }

  .check {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-caption);
    color: var(--ink-mid);
    cursor: pointer;
  }

  .ex-list {
    max-height: 220px;
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-right: 4px;
  }

  .ex-row {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) 160px;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border-radius: var(--r-sm);
    border: 1px solid var(--border-hair);
    background: var(--surface-panel);
  }

  .ex-info {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .habit-tag {
    font-size: var(--fs-caption);
    color: var(--accent);
    background: var(--accent-soft);
    padding: 0 5px;
    border-radius: var(--r-xs);
  }

  .ex-top {
    display: flex;
    align-items: baseline;
    gap: 6px;
  }

  .ex-top strong {
    font-size: var(--fs-body);
    color: var(--ink-hi);
  }

  .cnt {
    font-size: var(--fs-caption);
    color: var(--ink-dim);
  }

  .sample {
    font-size: var(--fs-caption);
    color: var(--ink-mid);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dst-in {
    height: 28px;
    padding: 0 8px;
    border-radius: var(--r-sm);
    border: 1px solid var(--border-soft);
    background: var(--surface-raised);
    color: var(--ink-hi);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
  }

  .empty {
    margin: 0;
    font-size: var(--fs-caption);
    color: var(--ink-dim);
  }

  .quick-form {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .field span {
    font-size: var(--fs-caption);
    font-weight: 500;
    color: var(--ink-mid);
  }

  .field input {
    height: 32px;
    padding: 0 10px;
    border-radius: var(--r-sm);
    border: 1px solid var(--border-soft);
    background: var(--surface-raised);
    color: var(--ink-hi);
    font-family: var(--font-ui);
    font-size: var(--fs-body);
  }

  .ref-box {
    padding: 8px 10px;
    border-radius: var(--r-sm);
    border: 1px solid var(--border-hair);
    background: var(--surface-panel);
  }

  .ref-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 4px;
  }

  .ref-label {
    display: block;
    font-size: var(--fs-caption);
    color: var(--ink-dim);
  }

  .ref-box p {
    margin: 0;
    font-size: var(--fs-caption);
    color: var(--ink-mid);
    line-height: 1.55;
    max-height: 96px;
    overflow: auto;
  }
</style>
