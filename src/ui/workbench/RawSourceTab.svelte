<script>
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
  import Segmented from '../primitives/Segmented.svelte';
  import { buildRawDocumentView, filterRawLines, nearestMappedRow } from '../../core/raw-source.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import { requestJumpToRow } from '../../state/editor.svelte.js';
  import { addIgnorePrefixToOfflineRule, openWizardWithRawSample } from '../../state/format-wizard.svelte.js';
  import { reparseActiveDocumentWithRules } from '../../services/document-service.js';
  import { confirmDialog } from '../../state/dialogs.svelte.js';
  import { toast } from '../../state/toast.svelte.js';

  const MAX_RENDER_LINES = 600;

  let viewMode = $state('current'); // 'current' | 'all' | 'unmatched'
  let query = $state('');
  let includeIgnored = $state(false);
  let showContext = $state(true);

  const doc = $derived.by(() => {
    void documentsStore.structureVersion;
    void documentsStore.listVersion;
    return documentsStore.active;
  });
  const activeRowIndex = $derived(documentsStore.activeRowIndex);

  const rawView = $derived.by(() => {
    void documentsStore.structureVersion;
    return buildRawDocumentView(doc);
  });

  const activeEntry = $derived(
    doc && activeRowIndex >= 0 ? (rawView.rowMap[activeRowIndex] || null) : null,
  );

  const contextLines = $derived.by(() => {
    if (!activeEntry || !activeEntry.startLine || !rawView.lines.length) return [];
    const pad = showContext ? 2 : 0;
    const from = Math.max(1, activeEntry.startLine - pad);
    const to = Math.min(rawView.lines.length, activeEntry.endLine + pad);
    return rawView.lines.slice(from - 1, to);
  });

  const modeOptions = $derived([
    { id: 'current', label: '当前行原句' },
    { id: 'all', label: `全文原始行 (${rawView.totalLines})` },
    { id: 'unmatched', label: `未规则化 (${rawView.unmatchedLines.length})` },
  ]);

  const filteredLines = $derived.by(() => {
    if (viewMode === 'current') return [];
    return filterRawLines(rawView.lines, {
      mode: viewMode,
      query,
      includeIgnored,
    });
  });

  const displayLines = $derived(filteredLines.slice(0, MAX_RENDER_LINES));

  const KIND_LABELS = {
    source: '原文',
    target: '译文',
    unmatched: '未规则化',
    ignored: '忽略',
    comment: '注释',
    blank: '空行',
    raw: '原始',
  };

  function copyRawText(text, label = '原始文本') {
    if (!text) return;
    navigator.clipboard?.writeText(text).then(
      () => toast.success(`已复制${label}`),
      () => toast.warning('剪贴板不可用，请手动选中复制'),
    );
  }

  function jumpToRow(rowIndex) {
    if (!doc || !Number.isInteger(rowIndex) || rowIndex < 0) return;
    requestJumpToRow(rowIndex, { docId: doc.id, center: true, focus: true });
  }

  function jumpFromLine(ln) {
    if (!doc || !ln) return;
    const target = Number.isInteger(ln.rowIndex) ? ln.rowIndex : nearestMappedRow(rawView.lines, ln.line);
    if (target >= 0) {
      jumpToRow(target);
    } else {
      toast.info('当前文档没有可定位的已解析段落');
    }
  }

  function guessIgnorePrefix(text) {
    const trimmed = String(text || '').trim();
    const m = /^([@#*;/%]+|[A-Za-z_][A-Za-z0-9_]{0,16}:?)/.exec(trimmed);
    return m ? m[1] : trimmed.slice(0, 8);
  }

  async function ignoreUnmatchedLine(ln) {
    if (!doc?.offlineRule?.name || !ln?.text) return;
    const prefix = guessIgnorePrefix(ln.text);
    if (!prefix) return;
    const ok = await confirmDialog({
      title: '添加忽略指令前缀',
      message: `将「${prefix}」加入离线格式规则「${doc.offlineRule.name}」的忽略前缀列表，并立即重解析当前文档？\n\n原始行预览：${ln.text}`,
      confirmLabel: '确认添加并重解析',
      cancelLabel: '取消',
    });
    if (!ok) return;
    const added = await addIgnorePrefixToOfflineRule(doc.offlineRule.name, prefix);
    if (added) await reparseActiveDocumentWithRules(doc);
  }
</script>

<section class="tab" aria-label="原始未规则化文本查看器">
  <header class="toolbar">
    <Segmented
      options={modeOptions}
      value={viewMode}
      ariaLabel="原始文本视图模式"
      onchange={(id) => (viewMode = id)}
    />

    {#if viewMode === 'current'}
      <label class="toggle">
        <input type="checkbox" bind:checked={showContext} />
        <span>显示前后 2 行原始上下文</span>
      </label>
      {#if activeEntry?.rawBlock}
        <Button size="sm" variant="ghost" onclick={() => copyRawText(activeEntry.rawBlock, '当前行原始片段')}>
          <Icon name="copy" size={13} />
          <span>复制原句</span>
        </Button>
      {/if}
    {:else}
      <input
        class="filter-input"
        type="search"
        bind:value={query}
        placeholder="筛选原始文本或行号…"
        aria-label="筛选原始文本"
      />
      {#if viewMode === 'unmatched'}
        <label class="toggle">
          <input type="checkbox" bind:checked={includeIgnored} />
          <span>含注释/忽略行 ({rawView.ignoredLines.length})</span>
        </label>
      {/if}
      {#if doc?.rawText}
        <Button size="sm" variant="ghost" onclick={() => copyRawText(doc.rawText, '全文原始文本')}>
          <Icon name="copy" size={13} />
          <span>复制全文</span>
        </Button>
      {/if}
    {/if}
  </header>

  <div class="body">
    {#if !doc}
      <p class="empty">打开脚本后，可在此查看原文件未经规则拆分的原始句子与未识别行。</p>
    {:else if viewMode === 'current'}
      {#if !activeEntry}
        <p class="empty">请先在编辑舞台选中任意一行，即可查看该行在原脚本中的未规则化原文。</p>
      {:else}
        <div class="current-wrap">
          <div class="current-meta">
            <span class="meta-badge tabular">译稿第 {activeRowIndex + 1} 行</span>
            {#if activeEntry.startLine}
              <span class="meta-badge tabular">
                原文件 L{activeEntry.startLine}{activeEntry.endLine > activeEntry.startLine ? `–L${activeEntry.endLine}` : ''}
              </span>
            {/if}
            {#if doc.offlineRule?.name}
              <span class="meta-badge">规则：{doc.offlineRule.name}</span>
            {/if}
            <div class="nav-btns">
              <Button
                size="sm"
                variant="ghost"
                disabled={activeRowIndex <= 0}
                onclick={() => jumpToRow(activeRowIndex - 1)}
              >
                上一行
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={activeRowIndex >= (doc.paras?.length || 1) - 1}
                onclick={() => jumpToRow(activeRowIndex + 1)}
              >
                下一行
              </Button>
            </div>
          </div>

          {#if contextLines.length}
            <div class="code-list" role="region" aria-label="当前行在原文件中的位置">
              {#each contextLines as ln (ln.line)}
                {@const isSelf = ln.line >= activeEntry.startLine && ln.line <= activeEntry.endLine}
                <div class="raw-line" class:is-active={isSelf} class:is-unmatched={ln.kind === 'unmatched'}>
                  <span class="ln-no tabular">{ln.line}</span>
                  <span class="ln-kind kind--{ln.kind}">{KIND_LABELS[ln.kind] || ln.kind}</span>
                  <code class="ln-text" lang="ja">{ln.text || ' '}</code>
                </div>
              {/each}
            </div>
          {:else}
            <pre class="raw-pre" lang="ja">{activeEntry.rawBlock}</pre>
          {/if}
        </div>
      {/if}
    {:else if displayLines.length === 0}
      <p class="empty">
        {#if viewMode === 'unmatched' && !query}
          当前脚本没有未规则化/未识别的原始行，所有有效内容都已进入编辑区。
        {:else}
          没有匹配「{query}」的原始行。
        {/if}
      </p>
    {:else}
      <div class="code-list" role="list" aria-label="原文件原始行列表">
        {#each displayLines as ln (ln.line)}
          {@const isSelf = activeEntry && ln.line >= activeEntry.startLine && ln.line <= activeEntry.endLine}
          <div class="raw-row-wrap">
            <button
              type="button"
              class="raw-line clickable"
              class:is-active={isSelf}
              class:is-unmatched={ln.kind === 'unmatched'}
              title={Number.isInteger(ln.rowIndex) ? `点击跳到译稿第 ${ln.rowIndex + 1} 行` : '点击跳到附近已解析行'}
              onclick={() => jumpFromLine(ln)}
            >
              <span class="ln-no tabular">{ln.line}</span>
              <span class="ln-kind kind--{ln.kind}">{KIND_LABELS[ln.kind] || ln.kind}</span>
              <code class="ln-text" lang="ja">{ln.text || ' '}</code>
            </button>
            {#if ln.kind === 'unmatched'}
              <div class="unmatched-ops">
                <Button size="sm" variant="ghost" onclick={() => openWizardWithRawSample(doc.rawText)}>
                  向导补标
                </Button>
                {#if doc.offlineRule?.name}
                  <Button size="sm" variant="ghost" onclick={() => void ignoreUnmatchedLine(ln)}>
                    设为忽略前缀
                  </Button>
                {/if}
              </div>
            {/if}
          </div>
        {/each}
      </div>
      {#if filteredLines.length > MAX_RENDER_LINES}
        <p class="more-note">
          当前共 {filteredLines.length} 行，已展示前 {MAX_RENDER_LINES} 行；输入关键词或行号可精确筛选。
        </p>
      {/if}
    {/if}
  </div>
</section>

<style>
  .tab {
    height: 100%;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }

  .toolbar {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    flex-wrap: wrap;
    padding: 6px var(--sp-3);
    border-bottom: 1px solid var(--border-hair);
    background: var(--surface-base);
    flex-shrink: 0;
  }

  .filter-input {
    min-width: 180px;
    max-width: 280px;
    height: 28px;
    padding: 0 10px;
    border-radius: var(--r-sm);
    border: 1px solid var(--border-soft);
    background: var(--surface-raised);
    color: var(--ink-hi);
    font-size: var(--fs-caption);
  }

  .toggle {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-caption);
    color: var(--ink-mid);
    user-select: none;
    cursor: pointer;
  }

  .body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: var(--sp-2) var(--sp-3);
  }

  .empty {
    margin: 18px 0;
    text-align: center;
    color: var(--ink-dim);
    font-size: var(--fs-body);
  }

  .current-wrap {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .current-meta {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .meta-badge {
    padding: 2px 8px;
    border-radius: var(--r-pill);
    background: var(--surface-raised);
    border: 1px solid var(--border-hair);
    color: var(--ink-mid);
    font-size: var(--fs-caption);
  }

  .nav-btns {
    margin-left: auto;
    display: flex;
    gap: 4px;
  }

  .code-list {
    display: flex;
    flex-direction: column;
    border: 1px solid var(--border-hair);
    border-radius: var(--r-sm);
    background: var(--surface-canvas);
    overflow: hidden;
  }

  .raw-line {
    width: 100%;
    display: flex;
    align-items: baseline;
    gap: 10px;
    padding: 4px 10px;
    border: 0;
    border-bottom: 1px solid var(--border-hair);
    background: transparent;
    color: var(--ink-hi);
    text-align: left;
    font: inherit;
  }

  .raw-line:last-child {
    border-bottom: 0;
  }

  .raw-line.clickable {
    cursor: pointer;
  }

  .raw-line.clickable:hover {
    background: var(--ov-hover);
  }

  .raw-line.is-active {
    background: var(--accent-soft);
  }

  .raw-line.is-unmatched {
    background: var(--st-pending-bg);
  }

  .ln-no {
    width: 44px;
    flex-shrink: 0;
    text-align: right;
    color: var(--ink-dim);
    font-size: var(--fs-caption);
    font-family: var(--font-mono);
  }

  .ln-kind {
    width: 58px;
    flex-shrink: 0;
    text-align: center;
    padding: 1px 4px;
    border-radius: var(--r-xs);
    font-size: var(--fs-caption);
    border: 1px solid var(--border-hair);
    color: var(--ink-mid);
    background: var(--surface-raised);
  }

  .kind--unmatched {
    color: var(--st-pending);
    border-color: var(--st-pending-bd);
    background: var(--st-pending-bg);
  }

  .kind--source {
    color: var(--ink-orig);
  }

  .kind--target {
    color: var(--accent);
  }

  .ln-text {
    flex: 1;
    min-width: 0;
    font-family: var(--font-mono);
    font-size: var(--fs-body);
    line-height: 1.55;
    white-space: pre-wrap;
    word-break: break-all;
    color: var(--ink-hi);
  }

  .raw-pre {
    margin: 0;
    padding: 10px 12px;
    border-radius: var(--r-sm);
    border: 1px solid var(--border-hair);
    background: var(--surface-canvas);
    font-family: var(--font-mono);
    font-size: var(--fs-body);
    line-height: 1.6;
    white-space: pre-wrap;
    word-break: break-all;
    color: var(--ink-hi);
  }

  .more-note {
    margin: 8px 0 0;
    font-size: var(--fs-caption);
    color: var(--ink-dim);
    text-align: center;
  }

  .raw-row-wrap {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .unmatched-ops {
    display: flex;
    align-items: center;
    gap: 6px;
    padding-left: 52px;
  }
</style>
