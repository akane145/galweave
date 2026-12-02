// src/state/history.svelte.js — 文档版本历史时间线（3 级触发：5m / 50 行 / 显式，上限 20 份，差异与覆写确认回退）

import {
  buildSnapshot,
  diffSnapshot,
  patchFromSnapshot,
  shouldSnapshot,
  shouldSnapshotByChanges,
  listSnapshots,
  readSnapshot,
  writeSnapshot,
  snapshotTimeLabel,
  parseIdToTime,
} from '../core/history.js';
import { computeDone } from '../core/parsers.js';
import { platform } from '../platform/adapter.js';
import { documentsStore } from './documents.svelte.js';
import { confirmDialog } from './dialogs.svelte.js';
import { bumpRowEditVersion } from './mt.svelte.js';
import { snapshotDocForProof, recordBatchProofDiff, settleAllInputs } from './proof.svelte.js';
import { scheduleDocAutosave } from '../services/document-service.js';
import { formatOverwriteSummary } from './phase5-logic.js';
import { toast } from './toast.svelte.js';

const docTrack = Object.create(null); // docId -> { lastAt, changedRows }
let listReqSeq = 0;
let selectReqSeq = 0;

function trackOf(docId) {
  if (!docId) return { lastAt: 0, changedRows: 0 };
  if (!docTrack[docId]) docTrack[docId] = { lastAt: 0, changedRows: 0 };
  return docTrack[docId];
}

function docHistoryKey(doc) {
  const ns = platform.namespaceFor(doc);
  if (ns.mode === 'record') return ns.portableKey;
  return doc?.path || ns.stateKey || doc?.name || '';
}

export const historyState = $state({
  loading: false,
  saving: false,
  docId: '',
  entries: [], // [{ id, at, label }]
  selectedId: '',
  selectedSnap: null,
  selectedDiff: null,
  overwriteSummary: null,
});

function clearHistoryView() {
  historyState.docId = '';
  historyState.entries = [];
  historyState.selectedId = '';
  historyState.selectedSnap = null;
  historyState.selectedDiff = null;
  historyState.overwriteSummary = null;
}

documentsStore.onClose((doc) => {
  if (!doc?.id) return;
  delete docTrack[doc.id];
  if (historyState.docId === doc.id) {
    listReqSeq += 1;
    selectReqSeq += 1;
    clearHistoryView();
  }
});

export async function refreshHistoryList(doc = documentsStore.active) {
  const reqId = ++listReqSeq;
  selectReqSeq += 1; // 作废此前未落地的快照详情请求，防跨文档串页
  if (!doc) {
    clearHistoryView();
    historyState.loading = false;
    return [];
  }
  const targetDocId = doc.id;
  historyState.loading = true;
  if (historyState.docId !== targetDocId) {
    historyState.docId = targetDocId;
    historyState.entries = [];
    historyState.selectedId = '';
    historyState.selectedSnap = null;
    historyState.selectedDiff = null;
    historyState.overwriteSummary = null;
  }
  try {
    const key = docHistoryKey(doc);
    const list = await listSnapshots(key, doc.name);
    if (reqId !== listReqSeq || documentsStore.activeId !== targetDocId) return [];
    historyState.docId = targetDocId;
    historyState.entries = list.map((e) => {
      const at = parseIdToTime(e.id);
      return {
        id: e.id,
        at,
        label: at ? snapshotTimeLabel(at) : e.id,
      };
    });
    if (historyState.entries.length && !historyState.entries.some((e) => e.id === historyState.selectedId)) {
      await selectHistorySnapshot(historyState.entries[0].id, doc);
    } else if (!historyState.entries.length) {
      historyState.selectedId = '';
      historyState.selectedSnap = null;
      historyState.selectedDiff = null;
      historyState.overwriteSummary = null;
    }
    return historyState.entries;
  } catch (e) {
    if (reqId === listReqSeq && documentsStore.activeId === targetDocId) {
      historyState.entries = [];
    }
    return [];
  } finally {
    if (reqId === listReqSeq) historyState.loading = false;
  }
}

export async function selectHistorySnapshot(id, doc = documentsStore.active) {
  const reqId = ++selectReqSeq;
  if (!doc || !id) {
    historyState.selectedId = '';
    historyState.selectedSnap = null;
    historyState.selectedDiff = null;
    historyState.overwriteSummary = null;
    return null;
  }
  const targetDocId = doc.id;
  historyState.docId = targetDocId;
  historyState.selectedId = id;
  historyState.selectedSnap = null;
  historyState.selectedDiff = null;
  historyState.overwriteSummary = null;
  try {
    const key = docHistoryKey(doc);
    const snap = await readSnapshot(key, doc.name, id);
    // 严格核对 { requestId, docId, snapshotId }，彻底杜绝 A 的迟到快照污染 B
    if (
      reqId !== selectReqSeq ||
      historyState.docId !== targetDocId ||
      historyState.selectedId !== id ||
      documentsStore.activeId !== targetDocId
    ) {
      return null;
    }
    historyState.selectedSnap = snap;
    if (snap) {
      const diff = diffSnapshot(snap, doc.paras || []);
      historyState.selectedDiff = diff;
      historyState.overwriteSummary = formatOverwriteSummary(diff);
    } else {
      historyState.selectedDiff = null;
      historyState.overwriteSummary = null;
    }
    return snap;
  } catch (e) {
    if (reqId === selectReqSeq && historyState.docId === targetDocId) {
      historyState.selectedSnap = null;
      historyState.selectedDiff = null;
      historyState.overwriteSummary = null;
    }
    return null;
  }
}

/** 显式或满足 3 级触发条件时写入版本快照 */
export async function captureDocSnapshot(doc = documentsStore.active, reason = 'manual') {
  if (!doc || !doc.paras?.length) return false;
  const key = docHistoryKey(doc);
  if (!key) return false;
  const targetDocId = doc.id;
  const tr = trackOf(targetDocId);
  const now = Date.now();
  const force = reason === 'manual' || reason === 'force' || reason === 'save';
  if (!force && !shouldSnapshot(tr.lastAt, now, reason) && !shouldSnapshotByChanges(tr.changedRows)) {
    return false;
  }

  historyState.saving = true;
  try {
    const snap = buildSnapshot(doc.paras, now, reason);
    const res = await writeSnapshot(key, doc.name, snap);
    if (res.saved) {
      if (documentsStore.getById(targetDocId) === doc) {
        tr.lastAt = now;
        tr.changedRows = 0;
      }
      if (reason === 'manual') {
        toast.success('已保存一份版本历史快照');
      }
      if (historyState.docId === targetDocId && documentsStore.activeId === targetDocId) {
        await refreshHistoryList(doc);
      }
      return true;
    }
    return false;
  } catch (e) {
    return false;
  } finally {
    historyState.saving = false;
  }
}

/** 每次行编辑后递增变更计数，达 50 行或 5 分钟门槛自动留档 */
export function noteDocRowChangedForHistory(doc = documentsStore.active, delta = 1) {
  if (!doc || !doc.id) return;
  const tr = trackOf(doc.id);
  tr.changedRows += Math.max(1, Number(delta) || 1);
  if (shouldSnapshotByChanges(tr.changedRows) || (tr.lastAt > 0 && shouldSnapshot(tr.lastAt, Date.now(), 'auto'))) {
    void captureDocSnapshot(doc, 'auto');
  }
}

/** 恢复选中的历史快照（核对文档归属与修订 + 强要求留档成功 + 跳过只读角色名 + 单次撤销） */
export async function restoreSelectedSnapshot(doc = documentsStore.active) {
  if (!doc || !historyState.selectedSnap) return false;
  if (historyState.docId !== doc.id) {
    toast.warning('快照不属于当前文档，请重新选择后再恢复');
    return false;
  }
  const targetDocId = doc.id;
  const lockedSnap = historyState.selectedSnap;
  const lockedSnapId = historyState.selectedId;
  const revBefore = doc.editRevision || 0;

  const previewPatches = patchFromSnapshot(lockedSnap, doc.paras || []);
  if (!previewPatches.length) {
    toast.info('当前译稿与所选快照内容完全一致，无需恢复');
    return false;
  }

  const summary = formatOverwriteSummary(diffSnapshot(lockedSnap, doc.paras || []), previewPatches);
  const ok = await confirmDialog({
    title: '恢复到历史快照',
    message: `${summary.label}\n\n恢复前将自动保留一份当前状态的快照，你也可以随时 Ctrl+Z 撤销。确定恢复吗？`,
    confirmLabel: `确认恢复（覆写 ${previewPatches.length} 行）`,
    cancelLabel: '取消',
    danger: true,
  });
  if (!ok) return false;

  // 确认返回后复核会话、活跃态与编辑修订
  if (
    documentsStore.getById(targetDocId) !== doc ||
    documentsStore.activeId !== targetDocId ||
    (doc.editRevision || 0) !== revBefore
  ) {
    toast.warning('确认期间文档已切换或发生修改，已取消恢复');
    return false;
  }

  settleAllInputs(doc);
  // 恢复前强制留一份当前状态快照做双保险；留档失败必须中止覆写
  const backedUp = await captureDocSnapshot(doc, 'force');
  if (!backedUp) {
    toast.error('恢复前自动留档失败，已中止覆盖以保护当前译稿');
    return false;
  }

  if (
    documentsStore.getById(targetDocId) !== doc ||
    documentsStore.activeId !== targetDocId ||
    (doc.editRevision || 0) !== revBefore
  ) {
    toast.warning('留档期间文档已切换或发生修改，已取消恢复');
    return false;
  }

  const patches = patchFromSnapshot(lockedSnap, doc.paras || []);
  if (!patches.length) return false;

  const proofSnap = snapshotDocForProof(doc);
  documentsStore.pushUndo(doc.id, patches.map((p) => p.i));
  for (const item of patches) {
    const p = doc.paras[item.i];
    if (!p) continue;
    p.translation = item.translation;
    if (p.hasNameSlot !== false) {
      p.nameTr = item.nameTr;
    }
    p.src = 'human';
    p.done = computeDone(p);
    bumpRowEditVersion(doc.id, item.i);
  }
  recordBatchProofDiff(doc, proofSnap, 'restore');
  documentsStore.bumpRevision(doc.id);
  documentsStore.markDirty(doc.id, true);
  documentsStore.notify();
  scheduleDocAutosave(doc);
  if (historyState.docId === targetDocId && documentsStore.activeId === targetDocId) {
    await selectHistorySnapshot(lockedSnapId, doc);
  }
  toast.success(`已恢复历史快照，共更新 ${patches.length} 行（可 Ctrl+Z 撤销）`);
  return true;
}
