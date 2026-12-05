<script>
  import { onDestroy, untrack } from 'svelte';
  import RowCard from './RowCard.svelte';
  import ProofFilterBar from './ProofFilterBar.svelte';
  import Icon from '../primitives/Icon.svelte';
  import Button from '../primitives/Button.svelte';
  import { activeSceneForRow, extractSceneOutline } from '../../core/scene-outline.js';
  import { createRowHeightModel } from '../../core/virtuallist.js';
  import { computeMatches, replaceOnce } from '../../core/search.js';
  import { termEntries } from '../../core/qa.js';
  import { computeSpeakerColWidth } from './row-segments.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import { workspace } from '../../state/workspace.svelte.js';
  import { settingsStore } from '../../state/settings.svelte.js';
  import { editorState, requestJumpToRow, registerActiveInsertHandler, setSpeakerFilter } from '../../state/editor.svelte.js';
import { transValue } from '../../core/parsers.js';
import { selectionFor } from '../../core/editor-navigation.js';
  import { mtState, translateSingleRow, bumpRowEditVersion } from '../../state/mt.svelte.js';
  import {
    proofState,
    noteRowInput,
    toggleRowApprove,
    toggleRowIssue,
    toggleRowPin,
    projectNavigation,
    setProofFilter,
    rowMatchesProofFilter,
  } from '../../state/proof.svelte.js';
  import { previewReplacePlan } from '../../state/workbench.svelte.js';
  import { noteDocRowChangedForHistory } from '../../state/history.svelte.js';
  import { scheduleDocAutosave } from '../../services/document-service.js';
  import { closeSelectionAction } from '../../state/dict.svelte.js';
  import { toast } from '../../state/toast.svelte.js';

  const BUFFER = 10;
  const PIN_LIMIT = 60;
  const GAP_BY_DENSITY = { compact: 6, cozy: 12, loose: 20 };

  let { doc } = $props();

  let scrollEl = $state(null);
  let findInputEl = $state(null);
  let winStart = $state(0);
  let winEnd = $state(0);
  let topSpace = $state(0);
  let botSpace = $state(0);
  let focusedRowIndex = $state(-1);
  let scrollRaf = false;
  let measureRaf = false;
  let scrollAnimRaf = 0;
  let scrollAnimTargetIdx = -1;
  let stableScrollTop = 0;
  let stableClientH = 0;
  let lastUndoTs = {};
  let lastHandledJumpSeq = 0;
  let pendingFocusRow = -1;
  const rowRefs = {};
  const EMPTY_MATCHES = [];
  const EMPTY_ANNOS = [];

  // 每篇文档独立的虚拟高度模型（切换文档自动重置）
  const heights = createRowHeightModel(0, { estimate: 96, gap: 12 });
  let lastDocId = '';
  let lastCount = -1;
  let lastStructVer = -1;
  let lastFilterSig = '';

  const qaList = $derived(termEntries({ names: editorState.names, terms: editorState.terms }));
  const origTermMap = $derived.by(() => ({ ...editorState.names, ...editorState.terms }));
  const paras = $derived.by(() => {
    void documentsStore.structureVersion;
    return doc?.paras || [];
  });
  const hasSpeakers = $derived.by(() => {
    void documentsStore.structureVersion;
    return paras.some((p) => !!p?.name && !p?.isName);
  });
  const speakerColWidth = $derived.by(() => {
    void documentsStore.structureVersion;
    void documentsStore.contentVersion;
    return computeSpeakerColWidth(paras);
  });
  const activeRowIndex = $derived(documentsStore.activeRowIndex);
  const sceneOutline = $derived.by(() => {
    void documentsStore.contentVersion;
    return extractSceneOutline(paras, { rawText: doc?.rawText || '' });
  });
  const activeScene = $derived(activeSceneForRow(sceneOutline, activeRowIndex));
  const proofEnabled = $derived.by(() => {
    void documentsStore.listVersion;
    void documentsStore.contentVersion;
    void proofState.version;
    return !!doc?.proofEnabled;
  });
  const speakerStats = $derived.by(() => {
    void documentsStore.structureVersion;
    const counts = Object.create(null);
    for (const p of paras) {
      if (!p || p.isName || !p.name) continue;
      counts[p.name] = (counts[p.name] || 0) + 1;
    }
    return Object.entries(counts).sort((a, b) => b[1] - a[1]);
  });

  const isFiltered = $derived((proofEnabled && proofState.filter !== 'all') || Boolean(editorState.speakerFilter));
  const filteredIndices = $derived.by(() => {
    if (!isFiltered) return null;
    void proofState.version;
    void documentsStore.contentVersion;
    void documentsStore.structureVersion;
    const filter = proofState.filter;
    const sp = editorState.speakerFilter;
    const out = [];
    for (let i = 0; i < paras.length; i++) {
      const p = paras[i];
      if (!p) continue;
      if (sp && (p.isName || p.name !== sp)) continue;
      if (proofEnabled && filter !== 'all' && !rowMatchesProofFilter(p, true, filter)) continue;
      out.push(i);
    }
    return out;
  });
  const totalCount = $derived(isFiltered ? (filteredIndices?.length || 0) : paras.length);
  const filterSig = $derived(
    `${proofEnabled ? proofState.filter : 'off'}|${editorState.speakerFilter}|${filteredIndices?.[0] ?? -1}:${filteredIndices?.[filteredIndices.length - 1] ?? -1}`,
  );

  // 按行索引分组搜索命中，避免每张可见 RowCard 线性扫描全篇 matches
  const matchesByRow = $derived.by(() => {
    const list = editorState.matches;
    if (!list || !list.length) return null;
    const grouped = Object.create(null);
    for (const m of list) {
      if (!grouped[m.i]) grouped[m.i] = [];
      grouped[m.i].push(m);
    }
    return grouped;
  });

  // 根据密度同步行距
  $effect(() => {
    const gap = GAP_BY_DENSITY[settingsStore.current.density] || 12;
    heights.setGap(gap);
    recalcWindow();
  });

  // 切换文档、重新解码或过滤后行数/成员变化时重置虚拟模型并恢复滚动位置
  $effect(() => {
    if (!doc) return;
    const count = totalCount;
    const sVer = documentsStore.structureVersion;
    const fSig = filterSig;
    const docChanged = doc.id !== lastDocId;
    if (docChanged || count !== lastCount || sVer !== lastStructVer || fSig !== lastFilterSig) {
      lastDocId = doc.id;
      lastCount = count;
      lastStructVer = sVer;
      lastFilterSig = fSig;
      heights.reset(count);
      if (docChanged) {
        cancelScrollAnim();
        lastUndoTs = {};
        focusedRowIndex = -1;
        pendingFocusRow = -1;
        if (scrollEl) {
          scrollEl.scrollTop = doc.scrollTop || 0;
          stableScrollTop = scrollEl.scrollTop;
          stableClientH = scrollEl.clientHeight;
        }
      }
      recalcWindow();
    }
  });

  // 滑出查找框自动聚焦
  $effect(() => {
    if (workspace.findBarOpen) {
      queueMicrotask(() => findInputEl?.focus());
    }
  });

  // 实时计算本文件搜索匹配（订阅 contentVersion / structureVersion，编辑或撤销后立即刷新）
  $effect(() => {
    void documentsStore.contentVersion;
    void documentsStore.structureVersion;
    const q = editorState.findQuery;
    if (!q || !paras.length) {
      editorState.matches = [];
      editorState.matchIndex = -1;
      return;
    }
    const hits = computeMatches(paras, q, editorState.findScope, editorState.matchCase);
    editorState.matches = hits;
    if (!hits.length) editorState.matchIndex = -1;
    else if (editorState.matchIndex < 0 || editorState.matchIndex >= hits.length) editorState.matchIndex = 0;
  });

  // 响应外部跳行请求（严格按 jumpSeq 消费一次 + 核对 jumpDocId + untrack 隔离滚动实现，绝不重放）
  $effect(() => {
    const seq = editorState.jumpSeq;
    const targetDocId = editorState.jumpDocId;
    const targetRow = editorState.jumpRowIndex;
    const wantCenter = editorState.jumpCenter;
    const wantFocus = editorState.jumpFocus;
    const currentDocId = doc?.id || '';
    if (!currentDocId || seq === 0 || seq === lastHandledJumpSeq) return;
    if (targetDocId && targetDocId !== currentDocId) return;
    lastHandledJumpSeq = seq;
    untrack(() => {
      if (!paras.length) return;
      const idx = Math.max(0, Math.min(paras.length - 1, targetRow));
      scrollToRow(idx, wantCenter, wantFocus);
    });
  });

  function slotOfOrig(origIdx) {
    if (!isFiltered) return origIdx >= 0 && origIdx < paras.length ? origIdx : -1;
    return filteredIndices ? filteredIndices.indexOf(origIdx) : -1;
  }

  function origOfSlot(slot) {
    if (!isFiltered) return slot;
    return filteredIndices ? filteredIndices[slot] : -1;
  }

  function recalcWindow() {
    if (!scrollEl || !totalCount) {
      winStart = 0;
      winEnd = 0;
      topSpace = 0;
      botSpace = 0;
      return;
    }
    const viewTop = Math.max(0, scrollEl.scrollTop - 20);
    const range = heights.visibleRange(viewTop, scrollEl.clientHeight || 640, BUFFER);
    const activeSlot = activeRowIndex >= 0 ? slotOfOrig(activeRowIndex) : -1;
    // 焦点行钉住保护（防止正在输入/IME 组合的行滚出窗口被卸载）
    if (activeSlot >= 0 && activeSlot < totalCount) {
      if (activeSlot < range.start && range.start - activeSlot <= PIN_LIMIT) range.start = activeSlot;
      else if (activeSlot >= range.end && activeSlot - range.end < PIN_LIMIT) range.end = activeSlot + 1;
    }
    if (winStart !== range.start) winStart = range.start;
    if (winEnd !== range.end) winEnd = range.end;
    const nextTop = heights.offsetOf(range.start);
    const nextBot = Math.max(0, heights.total() - heights.offsetOf(range.end));
    if (topSpace !== nextTop) topSpace = nextTop;
    if (botSpace !== nextBot) botSpace = nextBot;
  }

  // 监听滚动容器高度变化（如拖动底部工作区），防止浏览器因聚焦文本框擅自改变 scrollTop
  $effect(() => {
    const el = scrollEl;
    if (!el || typeof ResizeObserver === 'undefined') return;
    stableClientH = el.clientHeight;
    stableScrollTop = el.scrollTop;
    const ro = new ResizeObserver(() => {
      if (!scrollEl) return;
      const nextH = scrollEl.clientHeight;
      if (stableClientH > 0 && Math.abs(nextH - stableClientH) >= 1) {
        const clamped = Math.min(stableScrollTop, Math.max(0, scrollEl.scrollHeight - nextH));
        if (Math.abs(scrollEl.scrollTop - clamped) >= 1) {
          scrollEl.scrollTop = clamped;
        }
        stableScrollTop = scrollEl.scrollTop;
        if (doc) doc.scrollTop = stableScrollTop;
      }
      stableClientH = nextH;
      recalcWindow();
    });
    ro.observe(el);
    return () => ro.disconnect();
  });

  function onScroll() {
    closeSelectionAction();
    if (scrollEl) {
      const curH = scrollEl.clientHeight;
      if (stableClientH > 0 && Math.abs(curH - stableClientH) >= 1) {
        const clamped = Math.min(stableScrollTop, Math.max(0, scrollEl.scrollHeight - curH));
        if (Math.abs(scrollEl.scrollTop - clamped) >= 1) {
          scrollEl.scrollTop = clamped;
        }
        stableClientH = curH;
        stableScrollTop = scrollEl.scrollTop;
        if (doc) doc.scrollTop = stableScrollTop;
        recalcWindow();
        return;
      }
      stableClientH = curH;
      stableScrollTop = scrollEl.scrollTop;
      if (doc) doc.scrollTop = stableScrollTop;
    }
    if (scrollRaf) return;
    scrollRaf = true;
    requestAnimationFrame(() => {
      scrollRaf = false;
      recalcWindow();
    });
  }

  function onRowMeasured(slotIdx, h) {
    const prev = heights.heightOf(slotIdx);
    heights.setMeasured(slotIdx, h);
    const next = heights.heightOf(slotIdx);
    if (Math.abs(prev - next) >= 0.5 && !measureRaf) {
      measureRaf = true;
      requestAnimationFrame(() => {
        measureRaf = false;
        const nextTop = heights.offsetOf(winStart);
        const nextBot = Math.max(0, heights.total() - heights.offsetOf(winEnd));
        if (topSpace !== nextTop) topSpace = nextTop;
        if (botSpace !== nextBot) botSpace = nextBot;
      });
    }
  }

  function cancelScrollAnim() {
    if (scrollAnimRaf) {
      cancelAnimationFrame(scrollAnimRaf);
      scrollAnimRaf = 0;
    }
    scrollAnimTargetIdx = -1;
  }

  onDestroy(() => cancelScrollAnim());

  $effect(() => {
    const unregister = registerActiveInsertHandler((text, expectedDocId, expectedRowIndex, expectedGuard) => {
      if (!doc || !text) return false;
      if (expectedDocId && doc.id !== expectedDocId) return false;
      const idx = doc.activeRowIndex;
      if (Number.isInteger(expectedRowIndex) && idx !== expectedRowIndex) return false;
      if (expectedGuard && typeof expectedGuard === 'object') {
        if (Number.isInteger(expectedGuard.structRev) && (doc.structureRevision || 0) !== expectedGuard.structRev) {
          return false;
        }
      }
      const p = paras[idx];
      if (!p || p.isName) return false;
      if (expectedGuard?.paraOrig && p.orig !== expectedGuard.paraOrig) return false;
      const api = rowRefs[idx];
      if (api?.insertAtCursor) {
        api.insertAtCursor(text);
        return true;
      }
      const cur = transValue(p);
      const saved = doc.selectionsByRow?.[idx];
      let start = cur.length;
      let end = cur.length;
      if (saved && saved.field === 'trans') {
        const sel = selectionFor(saved, cur.length);
        start = sel.start;
        end = sel.end;
      }
      const next = cur.slice(0, start) + text + cur.slice(end);
      handleTransInput(idx, next, true);
      handleRememberSelection(idx, { field: 'trans', start: start + text.length, end: start + text.length, direction: 'none' });
      return true;
    });
    return () => unregister?.();
  });

  function prefersReducedMotion() {
    return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  }

  function computeGoalScrollTop(idx, slot, center = true) {
    if (!scrollEl) return 0;
    const maxTop = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
    const cardEl = scrollEl.querySelector(`[data-row-index="${idx}"]`);
    let targetTop;
    if (cardEl) {
      const hostRect = scrollEl.getBoundingClientRect();
      const cardRect = cardEl.getBoundingClientRect();
      const delta = center
        ? (cardRect.top + cardRect.height / 2) - (hostRect.top + scrollEl.clientHeight / 2)
        : (cardRect.top - hostRect.top) - 120;
      targetTop = scrollEl.scrollTop + delta;
    } else {
      const rowH = heights.heightOf(slot);
      const padTop = Number.parseFloat(getComputedStyle(scrollEl).paddingTop) || 0;
      const offset = center
        ? Math.max(0, Math.floor((scrollEl.clientHeight - rowH) / 2))
        : 120;
      targetTop = padTop + heights.offsetOf(slot) - offset;
    }
    return Math.max(0, Math.min(maxTop || targetTop, targetTop));
  }

  function scrollToRow(idx, center = true, focus = true) {
    if (!scrollEl || !paras.length) return;
    const clamped = Math.max(0, Math.min(paras.length - 1, idx));
    documentsStore.setEditorAnchor(doc.id, { activeRowIndex: clamped });

    let slot = slotOfOrig(clamped);
    if (slot < 0 && (editorState.speakerFilter || (doc.proofEnabled && proofState.filter !== 'all'))) {
      // 目标行被当前校对过滤或角色专席隐藏时自动恢复「全部」视图以确保跳行可达
      if (doc.proofEnabled && proofState.filter !== 'all') setProofFilter('all');
      if (editorState.speakerFilter) setSpeakerFilter('');
      slot = clamped;
      heights.reset(paras.length);
      lastCount = paras.length;
    }
    if (slot < 0) return;

    cancelScrollAnim();

    if (focus) {
      pendingFocusRow = clamped;
      queueMicrotask(() => {
        if (pendingFocusRow === clamped && rowRefs[clamped]?.focusInput) {
          pendingFocusRow = -1;
          rowRefs[clamped].focusInput(true);
        }
      });
    }

    const estGoal = computeGoalScrollTop(clamped, slot, center);
    if (prefersReducedMotion()) {
      for (let pass = 0; pass < 3; pass++) {
        scrollEl.scrollTop = computeGoalScrollTop(clamped, slot, center);
        stableScrollTop = scrollEl.scrollTop;
        recalcWindow();
      }
      if (center) {
        requestAnimationFrame(() => {
          if (doc?.id && scrollEl) {
            scrollEl.scrollTop = computeGoalScrollTop(clamped, slot, true);
            stableScrollTop = scrollEl.scrollTop;
          }
        });
      }
      return;
    }

    // 远距离跳转先瞬移到目标近旁，再平滑收敛最后一段；近距离（Tab/Enter）全程丝滑缓动
    const hasCard = !!scrollEl.querySelector(`[data-row-index="${clamped}"]`);
    const dist = Math.abs(estGoal - scrollEl.scrollTop);
    if (!hasCard && dist > scrollEl.clientHeight * 1.35) {
      const approach = Math.min(220, Math.round((scrollEl.clientHeight || 640) * 0.28));
      const sign = estGoal > scrollEl.scrollTop ? -1 : 1;
      scrollEl.scrollTop = Math.max(0, estGoal + sign * approach);
      stableScrollTop = scrollEl.scrollTop;
      recalcWindow();
    }

    const startTop = scrollEl.scrollTop;
    const runDist = Math.abs(estGoal - startTop);
    const duration = Math.min(250, Math.max(165, Math.round(140 + runDist * 0.22)));
    const startTime = performance.now();
    scrollAnimTargetIdx = clamped;

    const tick = (now) => {
      if (!scrollEl || !doc?.id || scrollAnimTargetIdx !== clamped) {
        scrollAnimRaf = 0;
        return;
      }
      const curSlot = slotOfOrig(clamped);
      if (curSlot < 0) {
        cancelScrollAnim();
        return;
      }
      const goalTop = computeGoalScrollTop(clamped, curSlot, center);
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      scrollEl.scrollTop = startTop + (goalTop - startTop) * eased;
      stableScrollTop = scrollEl.scrollTop;
      recalcWindow();

      if (t < 1) {
        scrollAnimRaf = requestAnimationFrame(tick);
      } else {
        scrollEl.scrollTop = computeGoalScrollTop(clamped, curSlot, center);
        stableScrollTop = scrollEl.scrollTop;
        scrollAnimRaf = 0;
        scrollAnimTargetIdx = -1;
      }
    };
    scrollAnimRaf = requestAnimationFrame(tick);
  }

  function shouldRecordUndo(i) {
    const now = Date.now();
    if (lastUndoTs[i] && now - lastUndoTs[i] < 800) return false;
    lastUndoTs[i] = now;
    return true;
  }

  function handleTransInput(i, value, forceUndo = false) {
    const p = paras[i];
    if (!p || p.readOnly) return;
    noteRowInput(doc, i);
    const nextTrans = p.brackets ? `「${value}」` : value;
    documentsStore.editRow(
      doc.id,
      i,
      { translation: nextTrans, src: 'human' },
      { recordUndo: forceUndo || shouldRecordUndo(i) },
    );
    bumpRowEditVersion(doc.id, i);
    noteDocRowChangedForHistory(doc, 1);
    scheduleDocAutosave(doc);
  }

  function handleNameInput(i, value) {
    const p = paras[i];
    if (!p || p.hasNameSlot === false) return;
    noteRowInput(doc, i);
    documentsStore.editRow(doc.id, i, { nameTr: value }, { recordUndo: shouldRecordUndo(i) });
    bumpRowEditVersion(doc.id, i);
    noteDocRowChangedForHistory(doc, 1);
    scheduleDocAutosave(doc);
  }

  function handleNavigate(fromIdx, delta) {
    const curSlot = slotOfOrig(fromIdx);
    if (curSlot >= 0) {
      const targetSlot = curSlot + delta;
      if (targetSlot < 0 || targetSlot >= totalCount) return false;
      const targetOrig = origOfSlot(targetSlot);
      if (targetOrig >= 0) {
        scrollToRow(targetOrig, true, true);
        return true;
      }
      return false;
    }
    const target = fromIdx + delta;
    if (target < 0 || target >= paras.length) return false;
    scrollToRow(target, true, true);
    return true;
  }

  function handleFocusRow(i) {
    focusedRowIndex = i;
    documentsStore.setEditorAnchor(doc.id, { activeRowIndex: i });
  }

  function handleBlurRow(i) {
    if (focusedRowIndex === i) focusedRowIndex = -1;
  }

  function handleMtRow(i, expectedDocId) {
    if (expectedDocId && doc?.id !== expectedDocId) return;
    void translateSingleRow(i, { doc });
  }

  function handleRememberSelection(i, sel) {
    if (!doc) return;
    if (!doc.selectionsByRow) doc.selectionsByRow = Object.create(null);
    doc.selectionsByRow[i] = sel;
    if (doc.activeRowIndex === i) documentsStore.setEditorAnchor(doc.id, { selection: { ...sel, rowIndex: i } });
  }

  function handleProofStatus(i, status, expectedDocId) {
    if (expectedDocId && doc?.id !== expectedDocId) return;
    if (status === 'approved') toggleRowApprove(i, doc);
    else if (status === 'issue') toggleRowIssue(i, doc);
  }

  function handleClearRow(i, expectedDocId) {
    if (expectedDocId && doc?.id !== expectedDocId) return;
    const p = paras[i];
    if (!p || p.readOnly) return;
    if (p.isName) {
      if (p.hasNameSlot === false) return;
      noteRowInput(doc, i);
      documentsStore.editRow(doc.id, i, { nameTr: p.name || '' }, { recordUndo: true });
      bumpRowEditVersion(doc.id, i);
      scheduleDocAutosave(doc);
      return;
    }
    noteRowInput(doc, i);
    documentsStore.editRow(doc.id, i, { translation: '', src: '' }, { recordUndo: true });
    bumpRowEditVersion(doc.id, i);
    scheduleDocAutosave(doc);
  }

  function handleCopyOrigToTrans(i, expectedDocId) {
    if (expectedDocId && doc?.id !== expectedDocId) return;
    const p = paras[i];
    if (!p || p.isName || p.readOnly) return;
    noteRowInput(doc, i);
    documentsStore.editRow(doc.id, i, { translation: p.content, src: 'human' }, { recordUndo: true });
    bumpRowEditVersion(doc.id, i);
    scheduleDocAutosave(doc);
  }

  function jumpMatch(delta) {
    const hits = editorState.matches;
    if (!hits.length) return;
    const next = (editorState.matchIndex + delta + hits.length) % hits.length;
    editorState.matchIndex = next;
    requestJumpToRow(hits[next].i, { docId: doc?.id || '', center: true, focus: false });
  }

  function replaceCurrentMatch() {
    const hits = editorState.matches;
    if (!hits.length || editorState.matchIndex < 0) return;
    const m = hits[editorState.matchIndex];
    const p = paras[m.i];
    if (!p || m.col === 'orig') {
      toast.info('当前命中在只读原文中，已自动跳过');
      jumpMatch(1);
      return;
    }
    if (m.col === 'name' && p.hasNameSlot === false) {
      toast.warning('该行角色名为只读结构（档案未配置译名写回槽），已跳过替换');
      jumpMatch(1);
      return;
    }
    const clone = { ...p };
    const changed = replaceOnce(clone, m, editorState.replaceQuery);
    if (changed) {
      noteRowInput(doc, m.i);
      documentsStore.editRow(
        doc.id,
        m.i,
        m.col === 'name'
          ? { nameTr: clone.nameTr }
          : { translation: clone.translation, src: 'human' },
        { recordUndo: true },
      );
      bumpRowEditVersion(doc.id, m.i);
      scheduleDocAutosave(doc);
      toast.success('已替换当前命中');
    }
  }

  function registerRowApi(idx, api) {
    rowRefs[idx] = api;
    if (pendingFocusRow === idx) {
      pendingFocusRow = -1;
      queueMicrotask(() => api?.focusInput?.(true));
    }
    return () => {
      if (rowRefs[idx] === api) delete rowRefs[idx];
    };
  }

  function prevContextOf(idx) {
    if (!editorState.speakerFilter) return null;
    for (let k = idx - 1; k >= 0; k -= 1) {
      const prev = paras[k];
      if (!prev || prev.isName || !String(prev.content || '').trim()) continue;
      return {
        speaker: prev.nameTr || prev.name || '旁白',
        text: String(prev.content || '').replace(/\s+/g, ' ').trim(),
      };
    }
    return null;
  }

  function makeSlotItem(slot, idx, pinned) {
    const p = paras[idx];
    return {
      slot,
      idx,
      pinned,
      para: p,
      prevContext: prevContextOf(idx),
      translation: p?.translation ?? '',
      nameTr: p?.nameTr ?? '',
      src: p?.src || '',
      done: !!p?.done,
      proofStatus: p?.pr?.status || 'pending',
      bookmarked: !!p?.pr?.pinned,
      annotations: p?.pr?.annotations?.length ? p.pr.annotations : EMPTY_ANNOS,
    };
  }

  const visibleSlots = $derived.by(() => {
    void proofState.version;
    void documentsStore.contentVersion;
    void documentsStore.structureVersion;
    const arr = [];
    let hasFocused = false;
    for (let s = winStart; s < winEnd && s < totalCount; s++) {
      const idx = origOfSlot(s);
      if (idx >= 0 && idx < paras.length) {
        if (idx === focusedRowIndex) hasFocused = true;
        arr.push(makeSlotItem(s, idx, false));
      }
    }
    // 远距滚动时独立保留当前正获焦/输入中的行，绝不卸载导致丢失焦点或输入法组合态
    if (focusedRowIndex >= 0 && focusedRowIndex < paras.length && !hasFocused) {
      const fSlot = slotOfOrig(focusedRowIndex);
      if (fSlot >= 0) {
        const item = makeSlotItem(fSlot, focusedRowIndex, true);
        if (fSlot < winStart) arr.unshift(item);
        else arr.push(item);
      }
    }
    return arr;
  });
</script>

<div class="stage-wrap">
  {#if workspace.findBarOpen}
    <div class="find-bar" role="search" aria-label="本文件查找与替换">
      <div class="find-row">
        <Icon name="search" size={14} />
        <input
          bind:this={findInputEl}
          bind:value={editorState.findQuery}
          type="text"
          placeholder="查找原文、译文或说话人… (Enter 下一个)"
          aria-label="查找关键词"
          onkeydown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              jumpMatch(e.shiftKey ? -1 : 1);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              workspace.findBarOpen = false;
            }
          }}
        />
        <select bind:value={editorState.findScope} aria-label="查找范围">
          <option value="all">原文+译文</option>
          <option value="orig">仅原文</option>
          <option value="trans">仅译文</option>
          <option value="name">仅名字</option>
        </select>
        <label class="case-toggle">
          <input type="checkbox" bind:checked={editorState.matchCase} />
          <span>Aa</span>
        </label>
        <span class="match-count tabular">
          {#if editorState.findQuery}
            {editorState.matches.length ? `${editorState.matchIndex + 1}/${editorState.matches.length}` : '0 命中'}
          {/if}
        </span>
        <Button variant="ghost" size="sm" onclick={() => jumpMatch(-1)} disabled={!editorState.matches.length}>上一个</Button>
        <Button variant="ghost" size="sm" onclick={() => jumpMatch(1)} disabled={!editorState.matches.length}>下一个</Button>
        <Button
          variant="ghost"
          size="sm"
          active={workspace.replaceOpen}
          onclick={() => (workspace.replaceOpen = !workspace.replaceOpen)}
        >
          替换
        </Button>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          ariaLabel="关闭查找栏"
          onclick={() => (workspace.findBarOpen = false)}
        >
          <Icon name="x" size={14} />
        </Button>
      </div>

      {#if workspace.replaceOpen}
        <div class="find-row replace-row">
          <Icon name="replace" size={14} />
          <input
            bind:value={editorState.replaceQuery}
            type="text"
            placeholder="替换为…（原文锁定只读，仅替换译文或译名）"
            aria-label="替换文本"
            onkeydown={(e) => {
              if (e.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter' && e.ctrlKey) {
                e.preventDefault();
                replaceCurrentMatch();
              }
            }}
          />
          <Button variant="secondary" size="sm" onclick={replaceCurrentMatch} disabled={!editorState.matches.length}>
            替换当前
          </Button>
          <Button
            variant="primary"
            size="sm"
            onclick={() =>
              previewReplacePlan({
                find: editorState.findQuery,
                replace: editorState.replaceQuery,
                scope: editorState.findScope === 'orig' ? 'all' : editorState.findScope,
                matchCase: editorState.matchCase,
              })}
            disabled={!editorState.matches.length}
          >
            全部替换预览…
          </Button>
        </div>
      {/if}
    </div>
  {/if}

  <ProofFilterBar />

  {#if speakerStats.length > 1}
    <div class="speaker-bar" role="group" aria-label="角色专席通读过滤">
      <span class="speaker-bar-label">角色专席</span>
      <select
        aria-label="按说话人筛选"
        value={editorState.speakerFilter}
        onchange={(e) => setSpeakerFilter(e.currentTarget.value)}
      >
        <option value="">全部对白与旁白 ({paras.length})</option>
        {#each speakerStats as [spName, count] (spName)}
          <option value={spName}>{spName} ({count} 句)</option>
        {/each}
      </select>
      {#if editorState.speakerFilter}
        <Button size="sm" variant="ghost" onclick={() => setSpeakerFilter('')}>退出专席</Button>
      {/if}
    </div>
  {/if}

  {#if activeScene}
    <button type="button" class="scene-breadcrumb"
      onclick={() => {
        projectNavigation.tab = 'outline';
        workspace.zenMode = false;
        workspace.projectDrawerOpen = true;
      }}>
      <span>当前场景：{activeScene.title}</span>
      <span class="tabular">· {activeScene.doneRows}/{activeScene.totalRows}</span>
    </button>
  {/if}

  <div
    bind:this={scrollEl}
    class="scroll-host"
    style="--speaker-col-w: {speakerColWidth}px"
    role="list"
    aria-label="译稿列表"
    onwheel={cancelScrollAnim}
    ontouchstart={cancelScrollAnim}
    onscroll={onScroll}
  >
    <div style="height: {topSpace}px" aria-hidden="true"></div>

    {#each visibleSlots as item (doc.id + ':' + item.idx)}
      <RowCard
        docId={doc.id}
        index={item.idx}
        slot={item.slot}
        para={item.para}
        prevContext={item.prevContext}
        translation={item.translation}
        nameTr={item.nameTr}
        src={item.src}
        done={item.done}
        proofStatus={item.proofStatus}
        pinned={item.bookmarked}
        ontogglepin={(idx) => toggleRowPin(idx, doc)}
        active={activeRowIndex === item.idx}
        proofEnabled={proofEnabled}
        split={workspace.editorLayout === 'split'}
        reserveSpeakerCol={hasSpeakers}
        qaEntries={qaList}
        matches={matchesByRow ? (matchesByRow[item.idx] || EMPTY_MATCHES) : EMPTY_MATCHES}
        terms={origTermMap}
        snippets={editorState.snippets}
        mtLoading={!!mtState.rowLoading[`${doc.id}:${item.idx}`]}
        mtPreview={mtState.rowPreview[`${doc.id}:${item.idx}`] || ''}
        annotations={item.annotations}
        savedSelection={doc.selectionsByRow?.[item.idx] || null}
        onfocusrow={handleFocusRow}
        onblurrow={handleBlurRow}
        ontransinput={handleTransInput}
        onnameinput={handleNameInput}
        onnavigate={handleNavigate}
        onproofstatus={handleProofStatus}
        onmtrow={handleMtRow}
        onmeasure={onRowMeasured}
        onclearrow={handleClearRow}
        oncopyorigtotrans={handleCopyOrigToTrans}
        onrememberselection={handleRememberSelection}
        onregister={registerRowApi}
      />
    {/each}

    <div style="height: {botSpace}px" aria-hidden="true"></div>
  </div>
</div>

<style>
  .scene-breadcrumb {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    padding: var(--sp-1) var(--sp-4);
    border: 0;
    border-bottom: 1px solid var(--border-hair);
    text-align: start;
    background: var(--surface-base);
    color: var(--ink-mid);
    font: inherit;
    font-size: var(--fs-caption);
    cursor: pointer;
  }
  .scene-breadcrumb:hover { color: var(--ink-hi); background: var(--ov-hover); }
  .scene-breadcrumb span:first-child { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .stage-wrap {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .find-bar {
    padding: 8px var(--sp-4);
    background: var(--surface-base);
    border-bottom: 1px solid var(--border-hair);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .find-row {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--ink-mid);
  }

  .find-row input[type="text"] {
    flex: 1;
    min-width: 160px;
    height: 28px;
    padding: 0 10px;
    border-radius: var(--r-sm);
    border: 1px solid var(--border-soft);
    background: var(--surface-raised);
    color: var(--ink-hi);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
  }

  .find-row select {
    height: 28px;
    padding: 0 8px;
    border-radius: var(--r-sm);
    border: 1px solid var(--border-soft);
    background: var(--surface-raised);
    color: var(--ink);
    font-size: var(--fs-caption);
  }

  .case-toggle {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-caption);
    cursor: pointer;
  }

  .match-count {
    min-width: 52px;
    text-align: right;
    font-size: var(--fs-caption);
    color: var(--ink-mid);
  }

  .scroll-host {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-anchor: none;
    padding: var(--sp-5) var(--sp-5) 45vh;
    scrollbar-color: var(--scroll-thumb) transparent;
  }

  .speaker-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px var(--sp-3);
    border-bottom: 1px solid var(--border-hair);
    background: var(--surface-base);
    font-size: var(--fs-caption);
    flex-shrink: 0;
  }

  .speaker-bar-label {
    color: var(--ink-mid);
  }

  .speaker-bar select {
    height: 24px;
    padding: 0 8px;
    border-radius: var(--r-xs);
    border: 1px solid var(--border-soft);
    background: var(--surface-raised);
    color: var(--ink-hi);
    font-size: var(--fs-caption);
  }
</style>
