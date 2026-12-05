// src/state/proof.svelte.js — 连续校对队列、批注、1200ms 结算改动记录、MT 基线对比与 Obsidian 单向导出

import * as fsx from '../core/fs.js';
import { makeQaIgnoreKey } from '../core/qa.js';
import { computeDone, transValue } from '../core/parsers.js';
import { buildProofReport } from '../core/proof-report.js';
import { buildCase, caseMarkdown } from '../core/obsidian.js';
import {
  loadExportPrefs,
  saveExportPrefs,
  saveProofReport,
  saveCaseFile,
  openCaseFile,
  chooseVault,
} from '../core/obsidian-files.js';
import { parseNote, mergeNotes } from '../core/obsidian-import.js';
import {
  emptyBaseline,
  recordMt,
  mtEdits,
  summarizeEdits,
  keepRateText,
  loadBaseline,
  saveBaseline,
} from '../core/mtbaseline.js';
import { platform } from '../platform/adapter.js';
import { documentsStore } from './documents.svelte.js';
import {
  currentGlossaryNamespace,
  glossaryState,
  mergeNewGlossaryEntries,
} from './glossary.svelte.js';
import { settingsStore } from './settings.svelte.js';
import { getActiveProjectRoot, projectState } from './project.svelte.js';
import { workspace } from './workspace.svelte.js';
import { requestJumpToRow, setSpeakerFilter } from './editor.svelte.js';
import { toast } from './toast.svelte.js';
import { scheduleDocAutosave } from '../services/document-service.js';
import {
  STATUS,
  ANNO_TYPES,
  CHANGE_SOURCES,
  ISSUE_CATEGORIES,
  ISSUE_CATEGORY_LABELS,
  PROOF_STATUS_LABELS,
  collectDiagnostics,
  computeProofStats,
  upsertProofChange,
  hasUnresolvedIssueAnno,
  collectProofData,
  applyProofData,
  galweaveProofPath,
  reviewQueue,
  issueCategoryCounts,
  nextInQueue,
  rowMatchesProofFilter,
} from './proof-logic.js';

export {
  STATUS,
  ANNO_TYPES,
  CHANGE_SOURCES,
  ISSUE_CATEGORIES,
  ISSUE_CATEGORY_LABELS,
  PROOF_STATUS_LABELS,
  rowMatchesProofFilter,
};

const SETTLE_MS = 1200;
const SAVE_DEBOUNCE_MS = 400;

// 按 docId 隔离保存每篇已打开文档的修改记录与 MT 基线（切标签零丢失）
const docProofCache = Object.create(null);
const settleTimers = Object.create(null); // key: `${docId}:${rowIndex}` -> { docId, rowIndex, beforeT, beforeN, timer }
const saveTimers = Object.create(null); // docId -> timeoutId
let proofLoadSeq = 0;

documentsStore.onClose((doc) => {
  if (!doc?.id) return;
  const prefix = `${doc.id}:`;
  for (const key of Object.keys(settleTimers)) {
    if (key.startsWith(prefix)) {
      clearTimeout(settleTimers[key].timer);
      delete settleTimers[key];
    }
  }
  if (saveTimers[doc.id]) {
    clearTimeout(saveTimers[doc.id]);
    delete saveTimers[doc.id];
  }
  delete docProofCache[doc.id];
  if (proofState.activeDocId === doc.id) {
    proofState.activeDocId = '';
    proofState.changes = [];
    proofState.mtBaseline = emptyBaseline();
    proofState.filter = 'all';
    bump();
  }
});

export function getChangesForDoc(docId) {
  const entry = docId ? docProofCache[docId] : null;
  return entry && Array.isArray(entry.changes) ? entry.changes.slice() : [];
}

export function seedChangesForDoc(doc, changes) {
  if (!doc?.id || !Array.isArray(changes)) return;
  const entry = getCache(doc.id);
  entry.changes = changes.slice();
  if (proofState.activeDocId === doc.id) {
    proofState.changes = entry.changes;
    bump();
  }
  scheduleProofSave(doc);
}

export const proofState = $state({
  kanaWhitelist: [],
  filter: 'all', // 'all' | 'pending' | 'issue' | 'approved'
  queueKind: 'pending', // 'pending' | 'issues' | 'annotations'
  issueCategory: 'all',
  panelMode: 'queue', // 'queue' | 'issues' | 'changes' | 'mt'
  changes: [],
  mtBaseline: emptyBaseline(),
  obsidianVault: '',
  obsidianProjects: [],
  activeDocId: '',
  version: 0,
});

export const projectNavigation = $state({ tab: 'files' });

const whitelistEntries = Object.create(null);
let activeWhitelistLocation = '';

function whitelistLocation(doc) {
  const ns = platform.namespaceFor(doc);
  if (ns.mode === 'record') return 'qa-whitelist:' + ns.portableKey;
  if (!platform.isDesktop()) return 'qa-whitelist:' + (projectState.browserProjectId || 'global');
  const root = getActiveProjectRoot() || ns.projectDir;
  return root ? root.replace(/[\\/]+$/, '') + '/.galweave/qa-whitelist.json' : '';
}

function cleanWhitelist(words) {
  return Array.isArray(words)
    ? [...new Set(words.filter((word) => typeof word === 'string').map((word) => word.trim()).filter(Boolean))]
    : [];
}

function whitelistEntry(location) {
  let entry = whitelistEntries[location];
  if (!entry) {
    const read = !location.startsWith('qa-whitelist:')
      ? platform.readTextFile(location).then(JSON.parse).catch(() => null)
      : platform.kvGet(location).catch(() => null);
    entry = { words: [], pending: null };
    entry.pending = read.then((stored) => { entry.words = cleanWhitelist(stored?.kanaWhitelist); });
    whitelistEntries[location] = entry;
  }
  return entry;
}

export async function loadProjectKanaWhitelist(doc = documentsStore.getActiveRaw()) {
  const location = whitelistLocation(doc);
  const entry = location ? whitelistEntry(location) : null;
  if (activeWhitelistLocation !== location) proofState.kanaWhitelist = entry?.words || [];
  activeWhitelistLocation = location;
  await entry?.pending;
  if (activeWhitelistLocation === location && location === whitelistLocation(documentsStore.getActiveRaw())) {
    proofState.kanaWhitelist = entry?.words || [];
  }
}

const effectiveKanaWhitelist = $derived(cleanWhitelist([
  ...cleanWhitelist(settingsStore.current.kanaWhitelist),
  ...proofState.kanaWhitelist,
]).sort((a, b) => b.length - a.length));

export function getEffectiveKanaWhitelist() {
  return effectiveKanaWhitelist;
}

async function updateProjectKanaWhitelist(word, add) {
  const clean = typeof word === 'string' ? word.trim() : '';
  if (!clean) return false;
  const location = whitelistLocation(documentsStore.getActiveRaw());
  if (!location) {
    toast.error('请先打开脚本或项目目录。');
    return false;
  }
  void loadProjectKanaWhitelist();
  const entry = whitelistEntry(location);
  const write = entry.pending.then(async () => {
    const exists = entry.words.includes(clean);
    if (exists === add) return true;
    const kanaWhitelist = add ? [...entry.words, clean] : entry.words.filter((value) => value !== clean);
    const data = { version: 1, kanaWhitelist };
    if (!location.startsWith('qa-whitelist:')) {
      await platform.writeTextFile(location, JSON.stringify(data, null, 2), { noBackup: true });
    } else if (!await platform.kvPut(location, data)) {
      throw new Error('无法写入浏览器存储。');
    }
    entry.words = kanaWhitelist;
    if (activeWhitelistLocation === location && location === whitelistLocation(documentsStore.getActiveRaw())) {
      proofState.kanaWhitelist = kanaWhitelist;
    }
    return true;
  }).catch((error) => {
    toast.error('保存项目平假名白名单失败：' + (error?.message || error));
    return false;
  });
  entry.pending = write;
  return write;
}

export function addProjectKanaWhitelist(word) {
  return updateProjectKanaWhitelist(word, true);
}

export function removeProjectKanaWhitelist(word) {
  return updateProjectKanaWhitelist(word, false);
}

function bump() {
  proofState.version += 1;
}

export function notifyProofChanged() {
  bump();
}

function getCache(docId) {
  if (!docId) return null;
  let entry = docProofCache[docId];
  if (!entry) {
    entry = { changes: [], mtBaseline: emptyBaseline(), loaded: false };
    docProofCache[docId] = entry;
  }
  return entry;
}

function syncActiveCache(doc) {
  if (!doc) {
    proofState.activeDocId = '';
    proofState.changes = [];
    proofState.mtBaseline = emptyBaseline();
    proofState.filter = 'all';
    bump();
    return;
  }
  const entry = getCache(doc.id);
  proofState.activeDocId = doc.id;
  proofState.changes = entry.changes;
  proofState.mtBaseline = entry.mtBaseline;
  proofState.filter = ['all', 'pending', 'issue', 'approved'].includes(doc.proofFilter) ? doc.proofFilter : 'all';
  bump();
}

function ensurePr(para) {
  if (!para) return null;
  if (!para.pr) para.pr = { status: STATUS.PENDING, annotations: [] };
  if (!Array.isArray(para.pr.annotations)) para.pr.annotations = [];
  return para.pr;
}

/** 安排当前文档校对数据防抖写盘 */
export function scheduleProofSave(doc = documentsStore.active) {
  if (!doc || !doc.id) return;
  const prev = saveTimers[doc.id];
  if (prev) clearTimeout(prev);
  saveTimers[doc.id] = setTimeout(() => {
    delete saveTimers[doc.id];
    void flushProofSave(doc);
  }, SAVE_DEBOUNCE_MS);
}

/** 立即将指定文档的校对数据落盘（兼容旧版 .galweave/<文件名>.proof.json 与 IndexedDB） */
export async function flushProofSave(doc = documentsStore.active) {
  if (!doc || !doc.id) return;
  const prev = saveTimers[doc.id];
  if (prev) {
    clearTimeout(prev);
    delete saveTimers[doc.id];
  }
  settleAllInputs(doc);
  const entry = getCache(doc.id);
  const data = collectProofData(doc.paras, entry.changes);
  const ns = platform.namespaceFor(doc);
  try {
    if (ns.mode === 'record') {
      await platform.kvPut(`record-proof:${ns.portableKey}`, data);
    } else if (ns.mode === 'desktop' && doc.path) {
      await platform.writeTextFile(galweaveProofPath(doc.path), JSON.stringify(data, null, 2));
    } else if (ns.stateKey) {
      await fsx.saveProofState(ns.stateKey, data);
    }
  } catch (e) { /* 落盘失败不阻断编辑 */ }
}

/** 切换活动文档时加载该文档的校对数据与 MT 基线（按请求代次防跨文档异步覆盖） */
export async function loadProofForDoc(doc) {
  const seq = ++proofLoadSeq;
  const whitelistReady = loadProjectKanaWhitelist(doc);
  const prevDoc = proofState.activeDocId ? documentsStore.getById(proofState.activeDocId) : null;
  if (prevDoc && prevDoc.id !== doc?.id) {
    settleAllInputs(prevDoc);
    void flushProofSave(prevDoc);
  }
  if (!doc) {
    syncActiveCache(null);
    await whitelistReady;
    return;
  }

  const targetId = doc.id;
  // 先立即切换当前可见过滤条件与缓存视图，避免异步加载前残留上一篇状态
  syncActiveCache(doc);

  const entry = getCache(targetId);
  let loadedAny = false;
  if (!entry.loaded) {
    entry.loaded = true;
    const ns = platform.namespaceFor(doc);
    try {
      let data = null;
      if (ns.mode === 'record') {
        data = await platform.kvGet(`record-proof:${ns.portableKey}`);
      } else if (ns.mode === 'desktop' && doc.path) {
        const modernPath = galweaveProofPath(doc.path);
        const raw = await platform.readTextFile(modernPath).catch(() => null);
        if (raw) {
          data = JSON.parse(raw);
        } else {
          const legacyPath = `${doc.path}.proof.json`;
          const legacyRaw = await platform.readTextFile(legacyPath).catch(() => null);
          if (legacyRaw) {
            data = JSON.parse(legacyRaw);
            platform.writeTextFile(modernPath, legacyRaw).catch(() => {});
          }
        }
      } else if (ns.stateKey) {
        data = await fsx.proofState(ns.stateKey);
      }
      if (data && documentsStore.getById(targetId) === doc) {
        entry.changes = applyProofData(doc.paras, data);
        loadedAny = true;
      }
    } catch (e) { /* 忽略损坏校对文件 */ }

    try {
      const baseKey = ns.mode === 'record' ? ns.portableKey : (doc.path || ns.stateKey);
      if (baseKey && documentsStore.getById(targetId) === doc) {
        entry.mtBaseline = await loadBaseline(baseKey, doc.paras.length);
      }
    } catch (e) {
      entry.mtBaseline = emptyBaseline();
    }
  }

  await whitelistReady;
  // 仅当此请求仍是最新且该文档仍为活动文档时才发布到共享响应式状态
  if (seq !== proofLoadSeq || documentsStore.activeId !== targetId) return;

  syncActiveCache(doc);
  if (loadedAny) documentsStore.notify();

  // 懒加载一次 Obsidian 偏好
  if (!proofState.obsidianVault) {
    loadExportPrefs()
      .then((prefs) => {
        proofState.obsidianVault = prefs.vault || '';
        proofState.obsidianProjects = prefs.projects || [];
      })
      .catch(() => {});
  }
}

/** 开关校对模式 */
export function setProofEnabled(enabled, doc = documentsStore.active) {
  if (!doc) return;
  if (!enabled) settleAllInputs(doc);
  doc.proofEnabled = !!enabled;
  documentsStore.notify();
  bump();
}

export function setProofFilter(filter) {
  proofState.filter = ['all', 'pending', 'issue', 'approved'].includes(filter) ? filter : 'all';
  const doc = documentsStore.active;
  if (doc) doc.proofFilter = proofState.filter;
  bump();
}

export function setProofQueueKind(kind) {
  proofState.queueKind = ['pending', 'issues', 'annotations'].includes(kind) ? kind : 'pending';
  bump();
}

export function setProofIssueCategory(category) {
  proofState.issueCategory = ISSUE_CATEGORIES.includes(category) ? category : 'all';
  bump();
}

export function setProofPanelMode(mode) {
  proofState.panelMode = ['queue', 'issues', 'changes', 'mt'].includes(mode) ? mode : 'queue';
  bump();
}

/* ---------------- 1200ms 整句防抖结算 & 已通过自动降级 ---------------- */

/** 行输入时记录改前状态，1200ms 无输入自动结算为修改记录 */
export function noteRowInput(doc, rowIndex) {
  if (!doc || !doc.id) return;
  const p = doc.paras?.[rowIndex];
  if (!p) return;

  // 无论是否处于校对模式，修改已通过行文本时立即降级旧通过态
  if (p.pr?.status === STATUS.APPROVED) {
    p.pr.status = STATUS.PENDING;
    scheduleProofSave(doc);
    bump();
  }

  if (!doc.proofEnabled) return;
  const key = `${doc.id}:${rowIndex}`;
  let slot = settleTimers[key];
  if (!slot) {
    slot = {
      docId: doc.id,
      rowIndex,
      beforeT: String(p.translation ?? ''),
      beforeN: String(p.nameTr ?? ''),
      beforeSrc: String(p.src || ''),
      timer: null,
    };
    settleTimers[key] = slot;
  }
  if (slot.timer) clearTimeout(slot.timer);
  slot.timer = setTimeout(() => settleRowInput(doc, rowIndex), SETTLE_MS);
}

/** 立即结算单行待提交修改记录（供「通过并继续」、保存、切换标签前调用） */
export function settleRowInput(doc, rowIndex) {
  if (!doc || !doc.id) return;
  const key = `${doc.id}:${rowIndex}`;
  const slot = settleTimers[key];
  if (!slot) return;
  delete settleTimers[key];
  if (slot.timer) clearTimeout(slot.timer);

  const p = doc.paras?.[rowIndex];
  if (!p) return;
  const entry = getCache(doc.id);
  const nowT = String(p.translation ?? '');
  const nowN = String(p.nameTr ?? '');
  let changed = false;

  if (doc.proofEnabled && slot.beforeT !== nowT) {
    entry.changes = upsertProofChange(entry.changes, {
      paraId: p.orig,
      line: rowIndex + 1,
      field: 'translation',
      before: slot.beforeT,
      after: nowT,
      source: 'edit',
      beforeSrc: slot.beforeSrc || '',
    });
    changed = true;
  }
  if (doc.proofEnabled && slot.beforeN !== nowN) {
    entry.changes = upsertProofChange(entry.changes, {
      paraId: p.orig,
      line: rowIndex + 1,
      field: 'nameTr',
      before: slot.beforeN,
      after: nowN,
      source: 'edit',
    });
    changed = true;
  }
  if ((slot.beforeT !== nowT || slot.beforeN !== nowN) && p.pr?.status === STATUS.APPROVED) {
    p.pr.status = STATUS.PENDING;
    changed = true;
  }
  if (changed) {
    if (proofState.activeDocId === doc.id) proofState.changes = entry.changes;
    scheduleProofSave(doc);
    bump();
  }
}

export function settleAllInputs(doc = documentsStore.active) {
  const targetId = doc?.id || '';
  for (const key of Object.keys(settleTimers)) {
    const slot = settleTimers[key];
    if (!slot) continue;
    if (!targetId || slot.docId === targetId) {
      const targetDoc = documentsStore.getById(slot.docId);
      if (targetDoc) settleRowInput(targetDoc, slot.rowIndex);
      else {
        if (slot.timer) clearTimeout(slot.timer);
        delete settleTimers[key];
      }
    }
  }
}

/** 批量操作前抓取快照，操作后调用 recordBatchProofDiff */
export function snapshotDocForProof(doc = documentsStore.active) {
  const map = Object.create(null);
  if (!doc?.paras) return map;
  for (let i = 0; i < doc.paras.length; i += 1) {
    const p = doc.paras[i];
    if (!p) continue;
    map[i] = {
      orig: p.orig,
      translation: String(p.translation ?? ''),
      nameTr: String(p.nameTr ?? ''),
    };
  }
  return map;
}

/** 批量操作后记录修改日志并让受影响行的已通过态失效 */
export function recordBatchProofDiff(doc, snap, source = 'batch') {
  if (!doc?.paras || !snap) return;
  const entry = getCache(doc.id);
  let touched = false;
  for (let i = 0; i < doc.paras.length; i += 1) {
    const p = doc.paras[i];
    const prev = snap[i];
    if (!p || !prev) continue;
    const nowT = String(p.translation ?? '');
    const nowN = String(p.nameTr ?? '');
    if (prev.translation === nowT && prev.nameTr === nowN) continue;
    if (p.pr?.status === STATUS.APPROVED) {
      p.pr.status = STATUS.PENDING;
      touched = true;
    }
    if (doc.proofEnabled) {
      if (prev.translation !== nowT) {
        entry.changes = upsertProofChange(entry.changes, {
          paraId: p.orig,
          line: i + 1,
          field: 'translation',
          before: prev.translation,
          after: nowT,
          source,
        });
        touched = true;
      }
      if (prev.nameTr !== nowN) {
        entry.changes = upsertProofChange(entry.changes, {
          paraId: p.orig,
          line: i + 1,
          field: 'nameTr',
          before: prev.nameTr,
          after: nowN,
          source,
        });
        touched = true;
      }
    }
  }
  if (touched) {
    if (proofState.activeDocId === doc.id) proofState.changes = entry.changes;
    scheduleProofSave(doc);
    bump();
  }
}

/* ---------------- 三态切换、批注 CRUD 与连续校对导航 ---------------- */

function updateRowQaIgnores(rowIndex, update) {
  const doc = documentsStore.active;
  const row = doc?.paras?.[rowIndex];
  if (!row) return;
  const keys = Array.isArray(row.pr?.ignoredQa) ? row.pr.ignoredQa : [];
  const next = update(keys);
  if (next.length) ensurePr(row).ignoredQa = next;
  else if (row.pr) delete row.pr.ignoredQa;
  scheduleProofSave(doc);
  notifyProofChanged();
}

export function toggleRowQaIgnore(rowIndex, item) {
  const key = makeQaIgnoreKey(item);
  updateRowQaIgnores(rowIndex, (keys) => keys.includes(key)
    ? keys.filter((value) => value !== key)
    : [...keys, key]);
}

export function restoreRowQaIgnore(rowIndex, ignoreKey) {
  updateRowQaIgnores(rowIndex, (keys) => keys.filter((key) => key !== ignoreKey));
}

export function clearRowQaIgnores(rowIndex) {
  updateRowQaIgnores(rowIndex, () => []);
}

export function toggleRowPin(rowIndex, doc = documentsStore.active) {
  const pr = ensurePr(doc?.paras?.[rowIndex]);
  if (!pr) return false;
  if (pr.pinned === true) delete pr.pinned;
  else pr.pinned = true;
  scheduleProofSave(doc);
  notifyProofChanged();
  return pr.pinned === true;
}

export function getPinnedRows(doc = documentsStore.active) {
  void proofState.version;
  return (doc?.paras || []).flatMap((row, i) => row?.pr?.pinned === true ? [i] : []);
}

export function jumpNextPin(direction = 1) {
  const doc = documentsStore.active;
  const row = nextInQueue(getPinnedRows(doc), documentsStore.activeRowIndex, direction);
  if (row >= 0) {
    workspace.mainView = 'editor';
    setSpeakerFilter('');
    setProofFilter('all');
    requestJumpToRow(row, { docId: doc.id, center: true, focus: true });
  }
  return row;
}

export function toggleRowApprove(rowIndex, doc = documentsStore.active) {
  if (!doc) return;
  settleRowInput(doc, rowIndex);
  const pr = ensurePr(doc.paras?.[rowIndex]);
  if (!pr) return;
  pr.status = pr.status === STATUS.APPROVED ? STATUS.PENDING : STATUS.APPROVED;
  scheduleProofSave(doc);
  documentsStore.notify();
  bump();
}

export function toggleRowIssue(rowIndex, doc = documentsStore.active) {
  if (!doc) return;
  settleRowInput(doc, rowIndex);
  const pr = ensurePr(doc.paras?.[rowIndex]);
  if (!pr) return;
  pr.status = pr.status === STATUS.ISSUE ? STATUS.PENDING : STATUS.ISSUE;
  scheduleProofSave(doc);
  documentsStore.notify();
  bump();
}

export function addRowAnnotation(rowIndex, type, text, doc = documentsStore.active) {
  if (!doc) return null;
  const clean = String(text || '').trim();
  if (!clean) return null;
  const safeType = Object.prototype.hasOwnProperty.call(ANNO_TYPES, type) ? type : 'note';
  const pr = ensurePr(doc.paras?.[rowIndex]);
  if (!pr) return null;
  const anno = {
    id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    type: safeType,
    text: clean,
    created: Date.now(),
    resolved: false,
    resolvedAt: null,
  };
  pr.annotations = [...pr.annotations, anno];
  if ((safeType === 'issue' || safeType === 'question') && pr.status !== STATUS.ISSUE) {
    pr.status = STATUS.ISSUE;
  }
  scheduleProofSave(doc);
  documentsStore.notify();
  bump();
  return anno;
}

export function updateRowAnnotation(rowIndex, annoId, text, doc = documentsStore.active) {
  if (!doc) return false;
  const clean = String(text || '').trim();
  if (!clean) return false;
  const pr = doc.paras?.[rowIndex]?.pr;
  if (!pr || !Array.isArray(pr.annotations)) return false;
  const target = pr.annotations.find((a) => a.id === annoId);
  if (!target) return false;
  target.text = clean;
  target.updated = Date.now();
  pr.annotations = [...pr.annotations];
  scheduleProofSave(doc);
  documentsStore.notify();
  bump();
  return true;
}

export function resolveRowAnnotation(rowIndex, annoId, doc = documentsStore.active) {
  if (!doc) return false;
  const pr = doc.paras?.[rowIndex]?.pr;
  if (!pr || !Array.isArray(pr.annotations)) return false;
  const target = pr.annotations.find((a) => a.id === annoId);
  if (!target || target.resolved) return false;
  target.resolved = true;
  target.resolvedAt = Date.now();
  pr.annotations = [...pr.annotations];
  if (pr.status === STATUS.ISSUE && !hasUnresolvedIssueAnno(pr.annotations)) {
    pr.status = STATUS.PENDING;
  }
  scheduleProofSave(doc);
  documentsStore.notify();
  bump();
  return true;
}

export function deleteRowAnnotation(rowIndex, annoId, doc = documentsStore.active) {
  if (!doc) return false;
  const pr = doc.paras?.[rowIndex]?.pr;
  if (!pr || !Array.isArray(pr.annotations)) return false;
  const next = pr.annotations.filter((a) => a.id !== annoId);
  if (next.length === pr.annotations.length) return false;
  pr.annotations = next;
  if (pr.status === STATUS.ISSUE && !hasUnresolvedIssueAnno(pr.annotations)) {
    pr.status = STATUS.PENDING;
  }
  scheduleProofSave(doc);
  documentsStore.notify();
  bump();
  return true;
}

let overviewCacheKey = '';
let overviewCacheVal = null;

/** 计算当前文档的完整诊断、统计与队列（带同帧/同版本缓存，避免 ProofFilterBar 与 ProofPanel 双倍全篇扫描） */
export function getProofOverview(doc = documentsStore.active) {
  const pv = proofState.version;
  const cv = documentsStore.contentVersion;
  const activeIdx = documentsStore.activeRowIndex;
  const docId = doc?.id || '';
  const qKind = proofState.queueKind;
  const iCat = proofState.issueCategory;
  const gloss = glossaryState.data;

  const baseKey = `${docId}|${cv}|${pv}|${qKind}|${iCat}`;
  const prefs = settingsStore.current;
  const qaOpts = {
    checkControls: !!prefs.checkControls,
    tokenProfile: doc?.tokenProfile,
    widthLimit: Number(prefs.widthLimit) || 0,
    byteLimit: Number(prefs.byteLimit) || 0,
    byteEncoding: prefs.byteEncoding || 'utf8',
    checkKana: true,
    kanaWhitelist: getEffectiveKanaWhitelist(),
  };
  const qaSig = `${qaOpts.checkControls ? 1 : 0}:${qaOpts.widthLimit}:${qaOpts.byteLimit}:${qaOpts.byteEncoding}:${JSON.stringify(qaOpts.kanaWhitelist)}`;
  const fullKey = `${baseKey}|${qaSig}`;
  if (!overviewCacheVal || overviewCacheKey !== fullKey || overviewCacheVal._gloss !== gloss) {
    const paras = doc?.paras || [];
    const diag = collectDiagnostics(paras, gloss, qaOpts);
    const stats = computeProofStats(paras);
    const catCounts = issueCategoryCounts(paras, diag.items);
    const queue = reviewQueue(paras, qKind, diag.items, iCat);
    overviewCacheKey = fullKey;
    overviewCacheVal = { diag, stats, catCounts, queue, _gloss: gloss };
  }
  const queuePos = overviewCacheVal.queue.indexOf(activeIdx);
  return {
    diag: overviewCacheVal.diag,
    stats: overviewCacheVal.stats,
    catCounts: overviewCacheVal.catCounts,
    queue: overviewCacheVal.queue,
    queuePos,
  };
}

export function jumpProofQueue(direction = 1, doc = documentsStore.active) {
  if (!doc) return -1;
  settleRowInput(doc, doc.activeRowIndex);
  const { queue } = getProofOverview(doc);
  if (!queue.length) {
    toast.success('当前校对队列已清空！');
    return -1;
  }
  const next = nextInQueue(queue, doc.activeRowIndex, direction);
  if (next >= 0) {
    requestJumpToRow(next, { center: true, focus: true });
  }
  return next;
}

/** 连续校对核心动作：先结算输入 → 标为已通过 → 自动跳到队列下一条 */
export function approveAndContinue(rowIndex = documentsStore.active?.activeRowIndex, doc = documentsStore.active) {
  if (!doc || !Number.isInteger(rowIndex)) return -1;
  settleRowInput(doc, rowIndex);
  const pr = ensurePr(doc.paras?.[rowIndex]);
  if (pr) {
    pr.status = STATUS.APPROVED;
    scheduleProofSave(doc);
    documentsStore.notify();
    bump();
  }
  const { queue } = getProofOverview(doc);
  if (!queue.length) {
    toast.success('太棒了，本队列全部已通过！');
    return -1;
  }
  const next = nextInQueue(queue, rowIndex, 1);
  if (next >= 0) {
    requestJumpToRow(next, { center: true, focus: true });
  }
  return next;
}

/** 保留当前状态并跳到队列下一条 */
export function holdAndNext(rowIndex = documentsStore.active?.activeRowIndex, doc = documentsStore.active) {
  if (!doc || !Number.isInteger(rowIndex)) return -1;
  settleRowInput(doc, rowIndex);
  return jumpProofQueue(1, doc);
}

/* ---------------- 修改记录还原 ---------------- */

export function restoreProofChange(changeId, doc = documentsStore.active) {
  if (!doc) return false;
  settleAllInputs(doc);
  const entry = getCache(doc.id);
  const c = entry.changes.find((x) => x.id === changeId);
  if (!c) return false;
  const hinted = Number(c.line) - 1;
  const idx = doc.paras[hinted]?.orig === c.paraId
    ? hinted
    : doc.paras.findIndex((p) => p.orig === c.paraId);
  if (idx < 0) {
    toast.warning('该记录对应的原文行已不存在，无法还原');
    return false;
  }
  const p = doc.paras[idx];
  if (p.readOnly) return false;
  if (c.field === 'nameTr' && p.hasNameSlot === false) {
    toast.warning('该行角色名为只读结构（档案未配置译名写回槽），已拒绝还原改名');
    return false;
  }
  const current = c.field === 'translation' ? String(p.translation ?? '') : String(p.nameTr ?? '');
  documentsStore.pushUndo(doc.id, [idx]);
  if (c.field === 'translation') {
    p.translation = c.before;
    p.src = 'human';
  } else {
    p.nameTr = c.before;
  }
  p.done = computeDone(p);
  if (p.pr?.status === STATUS.APPROVED) p.pr.status = STATUS.PENDING;

  entry.changes = upsertProofChange(entry.changes, {
    paraId: p.orig,
    line: idx + 1,
    field: c.field,
    before: current,
    after: c.before,
    source: 'restore',
  });
  if (proofState.activeDocId === doc.id) proofState.changes = entry.changes;
  import('./mt.svelte.js').then((m) => m.bumpRowEditVersion(doc.id, idx)).catch(() => {});
  documentsStore.bumpRevision(doc.id);
  documentsStore.markDirty(doc.id, true);
  documentsStore.notify();
  scheduleDocAutosave(doc);
  scheduleProofSave(doc);
  bump();
  requestJumpToRow(idx, { docId: doc.id, center: true, focus: false });
  toast.success(`已还原第 ${idx + 1} 行的${c.field === 'nameTr' ? '译名' : '译文'}`);
  return true;
}

/* ---------------- MT 基线记录、对比与一键回退 ---------------- */

export async function recordMtBaselineEntries(doc, entries) {
  if (!doc || !Array.isArray(entries) || !entries.length) return;
  const entry = getCache(doc.id);
  entry.mtBaseline = recordMt(entry.mtBaseline, doc.paras, entries);
  if (proofState.activeDocId === doc.id) proofState.mtBaseline = entry.mtBaseline;
  bump();
  const ns = platform.namespaceFor(doc);
  const key = ns.mode === 'record' ? ns.portableKey : (doc.path || ns.stateKey);
  if (key) {
    try {
      await saveBaseline(key, entry.mtBaseline);
    } catch (e) { /* 忽略持久化错误 */ }
  }
}

export function getMtDiffSummary(doc = documentsStore.active) {
  void proofState.version;
  if (!doc?.paras) {
    return { edits: [], kept: 0, total: 0, keepRate: '—', summary: { total: 0, categories: [] } };
  }
  const entry = getCache(doc.id);
  const res = mtEdits(entry.mtBaseline, doc.paras);
  const summary = summarizeEdits(res.edits);
  return {
    ...res,
    keepRate: keepRateText(res),
    summary,
  };
}

export function revertRowToMtBaseline(rowIndex, doc = documentsStore.active) {
  if (!doc) return false;
  const entry = getCache(doc.id);
  const row = entry.mtBaseline?.rows?.[rowIndex];
  const baseOrig = Array.isArray(row) ? String(row[0] || '') : '';
  const baseText = Array.isArray(row) ? String(row[1] || '') : '';
  const p = doc.paras?.[rowIndex];
  if (!p || p.readOnly || !baseText.trim() || (baseOrig && baseOrig !== p.orig)) {
    toast.info('该行没有匹配的机翻基线记录');
    return false;
  }
  const snap = snapshotDocForProof(doc);
  const nextTrans = p.brackets && !baseText.startsWith('「') ? `「${baseText}」` : baseText;
  documentsStore.editRow(doc.id, rowIndex, { translation: nextTrans, src: 'mt' }, { recordUndo: true });
  import('./mt.svelte.js').then((m) => m.bumpRowEditVersion(doc.id, rowIndex)).catch(() => {});
  recordBatchProofDiff(doc, snap, 'restore');
  scheduleDocAutosave(doc);
  bump();
  toast.success(`已将第 ${rowIndex + 1} 行回退为机翻初稿`);
  return true;
}

/* ---------------- 校对意见报告 & Obsidian 单向联动 ---------------- */

export async function exportProofReport(doc = documentsStore.active) {
  if (!doc) return null;
  settleAllInputs(doc);
  const entry = getCache(doc.id);
  const report = buildProofReport(doc.paras, entry.changes, { filename: doc.name });
  if (!report.count) {
    toast.info('当前文档暂无批注或修改记录可导出');
    return null;
  }
  try {
    const res = await saveProofReport(report.markdown, doc.name);
    if (res?.downloaded) {
      toast.success(`已下载校对意见报告（共 ${report.count} 项）`);
    } else {
      toast.success(`已导出校对意见报告到 Obsidian 库（共 ${report.count} 项）`);
    }
    return res;
  } catch (e) {
    toast.error(e?.message || '导出校对意见报告失败');
    return null;
  }
}

export async function pickObsidianVault() {
  try {
    const picked = await chooseVault();
    if (!picked) return '';
    proofState.obsidianVault = picked;
    await saveExportPrefs({ vault: picked, projects: proofState.obsidianProjects });
    toast.success(`已绑定 Obsidian 库：${picked}`);
    return picked;
  } catch (e) {
    toast.error(e?.message || '选择 Obsidian 库失败');
    return '';
  }
}

export async function collectChangeToObsidian(change, opts = {}) {
  const doc = documentsStore.active;
  if (!doc || !change) return null;
  settleAllInputs(doc);
  const project = String(opts.project || doc.name.replace(/\.[^.]+$/, '') || '未命名作品').trim();
  const vault = String(opts.vault || proofState.obsidianVault || '').trim();
  try {
    const record = await buildCase({
      paras: doc.paras,
      change,
      document: doc.path || doc.name,
      filename: doc.name,
      project,
      route: opts.route || '',
      note: opts.note || '',
      tags: Array.isArray(opts.tags) ? opts.tags : [],
    });
    const md = caseMarkdown(record);
    if (opts.downloadOnly || (!platform.isDesktop() && !vault)) {
      fsx.downloadText(md, `${record.id}.md`);
      toast.success('已下载 Obsidian 经验卡 Markdown');
      return { downloaded: true, record };
    }
    const res = await saveCaseFile(vault, record, md);
    if (!proofState.obsidianProjects.includes(project)) {
      proofState.obsidianProjects = [project, ...proofState.obsidianProjects].slice(0, 12);
      saveExportPrefs({ vault, projects: proofState.obsidianProjects }).catch(() => {});
    }
    if (res?.created === false) {
      toast.info('Obsidian 库中已存在同 ID 经验卡（单向防覆盖保护）');
    } else {
      toast.success('已写入 Obsidian 经验卡');
    }
    if (opts.openAfter) {
      await openCaseFile(vault, record, res);
    }
    return { ...res, record };
  } catch (e) {
    toast.error(e?.message || '收藏到 Obsidian 失败');
    return null;
  }
}

/** 按需执行交付前全稿体检（不拖慢编辑按键路径，仅供导出弹窗与显式体检使用） */
export function runPreflightChecks(doc = documentsStore.active) {
  if (!doc?.paras?.length) {
    return { total: 0, control: 0, overflow: 0, kana: 0, other: 0 };
  }
  const prefs = settingsStore.current;
  const diag = collectDiagnostics(doc.paras, glossaryState.data, {
    checkControls: !!prefs.checkControls,
    tokenProfile: doc?.tokenProfile,
    widthLimit: Number(prefs.widthLimit) || 0,
    byteLimit: Number(prefs.byteLimit) || 0,
    byteEncoding: prefs.byteEncoding || 'utf8',
    checkKana: true,
    kanaWhitelist: getEffectiveKanaWhitelist(),
  });
  let control = 0;
  let overflow = 0;
  let kana = 0;
  let other = 0;
  for (const item of diag.items) {
    if (item.kind === 'control') control += 1;
    else if (item.kind === 'overflow') overflow += 1;
    else if (item.kind === 'kana') kana += 1;
    else other += 1;
  }
  return { total: diag.total, control, overflow, kana, other };
}

/** Obsidian 术语单向导入（锁定发起命名空间，仅增量新增 names/terms，绝不覆盖既有词条或回写脚本） */
export async function importGlossaryFromObsidianTexts(noteList, expectedNs = currentGlossaryNamespace()) {
  const parsed = [];
  for (const item of Array.isArray(noteList) ? noteList : []) {
    if (!item || typeof item.content !== 'string') continue;
    parsed.push(parseNote(item.content, item.name || 'note.md'));
  }
  const merged = mergeNotes(parsed);
  const res = await mergeNewGlossaryEntries({
    names: merged.names,
    terms: merged.terms,
    expectedNamespace: expectedNs,
  });
  if (res.aborted) {
    toast.warning('项目或文档已切换，已取消本次 Obsidian 术语导入');
    return { addedNames: 0, addedTerms: 0, skippedExisting: 0, merged, aborted: true };
  }
  const { addedNames, addedTerms, skippedExisting } = res;
  if (addedNames + addedTerms > 0) {
    const skipNote = skippedExisting > 0 ? `（跳过 ${skippedExisting} 条已存在词条）` : '';
    toast.success(`已从 Obsidian 增量导入人名 ${addedNames} 条、术语 ${addedTerms} 条${skipNote}`);
  } else if (skippedExisting > 0) {
    toast.info(`未导入新词条（所选笔记中有 ${skippedExisting} 条与当前术语表同名，已保留原译法）`);
  } else {
    toast.info('未在所选笔记中发现可导入的人名或术语');
  }
  return { addedNames, addedTerms, skippedExisting, merged };
}

export function getRowMtBaselineText(rowIndex, doc = documentsStore.active) {
  void proofState.version;
  if (!doc) return '';
  const p = doc.paras?.[rowIndex];
  const entry = getCache(doc.id);
  const row = entry?.mtBaseline?.rows?.[rowIndex];
  if (!Array.isArray(row)) return '';
  if (p && typeof row[0] === 'string' && row[0] && row[0] !== p.orig) return '';
  return String(row[1] || '');
}

export function formatTransPreview(para) {
  return transValue(para);
}
