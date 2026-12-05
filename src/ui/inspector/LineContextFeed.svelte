<script>
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
  import { PERSONA_FIELDS } from '../../core/glossary.js';
  import { transValue } from '../../core/parsers.js';
  import { analyzeRowQA, termEntries } from '../../core/qa.js';
  import { scheduleDocAutosave } from '../../services/document-service.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import { glossaryState } from '../../state/glossary.svelte.js';
  import { settingsStore } from '../../state/settings.svelte.js';
  import { IS_NO_MT, mtState, translateSingleRow } from '../../state/mt.svelte.js';
  import { applyTmSuggestionToActiveRow, confirmTmDraft, harvestTmFromDoc, isTmReadyForDoc, tmState } from '../../state/tm.svelte.js';
  import { emptyTm } from '../../core/tm.js';
  import { KB_TYPE_LABELS, evaluatePitfallAlertsForTrans, matchKbForLine } from '../../core/proof-kb.js';
  import { openKbCaptureFromRow, openKbManager, proofKbState } from '../../state/proof-kb.svelte.js';
  import { workspace } from '../../state/workspace.svelte.js';
  import { toast } from '../../state/toast.svelte.js';
  import { buildLineContext } from './line-context.js';
  import { appCommands, currentCommandContext, shortcutHint, shortcutLabel, TM_SHORTCUT_COMMANDS } from '../../state/app-commands.js';
  import { isEditableElement } from '../../core/shortcut-guard.js';

  let { oninserttext = undefined } = $props();

  // 静态行身份：随活动文档 ID、活动行号或结构重建版本更新（不因译文敲字重跑全库匹配）
  const line = $derived.by(() => {
    void documentsStore.structureVersion;
    const id = documentsStore.activeId;
    const row = documentsStore.activeRowIndex;
    const doc = id ? documentsStore.getActiveRaw() : null;
    const para = doc?.paras?.[row];
    return para
      ? {
        docId: id,
        row,
        structRev: doc?.structureRevision || 0,
        paraOrig: para.orig || '',
        orig: para.content || '',
        name: para.name || '',
        isName: !!para.isName,
        para,
        tokenProfile: doc.tokenProfile,
      }
      : null;
  });

  const tmReady = $derived.by(() => {
    void tmState.loading;
    void tmState.projectKey;
    return isTmReadyForDoc(documentsStore.active);
  });

  // 重计算（人设、全库 TM 模糊相似度匹配、原文术语扫描）仅在切换行 / 术语表 / TM 变更时执行
  const ctx = $derived.by(() => {
    if (!line) {
      return buildLineContext({ para: null });
    }
    return buildLineContext({
      para: { content: line.orig, name: line.name, nameTr: line.para.nameTr || '', translation: '', isName: line.isName },
      glossary: glossaryState.data,
      tm: tmReady ? tmState.data : emptyTm(),
      checkControls: false,
    });
  });

  // 轻量单行 QA：仅对当前 1 行随译文变化实时检查（<0.05ms）
  const qaList = $derived(termEntries(glossaryState.data));
  const qaIssues = $derived.by(() => {
    void documentsStore.contentVersion;
    if (!line || line.isName) return [];
    const res = analyzeRowQA(line.para, qaList, { checkControls: !!settingsStore.current.checkControls, tokenProfile: line.tokenProfile });
    return res?.issues || [];
  });
  const rowMtLoading = $derived(!!line && !!mtState.rowLoading[`${line.docId}:${line.row}`]);

  // 译注库源句匹配：仅随切行或译注库变更运行；literalPitfalls 全量无截断供译文反例检查
  const kbSourceMatch = $derived.by(() => {
    void proofKbState.version;
    if (!line) return { displayHits: [], literalPitfalls: [] };
    const matched = matchKbForLine(proofKbState.index, {
      orig: line.orig,
      trans: '',
      speaker: line.name,
      limit: 3,
      includeFuzzy: true,
    });
    return {
      displayHits: matched.hits,
      literalPitfalls: matched.literalPitfalls || [],
    };
  });

  // 轻量译文反例复核：对当前行命中的全部字面避坑条目检查译文（不受 top-3 或 24 条截断）
  const kbPitfallAlerts = $derived.by(() => {
    void documentsStore.contentVersion;
    if (!line || !kbSourceMatch.literalPitfalls.length) return [];
    const liveTrans = line.isName ? String(line.para?.nameTr || '') : transValue(line.para);
    return evaluatePitfallAlertsForTrans(kbSourceMatch.literalPitfalls, liveTrans);
  });

  function insertText(text, expectedDocId = line?.docId, expectedRowIndex = line?.row) {
    const guard = line ? { structRev: line.structRev, paraOrig: line.paraOrig } : null;
    if (oninserttext) return oninserttext(text, expectedDocId, expectedRowIndex, guard);
    const doc = documentsStore.active;
    if (!doc || (expectedDocId && doc.id !== expectedDocId)) return;
    if (guard && (doc.structureRevision || 0) !== guard.structRev) return;
    const row = doc.activeRowIndex;
    if (Number.isInteger(expectedRowIndex) && row !== expectedRowIndex) return;
    const para = doc.paras[row];
    if (!para || para.isName || (guard?.paraOrig && para.orig !== guard.paraOrig)) return;
    const next = `${transValue(para)}${text}`;
    const translation = para.brackets ? `「${next}」` : next;
    if (documentsStore.editRow(doc.id, row, { translation, src: 'human' }, { recordUndo: true })) {
      scheduleDocAutosave(doc);
    }
  }

  function useShortcut(event) {
    if (event.defaultPrevented || !tmReady || !workspace.inspectorOpen || workspace.inspectorTab !== 'context') return;
    if (document.querySelector('dialog[open], [aria-modal="true"]')) return;
    const context = {
      ...currentCommandContext(),
      editableTarget: isEditableElement(event.target),
      tmSuggestions: ctx.tmSuggestions,
      applyTmSuggestion: applyTmSuggestionToActiveRow,
    };
    const command = appCommands.matchEvent(event, context);
    if (!TM_SHORTCUT_COMMANDS.includes(command?.id)) return;
    event.preventDefault();
    appCommands.execute(command.id, context);
  }

  function copyOriginal() {
    const text = line?.orig || '';
    if (!text) return;
    navigator.clipboard?.writeText(text).then(
      () => toast.success('已复制原文到剪贴板'),
      () => toast.warning('剪贴板不可用，请手动选中复制'),
    );
  }

  function qaNotice(issue) {
    switch (issue.kind) {
      case 'term': return `术语「${issue.term}」缺少约定译法「${issue.expect}」`;
      case 'token': return `译文缺少「${issue.value}」`;
      case 'punct': return issue.unbalanced
        ? `标点「${issue.ch}」未配对`
        : `标点「${issue.ch}」建议改为「${issue.suggest}」`;
      case 'kinjiru': return issue.label;
      case 'control': return issue.unbalanced ? `控制符「${issue.ch}」未配对` : issue.fullwidth
        ? `检查控制符「${issue.ch}」的全角输入`
        : `译文缺少控制符「${issue.ch}」× ${issue.count}`;
      default: return issue.label || '请检查当前译文';
    }
  }
</script>

<svelte:window onkeydown={useShortcut} />

<div class="feed">
  <section class="card">
    <header>
      <h3><Icon name="file-text" /> 当前行</h3>
      {#if line}<span class="badge">#{line.row + 1}</span>{/if}
    </header>
    {#if line}
      {#if ctx.speaker}
        <p class="speaker" title={ctx.speaker}>{ctx.persona?.displayName || ctx.speaker}{ctx.speakerTr !== ctx.speaker ? ` / ${ctx.speakerTr}` : ''}</p>
      {/if}
      <p class="original snippet" lang="ja">{line.orig}</p>
      {#if !line.isName}
        <div class="actions">
          <Button size="sm" variant="ghost" title="复制当前行原文到剪贴板" onclick={copyOriginal}>
            <Icon name="copy" size={14} /> 复制原文
          </Button>
          <Button size="sm" variant="ghost" title={shortcutHint('kb.capture', '将当前行收入译注库')} onclick={() => void openKbCaptureFromRow({ doc: documentsStore.getById(line.docId), rowIndex: line.row })}>
            <Icon name="bookmark" size={14} /> 收入译注
          </Button>
          {#if !IS_NO_MT}
            <Button
              size="sm"
              variant="secondary"
              disabled={rowMtLoading || line.para.readOnly}
              title={shortcutHint('mt.currentRow', '机翻当前行')}
              onclick={() => void translateSingleRow(line.row)}
            >
              <Icon name="sparkles" size={14} /> {rowMtLoading ? '机翻中…' : '机翻当前行'}
            </Button>
          {/if}
        </div>
      {/if}
    {:else}
      <p class="muted">打开文档并选中一行，即可查看人设、翻译记忆和术语。</p>
    {/if}
  </section>

  {#if line}
    {#if ctx.speaker}
      <section class="card">
        <header><h3><Icon name="pen" /> 角色人设</h3></header>
        {#if ctx.persona}
          <dl>
            {#each PERSONA_FIELDS as field (field.key)}
              {#if ctx.persona[field.key]}
                <dt>{field.label}</dt><dd>{ctx.persona[field.key]}</dd>
              {/if}
            {/each}
          </dl>
        {:else}
          <Button variant="ghost" size="sm" onclick={() => { workspace.inspectorTab = 'glossary'; }}>
            <Icon name="plus" size={14} /> 补充人设
          </Button>
        {/if}
      </section>
    {/if}

    {#if kbSourceMatch.displayHits.length || kbPitfallAlerts.length}
      <section class="card">
        <header>
          <h3><Icon name="bookmark" /> 相关译注</h3>
          <Button variant="ghost" size="sm" onclick={() => openKbManager()}>管理库</Button>
        </header>
        {#if kbPitfallAlerts.length}
          <div class="kb-alerts-box" role="status">
            {#each kbPitfallAlerts as warn (warn.id)}
              <div class="kb-alert-row">
                <span class="kb-alert">
                  <Icon name="alert-triangle" size={13} />
                  避坑「{warn.trigger || warn.title}」：译文含易错反例「{warn.antiPattern}」
                </span>
                <Button variant="ghost" size="sm" onclick={() => openKbManager({ selectId: warn.id })}>查看</Button>
              </div>
            {/each}
          </div>
        {/if}
        {#each kbSourceMatch.displayHits as hit (hit.entry.id)}
          {@const isAlerted = kbPitfallAlerts.some((a) => a.id === hit.entry.id)}
          <article class="suggestion" class:kb-pitfall-hit={isAlerted}>
            <div class="meta">
              <span class="badge">{KB_TYPE_LABELS[hit.entry.type]}</span>
              {#if hit.matchKind === 'trigger' && hit.matchedTrigger}
                <span class="source" lang="ja">命中：{hit.matchedTrigger}</span>
              {:else if hit.matchKind === 'similar'}
                <span class="badge">相似 {Math.round(hit.score * 100)}%</span>
              {:else}
                <span class="confirmed">精确原句</span>
              {/if}
            </div>
            {#if hit.entry.before && hit.entry.after}
              <p class="kb-diff"><span class="removed">{hit.entry.before}</span> → <span class="target">{hit.entry.after}</span></p>
            {:else if hit.entry.after}
              <p class="target">{hit.entry.after}</p>
            {/if}
            {#if hit.entry.note}
              <p class="muted">{hit.entry.note}</p>
            {/if}
            <div class="actions">
              <Button variant="ghost" size="sm" onclick={() => openKbManager({ selectId: hit.entry.id })}>详情</Button>
              {#if hit.insertableText && !line.isName}
                <Button size="sm" onclick={() => insertText(hit.insertableText, line.docId, line.row)}>插入译法</Button>
              {/if}
            </div>
          </article>
        {/each}
      </section>
    {/if}

    <section class="card">
      <header>
        <h3><Icon name="history" /> 翻译记忆</h3>
        <Button variant="ghost" size="sm" onclick={() => harvestTmFromDoc()}>收割本篇记忆</Button>
      </header>
      {#each ctx.tmSuggestions as item, index (item.entry.id ?? item.entry)}
        <article class="suggestion">
          <div class="meta">
            {#if shortcutLabel(TM_SHORTCUT_COMMANDS[index])}
              <kbd class="badge">{shortcutLabel(TM_SHORTCUT_COMMANDS[index])}</kbd>
            {/if}
            <span class:confirmed={item.confirmed} class="source">{item.sourceLabel}</span>
            {#if item.kind === 'similar'}<span class="badge">相似 {Math.round(item.score * 100)}%</span>{/if}
          </div>
          <p class="target">{item.entry.dst}</p>
          {#if item.diff}
            <details>
              <summary>原句对照</summary>
              <p class="original"><span class="muted">当前：</span><span lang="ja">{item.diff.prefix}<mark class="added">{item.diff.aMid}</mark>{item.diff.suffix}</span></p>
              <p class="original"><span class="muted">记忆：</span><span lang="ja">{item.diff.prefix}<mark class="removed">{item.diff.bMid}</mark>{item.diff.suffix}</span></p>
            </details>
          {/if}
          <div class="actions">
            {#if !item.confirmed}
              <Button variant="ghost" size="sm" onclick={() => confirmTmDraft(item.entry)}>确认</Button>
            {/if}
            <Button size="sm" onclick={() => applyTmSuggestionToActiveRow(item.entry)}>采纳</Button>
          </div>
        </article>
      {:else}
        <p class="muted">当前行暂无匹配的翻译记忆。</p>
      {/each}
    </section>

    {#if ctx.termHits.length}
      <section class="card">
        <header><h3><Icon name="book-open" /> 命中术语</h3></header>
        <div class="chips">
          {#each ctx.termHits as hit (hit.src)}
            <button type="button" class="chip" disabled={!hit.dst} onclick={() => insertText(hit.dst)}>
              <span lang="ja">{hit.src}</span> → {hit.dst}
            </button>
          {/each}
        </div>
      </section>
    {/if}

    {#if qaIssues.length}
      <section class="card">
        <header><h3><Icon name="alert-triangle" /> 校对提醒</h3><span class="badge">{qaIssues.length}</span></header>
        <ul>
          {#each qaIssues as issue (issue)}
            <li>
              {#if issue.kind === 'term' && issue.expect}
                <button
                  type="button"
                  class="qa-insert"
                  title="点击插入约定译名「{issue.expect}」"
                  onmousedown={(e) => e.preventDefault()}
                  onclick={() => insertText(issue.expect)}
                >
                  {qaNotice(issue)} · 点击插入
                </button>
              {:else}
                {qaNotice(issue)}
              {/if}
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  {/if}
</div>

<style>
  .feed, .card, .suggestion { display: grid; gap: var(--sp-2); min-width: 0; }
  .feed { gap: var(--sp-3); color: var(--ink); font-size: var(--fs-body); }
  .card { padding: var(--sp-3); background: var(--surface-panel); border: 1px solid var(--border-soft); border-radius: var(--r-md); }
  .suggestion { padding: var(--sp-2); background: var(--surface-base); border: 1px solid var(--border-hair); border-radius: var(--r-sm); }
  header, h3, .meta, .actions, .chips { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2); }
  header { justify-content: space-between; color: var(--ink-hi); }
  h3, p, dl, dd, ul { margin: 0; }
  h3 { font-size: var(--fs-body); }
  p, dd, li, .chip { overflow-wrap: anywhere; }
  .muted, .badge, .source, dt, summary { color: var(--ink-mid); font-size: var(--fs-caption); }
  .badge { padding: 0 var(--sp-2); background: var(--surface-raised); border: 1px solid var(--border-hair); border-radius: var(--r-pill); font-variant-numeric: tabular-nums; }
  .speaker { color: var(--ink-speaker); font-weight: 600; }
  .original { color: var(--ink-orig); white-space: pre-wrap; }
  .snippet { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
  .target { color: var(--ink-trans); white-space: pre-wrap; }
  .source { color: var(--st-pending); }
  .confirmed { color: var(--st-approved); }
  dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--sp-1) var(--sp-2); }
  summary { cursor: pointer; }
  details p { margin-block-start: var(--sp-1); }
  mark { background: var(--surface-raised); font-weight: 600; text-decoration: underline; }
  .added { color: var(--diff-add); }
  .removed { color: var(--diff-del); text-decoration: line-through; }
  .actions { justify-content: flex-end; }
  .chip { max-width: 100%; padding: var(--sp-1) var(--sp-2); color: var(--accent); background: var(--accent-soft); border: 1px solid var(--accent-border); border-radius: var(--r-pill); font-size: var(--fs-caption); cursor: pointer; }
  .chip:hover:not(:disabled) { background: var(--surface-raised); }
  .chip:disabled { color: var(--ink-dim); cursor: default; }
  .chip:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  ul { display: grid; gap: var(--sp-1); padding-inline-start: var(--sp-4); }
  li::marker { color: var(--st-issue); }
  .qa-insert {
    padding: 1px var(--sp-2);
    border: 1px solid var(--st-pending-bd);
    border-radius: var(--r-sm);
    background: var(--st-pending-bg);
    color: var(--ink-hi);
    font: inherit;
    font-size: var(--fs-caption);
    text-align: left;
    cursor: pointer;
  }
  .qa-insert:hover {
    border-color: var(--accent-border);
    background: var(--accent-soft);
  }
  .kb-pitfall-hit {
    border-color: var(--st-issue);
  }
  .kb-alerts-box {
    display: grid;
    gap: 4px;
    padding: var(--sp-2);
    border: 1px solid var(--st-issue-bd);
    border-radius: var(--r-sm);
    background: var(--st-issue-bg);
  }
  .kb-alert-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
  }
  .kb-alert {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--st-issue);
    font-size: var(--fs-caption);
    font-weight: 500;
  }
  .kb-diff {
    font-size: var(--fs-caption);
    white-space: pre-wrap;
  }
</style>
