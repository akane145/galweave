<script>
  import { onDestroy } from 'svelte';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
  import DictHtmlBody from './DictHtmlBody.svelte';
  import { isFavorite } from '../../core/dict.js';
  import { clampFloatingRect, extractQuickLookupWord } from '../editor/row-segments.js';
  import {
    closeQuickLookup, closeSelectionAction, dictState, entryPlainMeaning, groupDictResults,
    lookupByPreference, lookupInPanel, openQuickLookup, openSelectionAction, sendDictEntryToAnki,
    setPopoverPosition, setPopoverSize, toggleDictFavorite, togglePopoverPinned,
  } from '../../state/dict.svelte.js';
  import { openQuickAddTerm } from '../../state/glossary.svelte.js';
  import { openKbCaptureFromRow } from '../../state/proof-kb.svelte.js';
  import { insertTextIntoActiveRow } from '../../state/editor.svelte.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import { workspace } from '../../state/workspace.svelte.js';

  const edge = 8;
  let popover = $state();
  let selBtnEl = $state();
  let viewportWidth = $state(typeof window !== 'undefined' ? window.innerWidth : 1280);
  let viewportHeight = $state(typeof window !== 'undefined' ? window.innerHeight : 800);
  let dragging = $state(false);
  let resizing = $state(false);
  let interactCooldown = false;
  let stopPointerSession = null;

  const groupedPopoverResults = $derived(groupDictResults(dictState.popoverResults));

  const box = $derived(clampFloatingRect(
    { x: dictState.popoverX, y: dictState.popoverY, w: dictState.popoverW, h: dictState.popoverH },
    { width: viewportWidth, height: viewportHeight },
    { edge, minW: 280, minH: 200 },
  ));
  const selLeft = $derived(Math.max(edge, Math.min(dictState.selActionX, Math.max(edge, viewportWidth - 96))));
  const selTop = $derived(Math.max(edge, Math.min(dictState.selActionY, Math.max(edge, viewportHeight - 40))));

  function dismissOutside(event) {
    if (dragging || resizing) return;
    const path = event.composedPath();
    // 固定位置时默认点选新词或切行也不被意外顶闭，仅未固定时点外部关闭（或用户点右上角 X / 按 Esc 关闭）
    if (!dictState.popoverPinned && dictState.popoverOpen && popover && !path.includes(popover)) closeQuickLookup();
    if (dictState.selActionOpen && selBtnEl && !path.includes(selBtnEl)) closeSelectionAction();
  }

  function dismissOnEscape(event) {
    if (event.key === 'Escape') {
      if (dictState.popoverOpen) closeQuickLookup();
      if (dictState.selActionOpen) closeSelectionAction();
      return;
    }
    if (dictState.selActionOpen && !['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) {
      closeSelectionAction();
    }
  }

  function isIgnoredSurface(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    if (!el || typeof el.closest !== 'function') return false;
    return !!el.closest('.popover-header, .resize-handle, .sel-lookup-btn, dialog, [aria-modal="true"], [role="menu"]');
  }

  function isTextSelectionTarget(el) {
    if (!el) return false;
    if (el.tagName === 'TEXTAREA') return true;
    if (el.tagName === 'INPUT') {
      const t = String(el.type || 'text').toLowerCase();
      return t === 'text' || t === 'url';
    }
    return false;
  }

  function handleGlobalMouseUp(event) {
    if (event.button !== 0 || dragging || resizing || interactCooldown) return;
    const target = event.target;
    const clientX = event.clientX;
    const clientY = event.clientY;
    if (isIgnoredSurface(target)) return;

    queueMicrotask(() => {
      if (dragging || resizing || interactCooldown) return;
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      const inputEl = isTextSelectionTarget(target)
        ? target
        : (isTextSelectionTarget(activeEl) ? activeEl : null);
      if (inputEl && Number.isInteger(inputEl.selectionStart) && Number.isInteger(inputEl.selectionEnd) && inputEl.selectionEnd > inputEl.selectionStart) {
        const word = extractQuickLookupWord(inputEl.value.slice(inputEl.selectionStart, inputEl.selectionEnd));
        if (word) {
          openSelectionAction(word, Math.round(clientX + 6), Math.round(clientY + 14));
          return;
        }
      }

      const sel = typeof window !== 'undefined' ? window.getSelection?.() : null;
      if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
        if (!isIgnoredSurface(sel.anchorNode) && !isIgnoredSurface(sel.focusNode)) {
          const word = extractQuickLookupWord(sel.toString());
          if (word) {
            const rect = sel.getRangeAt(0).getBoundingClientRect();
            const hasRect = rect && (rect.width > 0 || rect.height > 0);
            const x = hasRect ? Math.round(rect.left) : Math.round(clientX);
            const y = hasRect ? Math.round(rect.bottom + 6) : Math.round(clientY + 12);
            openSelectionAction(word, x, y);
            return;
          }
        }
      }

      if (!target?.closest?.('button, a, select')) {
        closeSelectionAction();
      }
    });
  }

  function pinToPanel() {
    const word = dictState.popoverWord;
    workspace.inspectorTab = 'dict';
    workspace.inspectorOpen = true;
    closeQuickLookup();
    void lookupInPanel(word, 'selection');
  }

  function startDrag(event) {
    if (event.button !== 0 || event.target?.closest?.('button, a, input')) return;
    event.preventDefault();
    stopPointerSession?.();
    dragging = true;
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = box.x;
    const originY = box.y;
    const onMove = (e) => {
      const clamped = clampFloatingRect(
        { x: originX + (e.clientX - startX), y: originY + (e.clientY - startY), w: box.w, h: box.h },
        { width: viewportWidth, height: viewportHeight },
      );
      setPopoverPosition(clamped.x, clamped.y);
    };
    const cleanup = () => {
      dragging = false;
      interactCooldown = true;
      setTimeout(() => { interactCooldown = false; }, 0);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      stopPointerSession = null;
    };
    stopPointerSession = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup, { once: true });
    window.addEventListener('pointercancel', cleanup, { once: true });
  }

  function startResize(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    stopPointerSession?.();
    resizing = true;
    const startX = event.clientX;
    const startY = event.clientY;
    const originW = box.w;
    const originH = box.h;
    const onMove = (e) => {
      const clamped = clampFloatingRect(
        { x: box.x, y: box.y, w: originW + (e.clientX - startX), h: originH + (e.clientY - startY) },
        { width: viewportWidth, height: viewportHeight },
      );
      setPopoverSize(clamped.w, clamped.h, false);
    };
    const cleanup = () => {
      resizing = false;
      interactCooldown = true;
      setTimeout(() => { interactCooldown = false; }, 0);
      setPopoverSize(dictState.popoverW, dictState.popoverH, true);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      stopPointerSession = null;
    };
    stopPointerSession = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup, { once: true });
    window.addEventListener('pointercancel', cleanup, { once: true });
  }

  function handleResizeKeydown(event) {
    const step = event.shiftKey ? 40 : 16;
    if (event.key === 'ArrowRight') { event.preventDefault(); setPopoverSize(box.w + step, box.h, true); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); setPopoverSize(box.w - step, box.h, true); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); setPopoverSize(box.w, box.h + step, true); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setPopoverSize(box.w, box.h - step, true); }
  }

  onDestroy(() => stopPointerSession?.());
</script>

<svelte:window bind:innerWidth={viewportWidth} bind:innerHeight={viewportHeight}
  onmousedown={dismissOutside} onmouseup={handleGlobalMouseUp} onkeydown={dismissOnEscape} />

{#if dictState.popoverOpen}
  <section
    class="popover"
    class:dragging
    aria-label="快速查词"
    bind:this={popover}
    style:left={`${box.x}px`}
    style:top={`${box.y}px`}
    style:width={`${box.w}px`}
    style:height={`${box.h}px`}
  >
    <header class="popover-header" onpointerdown={startDrag}>
      <h2><Icon name="book-open" /> <span lang="ja">{dictState.popoverWord}</span></h2>
      <div class="actions">
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          active={dictState.popoverPinned}
          ariaPressed={dictState.popoverPinned}
          ariaLabel={dictState.popoverPinned ? '已固定悬浮窗位置（点击取消固定）' : '固定当前悬浮窗位置'}
          title={dictState.popoverPinned ? '已固定当前位置（点击取消固定，下次跟随选词打开）' : '固定当前位置（拖动标题栏也会自动固定）'}
          onclick={togglePopoverPinned}
        >
          <Icon name="pin" size={14} />
        </Button>
        <Button variant="ghost" size="sm" onclick={pinToPanel}>钉入词典</Button>
        <Button variant="ghost" size="sm" iconOnly ariaLabel="关闭快速查词" onclick={closeQuickLookup}>
          <Icon name="x" size={14} />
        </Button>
      </div>
    </header>

    <div class="body" aria-busy={dictState.popoverLoading}>
      {#if dictState.popoverLoading}
        <p class="muted" role="status">正在查词…</p>
      {:else}
        {#if dictState.popoverDeinflect}
          {@const { original, baseForm, pathText } = dictState.popoverDeinflect}
          <p class="notice">未直接命中「{original}」→ 已按原形「{baseForm}」显示（{pathText}）</p>
        {/if}
        {#each groupedPopoverResults.slice(0, 6) as group (group.headword + '\u0000' + group.reading)}
          {@const word = group.headword || ''}
          {@const meaning = entryPlainMeaning(group)}
          {@const mainSrc = group.sources[0]?.source || ''}
          {@const saved = isFavorite(dictState.favorites, { word, reading: group.reading, source: mainSrc })}
          <article class="entry">
            <header class="entry-heading">
              <h3 lang="ja">{word}</h3>
              {#if group.reading}<span class="muted" lang="ja">{group.reading}</span>{/if}
              {#if group.sources.length > 1}<span class="badge">{group.sources.length} 部词典</span>{/if}
            </header>
            {#each group.sources as seg, segIdx (seg.sourceId + ':' + segIdx)}
              <div class="source-seg">
                <div class="source-name">{seg.source}</div>
                {#each seg.senses as sense, sIdx (sIdx)}
                  {#if sense.html}
                    <DictHtmlBody
                      html={sense.html}
                      sourceId={seg.sourceId}
                      sourceName={seg.source}
                      onlookup={(targetWord) => void openQuickLookup(targetWord, box.x, box.y, { keepPos: true })}
                    />
                  {:else}
                    <div class="plain-sense">
                      {#if sense.pos}<span class="sense-pos">{sense.pos}</span>{/if}
                      <span>{sense.gloss || sense.translation || ''}</span>
                      {#if sense.examples?.length}
                        {#each sense.examples as ex, exIdx (exIdx)}
                          <div class="sense-ex">例：{ex.src}{ex.dst ? ` → ${ex.dst}` : ''}</div>
                        {/each}
                      {/if}
                    </div>
                  {/if}
                {/each}
              </div>
            {/each}
            <div class="actions">
              <Button variant="ghost" size="sm" disabled={!meaning || !documentsStore.active} onclick={() => {
                const snippet = String(meaning || '').split(/[；;。，,\n/]/)[0]?.trim();
                if (snippet) insertTextIntoActiveRow(snippet);
              }}>插入译文</Button>
              <Button variant="ghost" size="sm" active={saved} ariaPressed={saved} onclick={() => toggleDictFavorite(group)}>
                <Icon name="bookmark" size={14} /> 收藏
              </Button>
              <Button variant="ghost" size="sm" ariaLabel="加入术语" onclick={() => openQuickAddTerm(word, meaning)}>
                <Icon name="plus" size={14} /> 术语
              </Button>
              <Button variant="ghost" size="sm" ariaLabel="记为译注表达笔记" onclick={() => {
                const snippet = String(meaning || '').split(/[；;。，,\n/]/)[0]?.trim() || '';
                void openKbCaptureFromRow({ doc: null, rowIndex: -1, selectedText: word, preferredType: 'pattern', dictMeaning: snippet });
              }}>
                <Icon name="pen" size={14} /> 译注
              </Button>
              <Button variant="ghost" size="sm" onclick={() => sendDictEntryToAnki(group)}>Anki</Button>
            </div>
          </article>
        {:else}
          <p class="muted" role="status">{dictState.sources.some((source) => source.enabled)
            ? '未找到匹配词条。可钉入词典再试。'
            : '尚无启用的词典源。可钉入词典后添加。'}</p>
        {/each}
      {/if}
    </div>

    <button
      type="button"
      class="resize-handle"
      aria-label="拖拽调整查词悬浮窗大小"
      title="拖拽调整大小"
      onpointerdown={startResize}
      onkeydown={handleResizeKeydown}
    ></button>
  </section>
{/if}

{#if dictState.selActionOpen}
  <button
    bind:this={selBtnEl}
    type="button"
    class="sel-lookup-btn"
    style:left={`${selLeft}px`}
    style:top={`${selTop}px`}
    title={`查询「${dictState.selActionWord}」`}
    onmousedown={(e) => { e.preventDefault(); e.stopPropagation(); }}
    onclick={() => void lookupByPreference(dictState.selActionWord, dictState.selActionX, dictState.selActionY, 'selection')}
  >
    <Icon name="search" size={13} />
    <span>查词</span>
  </button>
{/if}

<style>
  .sel-lookup-btn {
    position: fixed;
    z-index: calc(var(--z-popover) + 1);
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 10px;
    border: 1px solid var(--accent-border);
    border-radius: var(--r-pill);
    background: var(--surface-overlay);
    color: var(--accent);
    box-shadow: var(--shadow-popover);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    font-weight: 600;
    cursor: pointer;
  }
  .sel-lookup-btn:hover {
    background: var(--accent-soft);
    color: var(--ink-hi);
  }
  .popover { position: fixed; z-index: var(--z-popover); display: flex; flex-direction: column; box-sizing: border-box; overflow: hidden; color: var(--ink); background: var(--surface-overlay); border: 1px solid var(--border-soft); border-radius: var(--r-lg); box-shadow: var(--shadow-popover); font-size: var(--fs-body); }
  .popover-header, .entry-heading, h2, .actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-1) var(--sp-2); }
  .popover-header { justify-content: space-between; padding: var(--sp-2); border-block-end: 1px solid var(--border-soft); cursor: grab; user-select: none; flex-shrink: 0; }
  .popover.dragging .popover-header { cursor: grabbing; }
  h2 { flex: 1 1 auto; min-width: 0; }
  h2 span { min-width: 0; }
  h2, h3, p { margin: 0; overflow-wrap: anywhere; }
  h2, h3 { color: var(--ink-hi); font-size: var(--fs-body); }
  .body, .entry { display: grid; gap: var(--sp-2); padding: var(--sp-2); }
  .body { flex: 1; min-height: 0; overflow: auto; align-content: start; padding-bottom: var(--sp-4); }
  .entry { min-width: 0; background: var(--surface-panel); border: 1px solid var(--border-hair); border-radius: var(--r-md); }
  .muted, .badge, .notice { color: var(--ink-mid); font-size: var(--fs-caption); overflow-wrap: anywhere; }
  .badge { padding: 0 var(--sp-2); background: var(--surface-raised); border: 1px solid var(--border-soft); border-radius: var(--r-pill); }
  .notice { padding: var(--sp-2); color: var(--accent); background: var(--accent-soft); border: 1px solid var(--accent-border); border-radius: var(--r-sm); }
  .source-seg { display: grid; gap: var(--sp-1); padding-block-start: var(--sp-1); border-block-start: 1px solid var(--border-hair); min-width: 0; }
  .source-name { font-size: var(--fs-caption); color: var(--ink-dim); font-weight: 600; }
  .plain-sense { font-size: var(--fs-body); line-height: 1.55; color: var(--ink); overflow-wrap: anywhere; }
  .sense-pos { color: var(--accent); font-size: var(--fs-caption); margin-inline-end: var(--sp-1); font-weight: 600; }
  .sense-ex { color: var(--ink-mid); font-size: var(--fs-caption); margin-inline-start: var(--sp-2); }
  .resize-handle {
    position: absolute;
    right: 2px;
    bottom: 2px;
    width: 16px;
    height: 16px;
    padding: 0;
    border: 0;
    border-radius: 0 0 var(--r-md) 0;
    background: linear-gradient(135deg, transparent 50%, var(--border-strong) 50%, var(--border-strong) 62%, transparent 62%, transparent 78%, var(--ink-dim) 78%);
    cursor: nwse-resize;
    opacity: 0.7;
  }
  .resize-handle:hover, .resize-handle:focus-visible { opacity: 1; }
</style>
