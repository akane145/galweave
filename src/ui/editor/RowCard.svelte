<script>
  import Icon from '../primitives/Icon.svelte';
  import RowAnnotations from './RowAnnotations.svelte';
  import { buildRowSegments, extractQuickLookupWord } from './row-segments.js';
  import { rowStatusInfo } from '../../core/rowstatus.js';
  import { byteCount, usageLevel, formatByteTitle, encodingLabel } from '../../core/bytes.js';
  import { visualWidth, widthLevel, formatWidthTitle, formatWidth, wrapTextByWidth, suggestBreak } from '../../core/width.js';
  import { scanTerms, transValue } from '../../core/parsers.js';
  import { analyzeRowQA } from '../../core/qa.js';
  import { currentToken, matchSuggestions } from '../../core/suggest.js';
  import { applyBracketKey, detectOuterBrackets, isUntouchedSeed } from '../../core/bracket-pair.js';
  import { extractWordAtOffset } from '../../core/ja-segment.js';
  import { editorKeyAction, selectionFor, nextMissingControlToken, detectSuggestedBreakToken } from '../../core/editor-navigation.js';
  import { mapSelectionAfterEdits } from '../../core/glossary-batch.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import { getEffectiveKanaWhitelist, proofState } from '../../state/proof.svelte.js';
  import { settingsStore } from '../../state/settings.svelte.js';
  import { editorState } from '../../state/editor.svelte.js';
  import { glossaryState, replaceGlossaryTermsInActiveRow } from '../../state/glossary.svelte.js';
  import { openContextMenu } from '../../state/contextmenu.svelte.js';
  import {
    dictState,
    closeSelectionAction,
    lookupByPreference,
    openDictInspector,
  } from '../../state/dict.svelte.js';
  import { openWorkbench } from '../../state/workspace.svelte.js';
  import { openKbCaptureFromRow } from '../../state/proof-kb.svelte.js';
  import { toast } from '../../state/toast.svelte.js';
  import {
    appCommands, currentCommandContext, IS_NO_MT, registerShortcutContext, ROW_TERM_COMMANDS, shortcutHint, shortcutLabel,
  } from '../../state/app-commands.js';
  import { eventToShortcut, navigationShortcuts, normalizeShortcut } from '../../core/keymap.js';

  let {
    docId = '',
    index,
    slot = index,
    para,
    prevContext = null,
    translation = '',
    nameTr = '',
    src = '',
    done = false,
    proofStatus = 'pending',
    pinned = false,
    ontogglepin = undefined,
    active = false,
    proofEnabled = false,
    split = false,
    reserveSpeakerCol = false,
    qaEntries = [],
    matches = [],
    terms = {},
    snippets = {},
    mtLoading = false,
    mtPreview = '',
    annotations = [],
    savedSelection = null,
    onfocusrow = undefined,
    onblurrow = undefined,
    ontransinput = undefined,
    onnameinput = undefined,
    onnavigate = undefined,
    onproofstatus = undefined,
    onmtrow = undefined,
    onmeasure = undefined,
    onclearrow = undefined,
    oncopyorigtotrans = undefined,
    onrememberselection = undefined,
    onregister = undefined,
  } = $props();

  let rowEl = $state(null);
  let origEl = $state(null);
  let transEl = $state(null);
  let nameEl = $state(null);
  let isComposing = $state(false);
  let wrapOpen = $state(false);
  let annoComposerOpen = $state(false);
  let sgItems = $state([]);
  let sgSel = $state(0);
  let bracketSeed = $state(null);
  let hadSelectionBeforeOrigClick = false;
  let lastAutoResizeKey = '';
  let rightClickSelWord = '';

  const st = $derived.by(() => {
    void done;
    void proofStatus;
    return rowStatusInfo(para);
  });
  const prefs = $derived(settingsStore.current);
  const displayTrans = $derived.by(() => {
    void translation;
    return transValue(para);
  });
  const tokenProfile = $derived(para?.tokenProfile);
  const speakerAlias = $derived(glossaryState.data.personas[para?.name]?.displayName);
  const origSegments = $derived(buildRowSegments(index, para?.content || '', matches, terms, tokenProfile));
  const rowMatchedTerms = $derived.by(() => {
    const hits = scanTerms(para?.content || '', terms);
    const seen = Object.create(null);
    return hits.filter(({ src, dst }) => {
      if (!dst || seen[src]) return false;
      seen[src] = true;
      return true;
    });
  });
  const showLockedBrackets = $derived(!!para?.brackets);

  function termTitle(seg) {
    const idx = rowMatchedTerms.findIndex((term) => term.src === seg.text && term.dst === seg.dst);
    const command = ROW_TERM_COMMANDS[idx];
    const label = command && !para?.readOnly ? shortcutLabel(command) : '';
    return `术语：${seg.text} → ${seg.dst}（点击插入译文${label ? ` / ${label}` : ''}）`;
  }

  // 双口径容量计算（字节与全角字位完全独立）
  const byteVal = $derived(byteCount(displayTrans, prefs.byteEncoding));
  const byteLv = $derived(prefs.byteLimit > 0 ? usageLevel(byteVal, prefs.byteLimit) : 'ok');
  const widthVal = $derived(visualWidth(displayTrans, tokenProfile));
  const widthLv = $derived(prefs.widthLimit > 0 ? widthLevel(widthVal, prefs.widthLimit) : 'ok');

  const wrapLines = $derived(
    wrapOpen && prefs.widthLimit > 0 ? wrapTextByWidth(displayTrans, prefs.widthLimit, tokenProfile) : [],
  );
  const breakHint = $derived(
    !para?.readOnly && prefs.widthLimit > 0 && widthVal > prefs.widthLimit ? suggestBreak(displayTrans, prefs.widthLimit, tokenProfile) : null,
  );

  // 行级 QA 提示（复用 qa.js 阈值，不另设标准；只随本行 translation/qaEntries 重算）
  const rowQa = $derived.by(() => {
    void translation;
    void proofState.version;
    if (!para || para.isName) return [];
    return analyzeRowQA(para, qaEntries, {
      checkControls: !!prefs.checkControls,
      tokenProfile,
      checkKana: true,
      kanaWhitelist: getEffectiveKanaWhitelist(),
    }).issues;
  });
  const firstQa = $derived(rowQa[0] || null);
  const openAnnoCount = $derived(annotations.length ? annotations.filter((a) => !a.resolved).length : 0);

  // 何时显示顶元信息栏：仅校对模式 / 机翻中 / 容量接近或超限（普通点击激活不再撑开行高）
  const showMeta = $derived(
    proofEnabled || mtLoading || byteLv === 'near' || byteLv === 'over' || widthLv === 'near' || widthLv === 'over',
  );
  // 何时显示底操作条：仅校对模式 / 有行级 QA 问题 / 有批注（避免普通点击展开底栏导致行高跳动）
  const showActionBar = $derived(proofEnabled || !!firstQa || annotations.length > 0);

  const isReadonlyName = $derived(para?.hasNameSlot === false);

  function autoResize(force = false) {
    if (!transEl) return;
    const widthBucket = Math.round(transEl.clientWidth || 0);
    const fontKey = `${prefs.font?.trans?.family || ''}:${prefs.font?.trans?.size || 17}`;
    const key = `${split ? 1 : 0}:${widthBucket}:${fontKey}:${displayTrans}`;
    if (!force && key === lastAutoResizeKey) return;
    lastAutoResizeKey = key;
    transEl.style.height = 'auto';
    const nextH = Math.min(400, Math.max(28, transEl.scrollHeight));
    transEl.style.height = `${nextH}px`;
  }

  $effect(() => {
    void displayTrans;
    void split;
    void prefs.font?.trans?.family;
    void prefs.font?.trans?.size;
    autoResize(false);
  });

  // 实测行高与宽度同步（宽度收缩时重算译文框高度，防止 overflow:hidden 裁切正文）
  $effect(() => {
    if (!rowEl || typeof ResizeObserver === 'undefined') return;
    const currentSlot = slot;
    let prevH = 0;
    let prevW = 0;
    const ro = new ResizeObserver((entries) => {
      const box = entries[0]?.borderBoxSize?.[0];
      const rect = rowEl.getBoundingClientRect();
      const h = box?.blockSize || rect.height;
      const w = box?.inlineSize || rect.width;
      if (w > 0 && Math.abs(w - prevW) >= 2) {
        prevW = w;
        autoResize(true);
      }
      if (h > 0 && Math.abs(h - prevH) >= 0.5) {
        prevH = h;
        onmeasure?.(currentSlot, h);
      }
    });
    ro.observe(rowEl);
    return () => ro.disconnect();
  });

  // 外部要求聚焦本行时把光标放到译文框（或人名框）
  export function focusInput(restoreSel = true) {
    const target = para?.isName ? nameEl : transEl;
    if (!target) return;
    target.focus({ preventScroll: true });
    if (restoreSel && savedSelection && !(target === transEl && isUntouchedSeed(target.value, bracketSeed))) {
      const sel = selectionFor(savedSelection, target.value.length);
      try {
        target.setSelectionRange(sel.start, sel.end, sel.direction);
      } catch (e) { /* 忽略不可选状态 */ }
    }
  }

  $effect(() => {
    const idx = index;
    const unregister = onregister?.(idx, { focusInput, insertAtCursor });
    return () => unregister?.();
  });

  function closeSuggest() {
    if (sgItems.length) {
      sgItems = [];
      sgSel = 0;
      editorState.suggestOpen = false;
    }
  }

  function updateSuggest() {
    if (isComposing || !transEl || para?.readOnly) {
      closeSuggest();
      return;
    }
    const tok = currentToken(transEl.value, transEl.selectionStart ?? transEl.value.length);
    if (!tok) {
      closeSuggest();
      return;
    }
    const hits = matchSuggestions(tok, terms, snippets, 6, { rowOrig: para?.content });
    sgItems = hits;
    sgSel = 0;
    editorState.suggestOpen = hits.length > 0;
  }

  function focusTranslation(e) {
    onfocusrow?.(index);
    const el = e.currentTarget;
    if (!prefs.autoBrackets || done || para?.isName || para?.readOnly || el.value || displayTrans) return;
    const pair = detectOuterBrackets(para?.content, tokenProfile);
    if (!pair || (para?.brackets && pair.open === '「')) return;
    bracketSeed = pair;
    el.value = pair.open + pair.close;
    el.setSelectionRange(1, 1);
  }

  function clearBracketSeed(el) {
    if (isUntouchedSeed(el.value, bracketSeed)) el.value = displayTrans || '';
    bracketSeed = null;
  }

  function commitTranslation(el, value, start, end, forceUndo = false) {
    const pair = bracketSeed;
    if (isUntouchedSeed(value, pair)) return;
    bracketSeed = null;
    if (el && el.value !== value) el.value = value;
    if (el && (el.selectionStart !== start || el.selectionEnd !== end)) el.setSelectionRange(start, end);
    if (value || !pair) ontransinput?.(index, value, forceUndo);
  }

  function insertAtCursor(text) {
    if (!text || para?.readOnly) return;
    if (para?.isName) {
      onnameinput?.(index, (para.nameTr || '') + text);
      return;
    }
    const el = transEl;
    const isFocused = typeof document !== 'undefined' && !!el && document.activeElement === el;
    const cur = isFocused && bracketSeed && !displayTrans ? el.value : displayTrans;
    let start = cur.length;
    let end = cur.length;
    if (isFocused) {
      start = el.selectionStart ?? cur.length;
      end = el.selectionEnd ?? cur.length;
    } else if (savedSelection && savedSelection.field === 'trans') {
      const sel = selectionFor(savedSelection, cur.length);
      start = sel.start;
      end = sel.end;
    }
    const next = cur.slice(0, start) + text + cur.slice(end);
    const pos = start + text.length;
    if (isFocused) commitTranslation(el, next, pos, pos);
    else ontransinput?.(index, next);
    closeSuggest();
    onfocusrow?.(index);
    queueMicrotask(() => {
      if (el) {
        el.focus({ preventScroll: true });
        if (!isFocused) el.setSelectionRange(pos, pos);
        autoResize(true);
      }
    });
  }

  function insertRowTerm(slotIdx) {
    const term = rowMatchedTerms[slotIdx];
    if (!term || para?.readOnly) return false;
    insertAtCursor(term.dst);
    return true;
  }

  function applySuggestion(item) {
    if (!item || !transEl) return;
    const val = transEl.value;
    const caret = transEl.selectionStart ?? val.length;
    const tok = currentToken(val, caret);
    const start = Math.max(0, caret - (tok ? tok.length : 0));
    const next = val.slice(0, start) + item.dst + val.slice(caret);
    const pos = start + item.dst.length;
    commitTranslation(transEl, next, pos, pos);
    closeSuggest();
  }

  function replaceRowTerms(targetEl = null) {
    const el = targetEl || (para?.isName ? nameEl : transEl);
    const hadFocus = typeof document !== 'undefined' && !!el && document.activeElement === el;
    const prevStart = el?.selectionStart ?? 0;
    const prevEnd = el?.selectionEnd ?? prevStart;
    const { count, edits } = replaceGlossaryTermsInActiveRow(index);
    if (count) {
      toast.success('已替换 ' + count + ' 处术语');
      queueMicrotask(() => {
        if (el) {
          if (hadFocus && typeof el.setSelectionRange === 'function') {
            const mapped = mapSelectionAfterEdits(prevStart, prevEnd, edits);
            const len = el.value.length;
            el.setSelectionRange(Math.min(mapped.start, len), Math.min(mapped.end, len));
          }
          if (el === transEl) autoResize(true);
        }
      });
    } else {
      toast.info('当前行译文中未命中可替换术语');
    }
  }

  function rowShortcutContext(scope, el) {
    return { scope, el, docId, rowIndex: index, field: scope === 'row' ? 'translation' : 'nameTr',
      navigate: (direction) => onnavigate?.(index, direction) ?? false };
  }

  function transShortcutContext(el) {
    return {
      ...rowShortcutContext('row', el),
      rowMatchedTerms: para?.readOnly ? [] : rowMatchedTerms,
      insertRowTerm,
      annotate: () => { annoComposerOpen = true; },
      insertNextControl: () => {
        const tok = nextMissingControlToken(para?.content || '', displayTrans, tokenProfile);
        if (tok) insertAtCursor(tok);
        else toast.info('当前行控制符已全部匹配');
      },
      insertBreak: () => {
        if (breakHint) insertSuggestedBreak();
        else toast.info('当前行未超出字位上限');
      },
      replaceTerms: () => { replaceRowTerms(el); closeSuggest(); },
    };
  }

  function nameShortcutContext(el) {
    return {
      ...rowShortcutContext('name', el),
      replaceTerms: para?.isName && !isReadonlyName ? () => replaceRowTerms(el) : undefined,
    };
  }

  function dispatchScopedShortcut(e, getContext) {
    const ctx = { ...currentCommandContext(), ...getContext(e.currentTarget) };
    const cmd = appCommands.matchEvent(e, ctx);
    if (!cmd) return false;
    if (appCommands.execute(cmd.id, ctx).value !== false) e.preventDefault();
    e.stopPropagation();
    return true;
  }

  function navigateByKey(e) {
    const scheme = prefs.keymap.navScheme;
    const action = editorKeyAction(e, false, scheme);
    const chord = eventToShortcut(e);
    if (action) {
      if (onnavigate?.(index, action === 'previous' ? -1 : 1)) e.preventDefault();
      e.stopPropagation();
    } else if (chord === 'shift+enter' || chord === normalizeShortcut(navigationShortcuts(scheme).newline)) {
      e.stopPropagation();
    }
  }

  function handleTransBeforeInput(e) {
    if (!prefs.autoBrackets || para?.readOnly || isComposing || e.isComposing) return;
    if (e.inputType !== 'insertText' || typeof e.data !== 'string' || e.data.length !== 1) return;
    const el = e.currentTarget;
    const edit = applyBracketKey(el.value, el.selectionStart, el.selectionEnd, e.data);
    if (!edit) return;
    e.preventDefault();
    if (edit.value === el.value) el.setSelectionRange(edit.selStart, edit.selEnd);
    else commitTranslation(el, edit.value, edit.selStart, edit.selEnd, true);
    autoResize();
    updateSuggest();
  }

  function handleTransKeydown(e) {
    if (isComposing || e.isComposing || e.keyCode === 229) { e.stopPropagation(); return; }
    if (!eventToShortcut(e) || e.defaultPrevented || dispatchScopedShortcut(e, transShortcutContext)) return;
    if (prefs.autoBrackets && !para?.readOnly && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const el = e.currentTarget;
      const edit = applyBracketKey(el.value, el.selectionStart, el.selectionEnd, e.key);
      if (edit) {
        e.preventDefault();
        if (edit.value === el.value) el.setSelectionRange(edit.selStart, edit.selEnd);
        else commitTranslation(el, edit.value, edit.selStart, edit.selEnd, true);
        autoResize();
        updateSuggest();
        return;
      }
    }
    const sgOpen = sgItems.length > 0;
    if (sgOpen && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      if (editorKeyAction(e, true) === 'suggest') {
        e.preventDefault();
        applySuggestion(sgItems[sgSel]);
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        sgSel = (sgSel + 1) % sgItems.length;
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        sgSel = (sgSel - 1 + sgItems.length) % sgItems.length;
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeSuggest();
        return;
      }
      if (e.key === 'Enter') {
        closeSuggest();
      }
    }
    navigateByKey(e);
  }

  function handleNameKeydown(e) {
    if (isComposing) { e.stopPropagation(); return; }
    if (!eventToShortcut(e) || e.defaultPrevented || dispatchScopedShortcut(e, nameShortcutContext)) return;
    navigateByKey(e);
  }

  function copyOriginal() {
    const text = para?.content || '';
    if (!text) return;
    navigator.clipboard?.writeText(text).then(
      () => toast.success('已复制原文到剪贴板'),
      () => toast.warning('剪贴板不可用，请手动选中复制'),
    );
  }

  function detectBreakToken() {
    const doc = docId ? documentsStore.getById(docId) : documentsStore.active;
    return detectSuggestedBreakToken(para, {
      allowNewline: !!doc?.codecMeta,
      tokenProfile,
      strictOfflineControls: para?.offlineKey !== undefined || !!doc?.offlineRule,
      docParas: doc?.paras,
    });
  }

  function insertSuggestedBreak() {
    if (!breakHint || !Number.isInteger(breakHint.at)) return;
    const br = detectBreakToken();
    if (!br) {
      toast.info(
        para?.offlineKey !== undefined
          ? '当前离线格式档案受控制符守卫保护，无法自动追加断行标记'
          : '当前单行脚本未检测到断行控制符，为防写回截断未插入真实换行，请手动输入引擎断行标签',
      );
      return;
    }
    const cur = displayTrans;
    const pos = breakHint.at;
    const next = cur.slice(0, pos) + br + cur.slice(pos);
    ontransinput?.(index, next);
    toast.info(`已按建议位置插入换行（${br === '\n' ? '换行' : br}）`);
  }

  function openRowMenu(x, y) {
    const capturedDocId = docId;
    const liveSel = typeof window !== 'undefined' ? window.getSelection?.()?.toString() || '' : '';
    const selWord = extractQuickLookupWord(liveSel)
      || rightClickSelWord
      || (dictState.selActionOpen ? dictState.selActionWord : '');
    rightClickSelWord = '';
    closeSelectionAction();
    const canClear = para?.isName
      ? (!isReadonlyName && !!String(nameTr || '').trim() && nameTr !== para.name)
      : !para?.readOnly && !!displayTrans.trim();
    const items = [
      selWord
        ? { id: 'lookupSel', label: `查词：「${selWord}」`, hint: shortcutLabel('dict.open') }
        : { id: 'openDict', label: '打开词典查词', hint: shortcutLabel('dict.open') },
      { sep: true },
      { id: 'copyOrig', label: '复制原文到剪贴板' },
      { id: 'copyOrigToTrans', label: '复制原文到译文', disabled: !!(para?.isName || para?.readOnly) },
      { id: 'viewRaw', label: '查看本行原始句子', hint: '工作区' },
      { sep: true },
      ...(IS_NO_MT ? [] : [{ id: 'mtRow', label: '机翻本行', hint: shortcutLabel('mt.currentRow'), disabled: !!(para?.isName || para?.readOnly) }]),
      { id: 'clearRow', label: para?.isName ? '重置本行译名' : '清空本行译文', disabled: !canClear, danger: true },
      { sep: true },
      { id: 'approve', label: st.key === 'approved' ? '取消已定稿标记' : '标记为已定稿' },
      { id: 'issue', label: st.key === 'issue' ? '取消有问题标记' : '标记为有问题', hint: shortcutLabel('proof.toggleIssue') },
      { id: 'annotate', label: '添加校对批注', hint: shortcutLabel('row.annotate') },
      { id: 'captureKb', label: '收入校对译注库', hint: shortcutLabel(para?.isName ? 'name.kbCapture' : 'row.kbCapture') },
    ];
    openContextMenu({
      x,
      y,
      items,
      onSelect: (item) => {
        if (item.id === 'lookupSel') void lookupByPreference(selWord, x, y, 'selection');
        else if (item.id === 'openDict') openDictInspector();
        else if (item.id === 'copyOrig') copyOriginal();
        else if (item.id === 'copyOrigToTrans') oncopyorigtotrans?.(index, capturedDocId);
        else if (item.id === 'viewRaw') {
          onfocusrow?.(index);
          openWorkbench('raw');
        }
        else if (item.id === 'clearRow') onclearrow?.(index, capturedDocId);
        else if (item.id === 'approve') onproofstatus?.(index, 'approved', capturedDocId);
        else if (item.id === 'issue') onproofstatus?.(index, 'issue', capturedDocId);
        else if (item.id === 'annotate') annoComposerOpen = true;
        else if (item.id === 'captureKb') {
          void openKbCaptureFromRow({ doc: documentsStore.getById(capturedDocId), rowIndex: index, selectedText: selWord });
        }
        else if (item.id === 'mtRow') onmtrow?.(index, capturedDocId);
      },
    });
  }

  function handleCardContextMenu(e) {
    // 严格遵守 rowmenu.js 安全契约：译文框与输入框内绝不接管原生右键菜单（保住粘贴与输入法）
    const tag = e.target?.tagName;
    if (tag === 'TEXTAREA' || tag === 'INPUT') return;
    e.preventDefault();
    openRowMenu(e.clientX, e.clientY);
  }

  function describeQa(q) {
    if (!q) return '';
    if (q.kind === 'term') return `术语未用：${q.term} → ${q.expect}`;
    if (q.kind === 'token') return `缺失占位符：${q.value}`;
    if (q.kind === 'punct') return q.unbalanced ? '引号「」未成对' : `半角标点：${q.ch} → ${q.suggest}`;
    if (q.kind === 'kinjiru') return `避头尾异常：${q.ch}`;
    if (q.kind === 'control') return q.unbalanced ? `控制符未配对：${q.ch}` : q.fullwidth ? `控制符疑误敲全角：${q.ch}` : `控制符缺失：${q.ch}`;
    if (q.kind === 'kana') return `疑似遗留平假名：${q.value}`;
    return '待核查项';
  }
  function handleOrigMouseUp(e) {
    if (e.button !== 0 || e.target?.closest?.('button')) return;
    const sel = typeof window !== 'undefined' ? window.getSelection?.() : null;
    if (sel && !sel.isCollapsed && extractQuickLookupWord(sel.toString())) {
      return;
    }
    onfocusrow?.(index);
  }

  function origLookupActions(node) {
    const isButton = (event) => event.target?.closest?.('.ctrl-chip, .term-hit');
    const captureSelection = (event) => {
      if (event.button !== 0 || isButton(event)) return;
      if (event.detail <= 1) hadSelectionBeforeOrigClick = !!window.getSelection()?.toString().trim();
      // Keep the existing selection and suppress the browser's double-click selection.
      if (event.altKey || (event.detail === 2 && !hadSelectionBeforeOrigClick)) event.preventDefault();
    };
    const lookup = (event) => {
      if (event.type === 'click' ? !event.altKey : event.altKey) return;
      if (isButton(event) || hadSelectionBeforeOrigClick || window.getSelection()?.toString().trim()) return;
      const { clientX: x, clientY: y } = event;
      const doc = node.ownerDocument;
      const point = doc.caretPositionFromPoint?.(x, y);
      const caret = point ? null : doc.caretRangeFromPoint?.(x, y);
      const container = point?.offsetNode ?? caret?.startContainer;
      const offset = point?.offset ?? caret?.startOffset;
      if (!container || !node.contains(container)) return;

      const range = doc.createRange();
      let hitOffset = offset;
      if (container.nodeType === Node.TEXT_NODE) {
        // A caret can land after the glyph under the pointer, including at a word boundary.
        for (const i of [offset, offset - 1]) {
          if (i < 0 || i >= container.length) continue;
          range.setStart(container, i);
          range.setEnd(container, i + 1);
          if ([...range.getClientRects()].some((rect) =>
            x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom)) {
            hitOffset = i;
            break;
          }
        }
      }
      // 提取纯日文文本并跳过 .ctrl-chip，避免控制符内容干扰分词与查词
      let cleanText = '';
      let cleanOffset = -1;
      const walk = (cur) => {
        if (!cur) return;
        if (cur.nodeType === Node.ELEMENT_NODE && cur.classList?.contains('ctrl-chip')) {
          cleanText += ' ';
          return;
        }
        if (cur.nodeType === Node.TEXT_NODE) {
          if (cur === container) cleanOffset = cleanText.length + hitOffset;
          cleanText += cur.nodeValue || '';
          return;
        }
        const children = cur.childNodes;
        for (let i = 0; i < children.length; i++) {
          if (cur === container && i === hitOffset && cleanOffset < 0) cleanOffset = cleanText.length;
          walk(children[i]);
        }
        if (cur === container && hitOffset >= children.length && cleanOffset < 0) cleanOffset = cleanText.length;
      };
      walk(node);
      if (cleanOffset < 0) return;
      const word = extractWordAtOffset(cleanText, cleanOffset);
      if (word) void lookupByPreference(word, x, y, 'selection');
    };
    node.addEventListener('mousedown', captureSelection);
    node.addEventListener('mouseup', handleOrigMouseUp);
    node.addEventListener('click', lookup);
    node.addEventListener('dblclick', lookup);
    return {
      destroy() {
        node.removeEventListener('mousedown', captureSelection);
        node.removeEventListener('mouseup', handleOrigMouseUp);
        node.removeEventListener('click', lookup);
        node.removeEventListener('dblclick', lookup);
      },
    };
  }

  function cardActions(node) {
    const onMouseDown = (e) => {
      if (e.button === 2) {
        const rawSel = typeof window !== 'undefined' ? window.getSelection?.()?.toString() || '' : '';
        rightClickSelWord = extractQuickLookupWord(rawSel)
          || (dictState.selActionOpen ? dictState.selActionWord : '');
        return;
      }
      if (e.target?.closest?.('.row-pin')) return;
      if (e.target?.closest?.('.orig-content') && !e.target?.closest?.('button')) return;
      onfocusrow?.(index);
    };
    const onCtx = (e) => handleCardContextMenu(e);
    node.addEventListener('mousedown', onMouseDown);
    node.addEventListener('contextmenu', onCtx);
    return {
      destroy() {
        node.removeEventListener('mousedown', onMouseDown);
        node.removeEventListener('contextmenu', onCtx);
      },
    };
  }
</script>

<article
  bind:this={rowEl}
  use:cardActions
  class="row-card"
  class:active
  class:is-split={split}
  class:is-name={para?.isName}
  data-row-index={index}
  data-state={st.key}
  role="listitem"
>
  <div class="spine" aria-hidden="true">
    <i class="spine-orig"></i>
    <i class="spine-state"></i>
  </div>

  <button type="button" class="row-pin" aria-pressed={pinned} aria-label="行书签" title={shortcutHint('edit.togglePin', '行书签')}
    onclick={(event) => { event.stopPropagation(); ontogglepin?.(index); }}>
    <Icon name="pin" size={13} />
  </button>

  <div class="body">
    {#if prevContext}
      <div class="prev-context-hint" lang="ja" title="前一句上下文（角色专席通读提示）">
        <span class="prev-sp">↑ {prevContext.speaker}：</span>
        <span class="prev-txt">{prevContext.text}</span>
      </div>
    {/if}
    {#if showMeta}
      <header class="meta-bar tabular">
        <div class="meta-left">
          <span class="row-num">#{index + 1}</span>
          {#if para?.id}
            <span class="row-id">{para.id}</span>
          {/if}
          {#if para?.isName}
            <span class="kind-chip">人名定义</span>
          {/if}
          <span class="state-chip state--{st.key}">{st.glyph} {st.label}</span>
          {#if src === 'mt' && !IS_NO_MT}
            <span class="src-chip">机翻</span>
          {:else if src === 'tm'}
            <span class="src-chip">记忆</span>
          {/if}
          {#if mtLoading}
            <span class="src-chip mt-live">机翻中…</span>
          {/if}
          {#if openAnnoCount > 0}
            <span class="src-chip">{openAnnoCount} 条批注</span>
          {/if}
        </div>

        {#if !para?.isName}
          <div class="meta-right">
            {#if prefs.byteLimit > 0}
              <span
                class="meter level--{byteLv}"
                title={formatByteTitle(byteVal, prefs.byteLimit, prefs.byteEncoding)}
              >
                <b>{byteVal}</b>/{prefs.byteLimit} {encodingLabel(prefs.byteEncoding)}
              </span>
            {/if}
            {#if prefs.widthLimit > 0}
              <button
                type="button"
                class="meter meter-btn level--{widthLv}"
                title={formatWidthTitle(widthVal, prefs.widthLimit)}
                aria-expanded={wrapOpen}
                onclick={(e) => {
                  e.stopPropagation();
                  wrapOpen = !wrapOpen;
                }}
              >
                <b>{formatWidth(widthVal)}</b>/{prefs.widthLimit}字位
              </button>
            {/if}
          </div>
        {/if}
      </header>
    {/if}

    {#if para?.isName}
      <div class="name-row">
        <span class="name-orig">{para.name || para.content}</span>
        <Icon name="arrow-right" size={14} />
        <input
          bind:this={nameEl}
          class="name-edit"
          type="text"
          value={nameTr}
          readonly={isReadonlyName}
          disabled={isReadonlyName}
          placeholder={isReadonlyName ? '此格式未配置译名写回位置（只读）' : '输入中文译名…'}
          aria-label="第 {index + 1} 行人名译名"
          autocomplete="off"
          spellcheck="false"
          onfocus={() => onfocusrow?.(index)}
          onblur={() => {
            onblurrow?.(index);
            if (nameEl) {
              onrememberselection?.(index, {
                field: 'name',
                start: nameEl.selectionStart,
                end: nameEl.selectionEnd,
                direction: nameEl.selectionDirection,
              });
            }
          }}
          oninput={(e) => {
            if (!isReadonlyName) onnameinput?.(index, e.currentTarget.value);
          }}
          use:registerShortcutContext={nameShortcutContext}
          onkeydown={handleNameKeydown}
        />
      </div>
    {:else}
      <div class="cols">
        <div class="orig-row">
          {#if para?.name}
            <span class="speaker-orig" title={para.name}>{speakerAlias || para.name}</span>
          {:else if reserveSpeakerCol}
            <span class="speaker-spacer" aria-hidden="true"></span>
          {/if}
          <div bind:this={origEl} class="orig-content" lang="ja" use:origLookupActions>
            {#each origSegments as seg, sIdx (sIdx)}
              {#if seg.type === 'token'}
                <button
                  type="button"
                  class="ctrl-chip tabular"
                  class:is-matched={!!seg.matched}
                  title="引擎控制符 {seg.text}（点击插入译文光标处）"
                  onmousedown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onclick={(e) => {
                    e.stopPropagation();
                    insertAtCursor(seg.text);
                  }}
                >
                  {seg.label}
                </button>
              {:else if seg.type === 'term'}
                <button
                  type="button"
                  class="term-hit"
                  class:tone-1={seg.tone === 1}
                  class:tone-2={seg.tone === 2}
                  title={termTitle(seg)}
                  onmousedown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onclick={(e) => {
                    e.stopPropagation();
                    const selText = typeof window !== 'undefined' ? window.getSelection?.()?.toString().trim() || '' : '';
                    if (selText) return;
                    insertAtCursor(seg.dst);
                  }}
                >
                  {seg.text}
                </button>
              {:else if seg.type === 'mark'}
                <mark class="search-mark">{seg.text}</mark>
              {:else}
                {seg.text}
              {/if}
            {/each}
          </div>
        </div>

        <div class="trans-row">
          {#if para?.name}
            {#if isReadonlyName}
              <span
                class="speaker-orig speaker-readonly"
                title={para.name}
              >
                {speakerAlias || nameTr || para.name}
              </span>
            {:else}
              <input
                bind:this={nameEl}
                class="speaker-edit"
                type="text"
                value={nameTr || para.name}
                aria-label="第 {index + 1} 行说话人译名"
                title={(nameTr || para.name) + '（点击编辑说话人译名）'}
                autocomplete="off"
                spellcheck="false"
                onfocus={() => onfocusrow?.(index)}
                onblur={() => onblurrow?.(index)}
                oninput={(e) => onnameinput?.(index, e.currentTarget.value)}
                use:registerShortcutContext={nameShortcutContext}
                onkeydown={handleNameKeydown}
              />
            {/if}
          {:else if reserveSpeakerCol}
            <span class="speaker-spacer" aria-hidden="true"></span>
          {/if}

          <div class="trans-box" class:has-brackets={showLockedBrackets}>
            {#if showLockedBrackets}
              <span class="bkt" aria-hidden="true">「</span>
            {/if}
            <textarea
              bind:this={transEl}
              class="trans-input"
              rows="1"
              wrap="soft"
              value={displayTrans}
              readonly={!!para?.readOnly}
              placeholder={para?.readOnly ? '此 Ren’Py 翻译块为只读' : '在此输入译文…'}
              title={para?.readOnly ? '此 Ren’Py 翻译块为只读' : undefined}
              aria-label="第 {index + 1} 行译文"
              autocomplete="off"
              spellcheck="false"
              onfocus={focusTranslation}
              onblur={(e) => {
                clearBracketSeed(e.currentTarget);
                onblurrow?.(index);
                closeSuggest();
                if (transEl) {
                  onrememberselection?.(index, {
                    field: 'trans',
                    start: transEl.selectionStart,
                    end: transEl.selectionEnd,
                    direction: transEl.selectionDirection,
                  });
                }
              }}
              oncompositionstart={() => {
                isComposing = true;
                closeSuggest();
              }}
              oncompositionend={(e) => {
                isComposing = false;
                const el = e.currentTarget;
                if (bracketSeed) commitTranslation(el, el.value, el.selectionStart, el.selectionEnd);
                updateSuggest();
              }}
              onbeforeinput={handleTransBeforeInput}
              oninput={(e) => {
                const el = e.currentTarget;
                if (bracketSeed && (isComposing || e.isComposing)) return;
                commitTranslation(el, el.value, el.selectionStart, el.selectionEnd);
                autoResize();
                updateSuggest();
              }}
              use:registerShortcutContext={transShortcutContext}
              onkeydown={handleTransKeydown}
            ></textarea>
            {#if showLockedBrackets}
              <span class="bkt bkt-close" aria-hidden="true">」</span>
            {/if}

            {#if sgItems.length > 0}
              <div class="suggest-pop" role="listbox" aria-label="输入建议">
                {#each sgItems as item, si (item.src + ':' + item.dst + ':' + si)}
                  <button
                    type="button"
                    class="sg-item"
                    class:selected={si === sgSel}
                    role="option"
                    aria-selected={si === sgSel}
                    onmousedown={(e) => {
                      e.preventDefault();
                      applySuggestion(item);
                    }}
                    onclick={() => applySuggestion(item)}
                  >
                    <span class="sg-kind">{item.kind === 'snippet' ? '片段' : '术语'}</span>
                    <span class="sg-src">{item.src}</span>
                    <span class="sg-dst">{item.dst}</span>
                  </button>
                {/each}
              </div>
            {/if}
          </div>
        </div>
      </div>

      {#if mtLoading && mtPreview}
        <div class="mt-stream-preview" aria-live="polite">
          <span class="mt-stream-label">流式草稿</span>
          <span class="mt-stream-text">{mtPreview}</span>
        </div>
      {/if}

      {#if wrapOpen && prefs.widthLimit > 0}
        <div class="wrap-preview">
          <div class="wrap-head">
            <span>对话框折行预览（按 {prefs.widthLimit} 全角字位 · 共 {wrapLines.length} 行{wrapLines.length > 3 ? ' · 超出 3 行建议精简或分段' : ''}）</span>
            {#if breakHint}
              <button type="button" class="mini-btn accent" onclick={insertSuggestedBreak}>
                插入建议换行
              </button>
            {/if}
          </div>
          <div class="wrap-lines">
            {#each wrapLines as line, li (li)}
              <div class="wrap-line" class:is-over={line.over} class:is-page-split={li === 3}>
                <span class="tabular">{li + 1}</span>
                <span>{line.text || ' '}</span>
              </div>
            {/each}
          </div>
        </div>
      {/if}
    {/if}

    {#if showActionBar}
      <footer class="action-bar">
        <div class="action-left">
          {#if firstQa}
            {#if firstQa.kind === 'term'}
              <button
                type="button"
                class="qa-pill clickable"
                title="点击在光标处插入约定译名"
                onmousedown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onclick={(e) => {
                  e.stopPropagation();
                  insertAtCursor(firstQa.expect);
                }}
              >
                ◈ {describeQa(firstQa)}
              </button>
            {:else}
              <span class="qa-pill">◈ {describeQa(firstQa)}</span>
            {/if}
          {/if}
        </div>

        <div class="action-right">
          {#if proofEnabled}
            <button
              type="button"
              class="mini-btn"
              class:on-approved={st.key === 'approved'}
              onclick={() => onproofstatus?.(index, 'approved')}
            >
              <Icon name="check" size={13} />
              <span>通过</span>
            </button>
            <button
              type="button"
              class="mini-btn"
              class:on-issue={st.key === 'issue'}
              onclick={() => onproofstatus?.(index, 'issue')}
            >
              <Icon name="alert-triangle" size={13} />
              <span>问题</span>
            </button>
            <button
              type="button"
              class="mini-btn"
              title={shortcutHint('row.annotate', '添加批注')}
              onclick={() => (annoComposerOpen = !annoComposerOpen)}
            >
              <Icon name="message-square" size={13} />
              <span>批注</span>
            </button>
          {/if}
        </div>
      </footer>
    {/if}

    <RowAnnotations
      {docId}
      rowIndex={index}
      {annotations}
      composerOpen={annoComposerOpen}
      onclosecomposer={() => (annoComposerOpen = false)}
    />
  </div>

  <div class="side-tools">
    {#if !para?.isName}
      <button
        type="button"
        class="side-icon-btn"
        aria-label="复制第 {index + 1} 行原文"
        title="复制原文到剪贴板"
        onmousedown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onclick={(e) => {
          e.stopPropagation();
          copyOriginal();
        }}
      >
        <Icon name="copy" size={14} />
      </button>
    {/if}
    <button
      type="button"
      class="side-icon-btn"
      aria-label="第 {index + 1} 行更多操作"
      title="更多行操作"
      onmousedown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onclick={(e) => {
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        openRowMenu(rect.left, rect.bottom + 4);
      }}
    >
      <Icon name="more-horizontal" size={14} />
    </button>
  </div>
</article>

<style>
  .row-pin {
    position: absolute;
    inset-inline-start: -12px;
    top: 4px;
    display: grid;
    place-items: center;
    width: 20px;
    height: 24px;
    padding: 0;
    border: 0;
    border-radius: var(--r-sm);
    background: var(--surface-base);
    color: var(--ink-mid);
    cursor: pointer;
    opacity: 0;
  }
  .row-card:hover .row-pin, .row-pin:focus-visible, .row-pin[aria-pressed='true'] { opacity: 1; }
  .row-pin[aria-pressed='true'] { color: var(--accent); }
  @media (hover: none) {
    .row-card.active .row-pin { opacity: 1; }
  }

  .row-card {
    position: relative;
    width: 100%;
    max-width: 1040px;
    margin: 0 auto var(--row-gap);
    display: flex;
    border-radius: var(--r-md);
    border: 1px solid transparent;
    transition: background var(--dur-base) var(--ease-out),
      border-color var(--dur-base) var(--ease-out);
  }

  .row-card.is-split {
    max-width: 1440px;
  }

  .row-card:hover {
    background: var(--ov-hover);
  }

  .row-card.active {
    background: color-mix(in srgb, var(--surface-panel) calc(var(--manuscript-alpha, 1) * 100%), transparent);
    border-color: var(--border-soft);
  }

  /* 左缘双股状态脊线 */
  .spine {
    width: 3px;
    margin: 8px 0 8px 6px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    flex-shrink: 0;
  }

  .spine i {
    flex: 1;
    border-radius: 2px;
    display: block;
  }

  .spine-orig {
    background: var(--spine-orig);
  }

  .row-card[data-state="todo"] .spine-state {
    background: var(--st-todo);
  }

  .row-card[data-state="pending"] .spine-state {
    background: var(--st-pending);
  }

  .row-card[data-state="issue"] .spine-state {
    background: var(--st-issue);
  }

  .row-card[data-state="approved"] .spine-state {
    background: var(--st-approved);
  }

  .body {
    flex: 1;
    min-width: 0;
    padding: var(--row-pad-y) var(--sp-4);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .meta-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    font-size: var(--fs-caption);
    color: var(--ink-dim);
  }

  .meta-left,
  .meta-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .row-num {
    color: var(--ink-mid);
    font-weight: 500;
  }

  .state-chip,
  .kind-chip,
  .src-chip {
    padding: 1px 6px;
    border-radius: var(--r-pill);
    font-size: var(--fs-caption);
    border: 1px solid var(--border-hair);
    background: var(--surface-raised);
    color: var(--ink-mid);
  }

  .state--approved {
    background: var(--st-approved-bg);
    border-color: var(--st-approved-bd);
    color: var(--st-approved);
  }

  .state--issue {
    background: var(--st-issue-bg);
    border-color: var(--st-issue-bd);
    color: var(--st-issue);
  }

  .state--pending {
    background: var(--st-pending-bg);
    border-color: var(--st-pending-bd);
    color: var(--st-pending);
  }

  .meter {
    font-size: var(--fs-caption);
    color: var(--ink-dim);
  }

  .meter b {
    font-weight: 600;
  }

  .meter-btn {
    border: 0;
    padding: 1px 5px;
    border-radius: var(--r-xs);
    background: transparent;
    font-family: inherit;
    cursor: pointer;
  }

  .meter-btn:hover {
    background: var(--ov-hover);
  }

  .level--near {
    color: var(--st-pending);
  }

  .level--over {
    color: var(--st-issue);
  }

  .cols {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .row-card.is-split .cols {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--sp-5);
    align-items: start;
  }

  .orig-row,
  .trans-row {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    min-width: 0;
  }

  .speaker-orig,
  .speaker-edit,
  .speaker-spacer {
    width: var(--speaker-col-w, 108px);
    flex-shrink: 0;
    margin: 0;
  }

  .row-card.is-split .speaker-orig,
  .row-card.is-split .speaker-edit,
  .row-card.is-split .speaker-spacer {
    width: min(var(--speaker-col-w, 108px), 200px);
  }

  .speaker-orig,
  .speaker-edit {
    color: var(--ink-speaker);
    font-size: var(--fs-body);
    font-weight: 600;
    line-height: 1.55;
    padding: 4px 6px;
    border: 1px solid transparent;
    border-radius: var(--r-xs);
  }

  .speaker-orig {
    white-space: normal;
    word-break: break-word;
  }

  .speaker-edit {
    background: transparent;
    font-family: var(--font-trans);
  }

  .speaker-edit:hover {
    border-color: var(--border-hair);
  }

  .speaker-edit:focus {
    background: var(--surface-raised);
    border-color: var(--accent-border);
  }

  .orig-content {
    flex: 1;
    min-width: 0;
    padding: 2px 6px;
    border: 1px solid transparent;
    color: var(--ink-orig);
    font-family: var(--font-orig);
    font-size: var(--fs-orig, 16px);
    line-height: 1.72;
    word-break: break-word;
    white-space: pre-wrap;
  }

  /* 引擎控制符轻芯片 */
  .ctrl-chip {
    display: inline-flex;
    align-items: center;
    padding: 0 5px;
    margin: 0 2px;
    border: 1px solid var(--border-hair);
    border-radius: var(--r-xs);
    background: var(--token-bg);
    color: var(--token-ink);
    font-size: var(--fs-caption);
    line-height: 1.4;
    cursor: pointer;
    vertical-align: baseline;
  }

  .ctrl-chip:hover {
    border-color: var(--accent-border);
    color: var(--ink-hi);
  }

  .term-hit {
    display: inline;
    padding: 1px 4px;
    margin-inline: 1px;
    border: 0;
    border-radius: 3px;
    background: var(--term-tint);
    color: var(--ink-hi);
    font: inherit;
    cursor: pointer;
  }

  .term-hit:hover {
    background: var(--term-tint-hover);
  }

  .term-hit.tone-1 {
    background: var(--term-tint-1);
  }

  .term-hit.tone-1:hover {
    background: var(--term-tint-1-hover);
  }

  .term-hit.tone-2 {
    background: var(--term-tint-2);
  }

  .term-hit.tone-2:hover {
    background: var(--term-tint-2-hover);
  }

  .search-mark {
    background: var(--st-pending-bg);
    color: var(--ink-hi);
    border-radius: 2px;
    padding: 0 1px;
  }

  .ctrl-chip.is-matched {
    background: var(--st-pending-bg);
    border-color: var(--st-pending);
    color: var(--ink-hi);
  }

  .speaker-readonly {
    opacity: 0.78;
    cursor: default;
  }

  .wrap-line.is-over {
    color: var(--st-issue);
  }

  .trans-box {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: flex-start;
  }

  .trans-box.has-brackets {
    padding: 2px 6px;
    border-radius: var(--r-sm);
    border: 1px solid transparent;
    background: transparent;
  }

  .row-card.active .trans-box.has-brackets {
    background: color-mix(in srgb, var(--surface-raised) calc(var(--manuscript-alpha, 1) * 100%), transparent);
    border-color: var(--border-hair);
  }

  .trans-box.has-brackets:focus-within {
    background: color-mix(in srgb, var(--surface-raised) calc(var(--manuscript-alpha, 1) * 100%), transparent);
    border-color: var(--accent-border);
  }

  .bkt {
    color: var(--ink-dim);
    font-family: var(--font-trans);
    font-size: var(--fs-trans, 17px);
    line-height: 1.72;
    user-select: none;
    flex-shrink: 0;
  }

  .bkt-close {
    align-self: flex-end;
  }

  .trans-input {
    flex: 1;
    min-width: 0;
    width: 100%;
    resize: none;
    overflow: hidden;
    padding: 2px 6px;
    border-radius: var(--r-sm);
    border: 1px solid transparent;
    background: transparent;
    color: var(--ink-trans);
    font-family: var(--font-trans);
    font-size: var(--fs-trans, 17px);
    line-height: 1.72;
  }

  .trans-box.has-brackets .trans-input {
    padding: 0;
    border: 0;
    border-radius: 0;
  }

  .trans-input::placeholder {
    color: var(--ink-dim);
    font-size: var(--fs-body);
  }

  .row-card.active .trans-input {
    background: color-mix(in srgb, var(--surface-raised) calc(var(--manuscript-alpha, 1) * 100%), transparent);
    border-color: var(--border-hair);
  }

  .trans-input:focus {
    background: color-mix(in srgb, var(--surface-raised) calc(var(--manuscript-alpha, 1) * 100%), transparent);
    border-color: var(--accent-border);
  }

  .row-card.active .trans-box.has-brackets .trans-input,
  .trans-box.has-brackets .trans-input:focus,
  .trans-box.has-brackets .trans-input:focus-visible {
    background: transparent;
    border-color: transparent;
    outline: none;
  }

  .name-row {
    display: flex;
    align-items: center;
    gap: 10px;
    color: var(--ink-mid);
  }

  .name-orig {
    color: var(--ink-speaker);
    font-weight: 600;
  }

  .name-edit {
    flex: 1;
    max-width: 320px;
    height: 30px;
    padding: 0 10px;
    border-radius: var(--r-sm);
    border: 1px solid var(--border-soft);
    background: var(--surface-raised);
    color: var(--ink-trans);
    font-family: var(--font-trans);
    font-size: var(--fs-body);
  }

  .suggest-pop {
    position: absolute;
    left: 0;
    top: calc(100% + 4px);
    z-index: var(--z-popover);
    min-width: 220px;
    max-width: 360px;
    padding: 4px;
    border-radius: var(--r-md);
    background: var(--surface-overlay);
    box-shadow: var(--shadow-popover);
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .sg-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    border: 0;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--ink);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    text-align: left;
    cursor: pointer;
  }

  .sg-item.selected {
    background: var(--accent-soft);
    color: var(--ink-hi);
  }

  .sg-kind {
    color: var(--ink-dim);
    font-size: var(--fs-caption);
  }

  .sg-src {
    color: var(--ink-mid);
  }

  .sg-dst {
    margin-left: auto;
    color: var(--ink-hi);
    font-weight: 500;
  }

  .wrap-preview {
    padding: 8px 10px;
    border-radius: var(--r-sm);
    border: 1px solid var(--border-hair);
    background: var(--surface-base);
    font-size: var(--fs-caption);
  }

  .wrap-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    color: var(--ink-mid);
    margin-bottom: 6px;
  }

  .wrap-lines {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-family: var(--font-trans);
    color: var(--ink);
  }

  .wrap-line {
    display: flex;
    gap: 8px;
  }

  .wrap-line > span:first-child {
    color: var(--ink-dim);
    min-width: 18px;
  }

  .action-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    padding-top: 4px;
    border-top: 1px solid var(--border-hair);
  }

  .action-left,
  .action-right {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .qa-pill {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: var(--r-pill);
    border: 1px solid var(--st-pending-bd);
    background: var(--st-pending-bg);
    color: var(--st-pending);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
  }

  .qa-pill.clickable {
    cursor: pointer;
  }

  .qa-pill.clickable:hover {
    filter: brightness(1.08);
  }

  .mini-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 8px;
    border: 1px solid transparent;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--ink-mid);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    cursor: pointer;
  }

  .mini-btn:hover {
    background: var(--ov-hover);
    color: var(--ink-hi);
  }

  .mini-btn.accent {
    background: var(--accent-soft);
    border-color: var(--accent-border);
    color: var(--accent);
  }

  .mini-btn.on-approved {
    background: var(--st-approved-bg);
    border-color: var(--st-approved-bd);
    color: var(--st-approved);
  }

  .mini-btn.on-issue {
    background: var(--st-issue-bg);
    border-color: var(--st-issue-bd);
    color: var(--st-issue);
  }

  .side-tools {
    width: 30px;
    flex-shrink: 0;
    padding: var(--row-pad-y) 6px var(--row-pad-y) 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    opacity: 0;
    transition: opacity var(--dur-fast) var(--ease-out);
  }

  .row-card:hover .side-tools,
  .row-card.active .side-tools,
  .row-card:focus-within .side-tools {
    opacity: 1;
  }

  .side-icon-btn {
    width: 24px;
    height: 24px;
    padding: 0;
    border: 1px solid transparent;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--ink-dim);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .side-icon-btn:hover {
    background: var(--ov-hover);
    border-color: var(--border-hair);
    color: var(--ink-hi);
  }

  .src-chip.mt-live {
    color: var(--accent);
    border-color: var(--accent-border);
    background: var(--accent-soft);
  }

  .mt-stream-preview {
    margin-top: 6px;
    padding: 6px 10px;
    border-radius: var(--r-sm);
    border: 1px dashed var(--accent-border);
    background: var(--accent-soft);
    display: flex;
    align-items: baseline;
    gap: 8px;
    font-size: var(--fs-caption);
  }

  .mt-stream-label {
    flex-shrink: 0;
    color: var(--accent);
    font-weight: 600;
  }

  .mt-stream-text {
    color: var(--ink-trans);
    font-family: var(--font-trans);
    word-break: break-word;
  }

  .prev-context-hint {
    display: flex;
    align-items: baseline;
    gap: 4px;
    margin-bottom: 6px;
    padding: 3px 8px;
    border-radius: var(--r-xs);
    background: var(--surface-raised);
    color: var(--ink-dim);
    font-size: var(--fs-caption);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .prev-sp {
    flex-shrink: 0;
    color: var(--ink-speaker);
  }

  .prev-txt {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .wrap-line.is-page-split {
    border-top: 1px dashed var(--st-pending);
    padding-top: 4px;
    margin-top: 2px;
  }
</style>
