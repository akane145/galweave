// src/state/workbench.svelte.js — 非阻塞底部工作台（跨文件搜索 / 译法查重 / 全部替换预览 / 标点规范化预览）

import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { searchProjectDocs, findProjectInconsistencies } from '../core/project-search.js';
import { makeMemberRefKey } from '../core/inconsistency-decisions.js';
import { isPathInsideDir, relativeProjectPath } from '../core/project-root.js';
import {
  buildReplacePlan,
  buildInconsistencyUnifyPlan,
  buildGlossaryMigrationPlan,
  commitReplaceEntries,
} from '../core/replace-apply.js';
import { buildMultiDocDiffPlan, buildRecordPackReviewPlan, validateDiffFileCommit } from '../core/diff-review.js';
import { compareStat } from '../core/fileguard.js';
import { collectNormalizable, NORM_RULES, NORM_IDS } from '../core/textnorm.js';
import { computeDone } from '../core/parsers.js';
import { platform } from '../platform/adapter.js';
import { projectEntryKey, scanProjectScripts } from '../services/project-indexer.js';
import {
  openScriptPath, openProjectTreeEntry, scheduleDocAutosave, openUnopenedDocForCrossFileEdit,
  applyRecordPackDiffReview, takeBackgroundProofChanges,
} from '../services/document-service.js';
import { documentsStore } from './documents.svelte.js';
import { settingsStore } from './settings.svelte.js';
import { loadProjectOfflineRules, projectState } from './project.svelte.js';
import { getInconsistencyProjectRoot, getInconsistencyScopeKey, loadInconsistencyDecisions } from './inconsistency.svelte.js';
import { requestJumpToRow, editorState } from './editor.svelte.js';
import { openWorkbench } from './workspace.svelte.js';
import { toast } from './toast.svelte.js';
import { bumpRowEditVersion } from './mt.svelte.js';
import { snapshotDocForProof, recordBatchProofDiff, settleAllInputs, getChangesForDoc, seedChangesForDoc, flushProofSave } from './proof.svelte.js';

export { NORM_RULES, NORM_IDS };

export const workbenchState = $state({
  // 跨文件搜索
  searchQuery: '',
  searchScope: 'all', // 'all' | 'orig' | 'trans' | 'name'
  searchCase: false,
  includeFolder: false,
  searching: false,
  searchResult: { total: 0, truncated: false, groups: [] },

  // 译法不一致查重
  dupScanning: false,
  dupGroups: [],
  dupScannedDocs: 0,
  dupScopeKey: '',

  diffScope: 'active',
  diffReview: null,
  diffPicked: {},
  diffRowChoices: {},
  diffGlossaryPicks: [],
  diffPreviewing: false,
  diffCommitting: false,

  // 全部替换预览
  replaceFind: '',
  replaceWith: '',
  replaceScope: 'all', // 'all' | 'trans' | 'name'
  replaceCase: false,
  replaceDocId: '',
  replaceStructRev: 0,
  replacePlan: null, // { field, rows, total, nameTotal, grand }
  replacePicked: [], // 选中的行号数组

  // 标点规范化预览
  normEnabledIds: NORM_IDS.slice(),
  normDocId: '',
  normItems: [], // [{ i, from, to }]
  normPicked: [], // 选中的行号数组
});

/** 收集用于跨文件搜索/查重的文档列表（已打开文档优先取内存最新 paras） */
async function collectProjectDocs(includeFolder = false, { maxFiles, isCancelled } = {}) {
  const entries = includeFolder ? projectState.entries : [];
  const openDocs = documentsStore.list;
  const activeId = documentsStore.activeId;
  const folderPath = projectState.folderPath;
  const offlineRules = entries.length ? await loadProjectOfflineRules() : [];
  const records = await scanProjectScripts({
    entries, openDocs, activeId, folderPath, offlineRules, maxFiles, isCancelled, includeUnlistedOpenDocs: true,
  });
  return records.map((record) => ({ ...record, name: record.relPath || record.name }));
}

/** 执行跨文件全局搜索 */
export async function runCrossFileSearch(queryOverride) {
  if (typeof queryOverride === 'string') workbenchState.searchQuery = queryOverride;
  const q = workbenchState.searchQuery;
  if (!q) {
    workbenchState.searchResult = { total: 0, truncated: false, groups: [] };
    return workbenchState.searchResult;
  }
  workbenchState.searching = true;
  try {
    const docs = await collectProjectDocs(workbenchState.includeFolder);
    workbenchState.searchResult = searchProjectDocs(docs, q, {
      scope: workbenchState.searchScope,
      matchCase: workbenchState.searchCase,
    });
    return workbenchState.searchResult;
  } finally {
    workbenchState.searching = false;
  }
}

/** 从跨文件搜索或译法查重条目跳转到对应文档与行 */
export async function openWorkbenchTarget({ tabKey, path, relPath, projectId, handle, name, rowIndex }) {
  if (tabKey && documentsStore.getById(tabKey)) {
    documentsStore.activate(tabKey);
    requestJumpToRow(rowIndex, { docId: tabKey, center: true, focus: true });
    return true;
  }
  if (path && platform.isDesktop()) {
    const session = await openScriptPath(path);
    if (session) {
      requestJumpToRow(rowIndex, { docId: session.id, center: true, focus: true });
      return true;
    }
    return false;
  }
  if (handle) {
    const session = await openProjectTreeEntry({
      kind: 'file',
      handle,
      name: (name || handle.name || '').split('/').pop() || handle.name,
      relPath: relPath || name || handle.name,
      projectId: projectId || projectState.browserProjectId || '',
    });
    if (session) {
      requestJumpToRow(rowIndex, { docId: session.id, center: true, focus: true });
      return true;
    }
    return false;
  }
  return false;
}

/** 扫描译法不一致（同一原文多种译法） */
export async function runInconsistencyScan() {
  if (workbenchState.dupScanning) return;
  const scopeKey = getInconsistencyScopeKey();
  const root = getInconsistencyProjectRoot();
  workbenchState.dupScanning = true;
  try {
    const [docs] = await Promise.all([
      collectProjectDocs(workbenchState.includeFolder),
      loadInconsistencyDecisions(),
    ]);
    if (scopeKey !== getInconsistencyScopeKey()) return;
    const reviewDocs = docs.map((doc) => {
      const browserPrefix = doc.projectId ? `browser-dir:${doc.projectId}/` : '';
      let relPath = doc.relPath || doc.name;
      if (doc.path && root) {
        relPath = isPathInsideDir(doc.path, root) ? relativeProjectPath(doc.path, root) : doc.path;
      } else if (browserPrefix && doc.key.startsWith(browserPrefix)) {
        relPath = doc.key.slice(browserPrefix.length);
      }
      const openDoc = doc.tabKey ? documentsStore.getById(doc.tabKey) : null;
      return { ...doc, relPath, structureRevision: openDoc ? openDoc.structureRevision || 0 : undefined };
    });
    workbenchState.dupScannedDocs = docs.length;
    workbenchState.dupGroups = findProjectInconsistencies(reviewDocs);
    workbenchState.dupScopeKey = scopeKey;
    return workbenchState.dupGroups;
  } finally {
    workbenchState.dupScanning = false;
  }
}

/* ---------------- 差异审阅 ---------------- */

const diffScopes = ['active', 'open', 'project'];
let previewRevision = 0;
let migrationInput = null;
let activePreviewDocId = '';

function syncLegacyReplace() {
  const plan = workbenchState.diffReview;
  const file = plan?.kind === 'record-pack' ? null : plan?.files.find((group) => !group.skipped);
  workbenchState.replaceDocId = file?.docId || '';
  workbenchState.replaceStructRev = file?.structRev || 0;
  workbenchState.replacePicked = file ? workbenchState.diffPicked[file.fileKey] : [];
  workbenchState.replacePlan = file ? {
    field: file.field, rows: file.rows, defaultPicked: file.defaultPicked,
    customKind: plan.kind === 'replace' ? undefined : plan.kind,
    total: file.field === 'translation' ? file.rows.length : 0,
    nameTotal: file.field === 'nameTr' ? file.rows.length : 0, grand: file.rows.length,
  } : null;
}

function setReview(plan) {
  workbenchState.diffReview = plan;
  workbenchState.diffPicked = Object.fromEntries((plan?.files || []).map((file) => [file.fileKey, file.defaultPicked || []]));
  workbenchState.diffRowChoices = { ...plan?.defaultChoices };
  workbenchState.diffGlossaryPicks = plan?.defaultGlossaryPicks || [];
  syncLegacyReplace();
  if (plan) openWorkbench('replace');
}

export function clearDiffReview() {
  if (workbenchState.diffCommitting) return;
  previewRevision += 1;
  workbenchState.diffPreviewing = false;
  setReview(null);
}

async function previewMultiDoc({ kind, scope, title, subtitle, docId, buildDocPlan, includeDoc, validatePlan }) {
  if (workbenchState.diffCommitting) return null;
  const revision = ++previewRevision;
  workbenchState.diffPreviewing = true;
  setReview(null);
  openWorkbench('replace');
  try {
    const docs = await collectProjectDocs(scope === 'project', {
      maxFiles: Infinity,
      isCancelled: () => previewRevision !== revision,
    });
    if (previewRevision !== revision) return null;
    const candidates = docs.filter((doc) => !doc.entry?.recordKey
      && (scope !== 'active' || doc.tabKey === docId)).flatMap((doc) => {
      const live = doc.isOpen ? documentsStore.getById(doc.tabKey) : null;
      if (doc.isOpen && (!live || live.recordKey)) return [];
      if (live) settleAllInputs(live);
      return [{
        ...doc, fileKey: live?.id || doc.key, docId: live?.id,
        structRev: live?.structureRevision || 0,
        paras: live?.paras || doc.paras,
        writebackDisabled: !!(live?.writebackDisabled ?? doc.writebackDisabled) || !!(live?.sourceLossy ?? doc.sourceLossy),
      }];
    });
    const plan = buildMultiDocDiffPlan({ kind, scope, title, subtitle, docs: includeDoc ? candidates.filter(includeDoc) : candidates, buildDocPlan });
    validatePlan?.(plan);
    setReview(plan);
    return plan;
  } catch (e) {
    if (previewRevision === revision) toast.warning(e?.message || '无法生成差异预览');
    return null;
  } finally {
    if (previewRevision === revision) workbenchState.diffPreviewing = false;
  }
}

export function previewReplacePlan(opts = {}) {
  if (workbenchState.diffCommitting) return null;
  if (typeof opts.find === 'string') workbenchState.replaceFind = opts.find;
  else if (!workbenchState.replaceFind && editorState.findQuery) workbenchState.replaceFind = editorState.findQuery;
  if (typeof opts.replace === 'string') workbenchState.replaceWith = opts.replace;
  else if (!workbenchState.replaceWith && editorState.replaceQuery) workbenchState.replaceWith = editorState.replaceQuery;
  if (opts.scope) workbenchState.replaceScope = opts.scope;
  if (typeof opts.matchCase === 'boolean') workbenchState.replaceCase = opts.matchCase;
  const { replaceFind, replaceWith, replaceScope, replaceCase, diffScope } = workbenchState;
  if (!replaceFind) {
    clearDiffReview();
    return null;
  }
  activePreviewDocId = opts.docId ?? documentsStore.activeId;
  return previewMultiDoc({
    kind: 'replace', scope: diffScope, title: `「${replaceFind}」→「${replaceWith}」`, docId: activePreviewDocId,
    buildDocPlan: (doc) => buildReplacePlan(doc.paras, replaceFind, replaceWith, replaceScope, replaceCase),
  });
}

export function previewUnifyInconsistency(group, targetTrans, { selectedRefs } = {}) {
  if (!group || !targetTrans) return null;
  const selected = selectedRefs ? new SvelteSet(selectedRefs.map(makeMemberRefKey)) : null;
  const refs = (group.variants || []).filter((variant) => variant.trans !== targetTrans)
    .flatMap((variant) => variant.refs || []).filter((ref) => !selected || selected.has(makeMemberRefKey(ref)));
  const refsByFile = new SvelteMap();
  for (const ref of refs) {
    const key = projectEntryKey(ref) || ref.tabKey;
    for (const identity of [key, ref.tabKey].filter(Boolean)) {
      if (!refsByFile.has(identity)) refsByFile.set(identity, new SvelteMap());
      refsByFile.get(identity).set(ref.rowIndex, ref);
    }
  }
  const matched = new SvelteSet();
  const refsFor = (doc) => refsByFile.get(doc.docId) || refsByFile.get(doc.key || projectEntryKey(doc));
  return previewMultiDoc({
    kind: 'inconsistency', scope: 'project', title: `「${group.orig}」→「${targetTrans}」`,
    includeDoc: (doc) => Boolean(refsFor(doc)),
    buildDocPlan(doc) {
      const docRefs = refsFor(doc);
      const plan = buildInconsistencyUnifyPlan(doc.paras, group.orig, targetTrans);
      const rows = plan.rows.filter((row) => {
        const ref = docRefs.get(row.i);
        return ref && (ref.tabKey !== doc.docId || ref.structureRevision === undefined || ref.structureRevision === doc.structRev)
          && String(doc.paras[row.i].id ?? row.i) === ref.id && (ref.trans === undefined || row.before === ref.trans);
      });
      if (rows.length !== docRefs.size) throw new Error('位置或译法已变化，请重新扫描后再统一');
      for (const ref of docRefs.values()) matched.add(ref);
      return { ...plan, rows, defaultPicked: rows.filter((row) => !row.approved).map((row) => row.i) };
    },
    validatePlan(plan) {
      for (const file of plan.files) {
        if (file.skipped) for (const ref of (refsFor(file)?.values() || [])) matched.add(ref);
      }
      if (refs.some((ref) => !matched.has(ref))) throw new Error('部分脚本已关闭或位置已变化，请重新扫描');
    },
  });
}

export function previewGlossaryMigration({ src, oldDst, newDst, kind = 'term', scope = 'open', docId = documentsStore.activeId } = {}) {
  if (workbenchState.diffCommitting) return null;
  if (!diffScopes.includes(scope)) return null;
  migrationInput = { src, oldDst, newDst, kind, docId };
  workbenchState.diffScope = scope;
  return previewMultiDoc({
    kind: 'glossary-migration', scope, docId, title: `「${oldDst}」→「${newDst}」`, subtitle: src,
    buildDocPlan: (doc) => buildGlossaryMigrationPlan(doc.paras, { src, oldDst, newDst, kind }),
  });
}

export function setDiffScope(scope) {
  if (!diffScopes.includes(scope) || workbenchState.diffCommitting) return;
  const kind = workbenchState.diffReview?.kind;
  workbenchState.diffScope = scope;
  if (kind === 'glossary-migration') return previewGlossaryMigration({ ...migrationInput, scope });
  if (kind === 'replace') return previewReplacePlan({ replace: workbenchState.replaceWith, docId: activePreviewDocId });
}

export function openRecordPackDiffReview(input) {
  if (workbenchState.diffCommitting) return null;
  settleAllInputs(input.targetDoc);
  settleAllInputs(input.recordDoc);
  const plan = buildRecordPackReviewPlan(input);
  if (!plan.ok) {
    toast.warning(plan.reason);
    return null;
  }
  clearDiffReview();
  setReview({ ...plan, targetNamespace: input.targetNamespace });
  return plan;
}

export function toggleDiffFileRow(fileKey, rowIndex) {
  const file = workbenchState.diffReview?.files.find((group) => group.fileKey === fileKey);
  if (workbenchState.diffCommitting || !file || file.skipped || workbenchState.diffReview.kind === 'record-pack'
    || !file.rows.some((row) => row.i === rowIndex)) return;
  const picked = workbenchState.diffPicked[fileKey];
  workbenchState.diffPicked[fileKey] = picked.includes(rowIndex)
    ? picked.filter((i) => i !== rowIndex) : [...picked, rowIndex];
  syncLegacyReplace();
}

export function selectAllDiffRows(selectAll) {
  const plan = workbenchState.diffReview;
  if (workbenchState.diffCommitting || !plan || plan.kind === 'record-pack') return;
  workbenchState.diffPicked = Object.fromEntries(plan.files.map((file) => [
    file.fileKey, selectAll && !file.skipped ? file.rows.map((row) => row.i) : [],
  ]));
  syncLegacyReplace();
}

export function toggleReplacePick(rowIndex) {
  const file = workbenchState.diffReview?.files.find((group) => !group.skipped);
  if (file) toggleDiffFileRow(file.fileKey, rowIndex);
}

export const selectAllReplacePicks = selectAllDiffRows;

export function setRecordPackRowChoice(rowIndex, mode) {
  const plan = workbenchState.diffReview;
  if (workbenchState.diffCommitting || plan?.kind !== 'record-pack') return;
  const row = plan.files[0].rows.find((item) => item.i === rowIndex);
  if (!row || !['keep-local', 'take-pack', 'annotations-only'].includes(mode)
    || (mode === 'annotations-only' && !row.hasAnnoDiff)) return;
  workbenchState.diffRowChoices[rowIndex] = mode;
}

export function bulkRecordPackRowChoices(mode) {
  const plan = workbenchState.diffReview;
  if (workbenchState.diffCommitting || plan?.kind !== 'record-pack') return;
  if (!['auto', 'keep-local', 'take-pack'].includes(mode)) return;
  workbenchState.diffRowChoices = Object.fromEntries(plan.files[0].rows.map((row) => [
    row.i, mode === 'auto'
      ? (row.conflictKind === 'no-base' && row.hasTextDiff ? 'keep-local' : plan.defaultChoices[row.i])
      : mode,
  ]));
}

export function toggleDiffGlossaryPick(key) {
  if (workbenchState.diffCommitting || !workbenchState.diffReview?.defaultGlossaryPicks?.includes(key)) return;
  const picks = workbenchState.diffGlossaryPicks;
  workbenchState.diffGlossaryPicks = picks.includes(key) ? picks.filter((item) => item !== key) : [...picks, key];
}

export async function commitDiffReview() {
  const plan = workbenchState.diffReview;
  if (!plan || workbenchState.diffCommitting) return false;
  workbenchState.diffCommitting = true;
  try {
    if (plan.kind === 'record-pack') {
      if (!await applyRecordPackDiffReview(plan, workbenchState.diffRowChoices, workbenchState.diffGlossaryPicks)) return false;
    } else {
      const targets = [];
      for (const file of plan.files) {
        const picked = workbenchState.diffPicked[file.fileKey];
        if (file.skipped || !picked?.length) continue;
        const doc = file.isOpen ? documentsStore.getById(file.docId) : await openUnopenedDocForCrossFileEdit(file);
        if (!doc) throw new Error(`无法安全载入「${file.name}」，请重新预览`);
        targets.push({ file, picked, doc });
      }
      if (!targets.length) return false;
      await Promise.all(targets.map(async ({ doc }) => {
        let changed = false;
        if (doc.path && doc.fileStat) {
          const stat = await platform.fileStat(doc.path);
          changed = !stat || compareStat(doc.fileStat, stat).changed;
        } else if (doc.browserHandle && plan.scope !== 'active') {
          const file = await doc.browserHandle.getFile();
          const read = await platform.readFile(file);
          changed = read.lossy || read.content !== doc.rawText;
        }
        if (changed) throw new Error(`「${doc.name}」磁盘文件已变化，请重新打开并预览`);
      }));

      // 所有会话在同一同步批次中完成最终检查，验证全部通过后再写入。
      const prepared = targets.map(({ file, picked, doc }) => {
        settleAllInputs(doc);
        const live = documentsStore.getById(doc.id);
        const check = validateDiffFileCommit(file, live, picked, plan.scope);
        const newlyApproved = plan.kind !== 'replace' && file.rows.some((row) => picked.includes(row.i)
          && !row.approved && live?.paras[row.i]?.pr?.status === 'approved');
        if (live !== doc || !check.ok || newlyApproved) throw new Error(`「${file.name}」在预览后已变化，请重新预览`);
        return { doc, check };
      });
      let updated = 0;
      const proofSaves = [];
      for (const { doc, check } of prepared) {
        const backgroundChanges = takeBackgroundProofChanges(doc);
        if (backgroundChanges && !getChangesForDoc(doc.id).length) seedChangesForDoc(doc, backgroundChanges);
        const snap = snapshotDocForProof(doc);
        documentsStore.pushUndo(doc.id, check.entries.map((entry) => entry.i), { includePr: true });
        const applied = commitReplaceEntries(doc.paras, check.entries, check.field);
        for (const i of applied) {
          doc.paras[i].done = computeDone(doc.paras[i]);
          bumpRowEditVersion(doc.id, i);
        }
        recordBatchProofDiff(doc, snap, 'batch');
        documentsStore.bumpRevision(doc.id);
        documentsStore.markDirty(doc.id, true);
        scheduleDocAutosave(doc);
        if (backgroundChanges) proofSaves.push(flushProofSave(doc));
        updated += applied.length;
      }
      documentsStore.notify();
      await Promise.all(proofSaves);
      toast.success(`已在 ${prepared.length} 份脚本中更新 ${updated} 行，各文档均支持 Ctrl+Z 撤销`);
    }
    setReview(null);
    return true;
  } catch (e) {
    toast.warning(e?.message || '差异提交失败，请重新预览');
    return false;
  } finally {
    workbenchState.diffCommitting = false;
  }
}

export const commitReplacePlan = commitDiffReview;

/* ---------------- 标点规范化预览与单次撤销应用 ---------------- */

export function previewNormalizePlan(customRules) {
  const doc = documentsStore.active;
  if (!doc) {
    toast.info('请先打开一份脚本再预览标点规范化');
    return [];
  }
  const rules = Array.isArray(customRules) ? customRules : settingsStore.current.customNormRules || [];
  try {
    const items = collectNormalizable(doc.paras, workbenchState.normEnabledIds, rules, doc.tokenProfile);
    workbenchState.normDocId = doc.id;
    workbenchState.normItems = items;
    workbenchState.normPicked = items.map((x) => x.i);
    openWorkbench('normalize');
    return items;
  } catch (e) {
    toast.error(e?.message || '标点规范化预览失败');
    return [];
  }
}

export function toggleNormRule(ruleId) {
  const has = workbenchState.normEnabledIds.includes(ruleId);
  workbenchState.normEnabledIds = has
    ? workbenchState.normEnabledIds.filter((id) => id !== ruleId)
    : [...workbenchState.normEnabledIds, ruleId];
  if (documentsStore.active) previewNormalizePlan();
}

export function toggleNormPick(rowIndex) {
  const has = workbenchState.normPicked.includes(rowIndex);
  workbenchState.normPicked = has
    ? workbenchState.normPicked.filter((x) => x !== rowIndex)
    : [...workbenchState.normPicked, rowIndex];
}

export function selectAllNormPicks(selectAll) {
  workbenchState.normPicked = selectAll ? workbenchState.normItems.map((x) => x.i) : [];
}

export function commitNormalizePlan() {
  const doc = workbenchState.normDocId ? documentsStore.getById(workbenchState.normDocId) : null;
  if (!doc || !workbenchState.normItems.length) return false;
  const targets = workbenchState.normItems.filter((item) => workbenchState.normPicked.includes(item.i));
  if (!targets.length) {
    toast.info('请先勾选需要规范化的行');
    return false;
  }

  settleAllInputs(doc);
  const snap = snapshotDocForProof(doc);
  documentsStore.pushUndo(doc.id, targets.map((t) => t.i));
  let applied = 0;
  for (const item of targets) {
    const p = doc.paras[item.i];
    if (!p || p.translation !== item.from) continue;
    if (p.readOnly) continue;
    p.translation = item.to;
    p.src = 'human';
    p.done = computeDone(p);
    bumpRowEditVersion(doc.id, item.i);
    applied += 1;
  }

  if (applied > 0) {
    recordBatchProofDiff(doc, snap, 'batch');
    documentsStore.bumpRevision(doc.id);
    documentsStore.markDirty(doc.id, true);
    documentsStore.notify();
    scheduleDocAutosave(doc);
    toast.success(`已完成 ${applied} 行标点规范化（可 Ctrl+Z 单次撤销）`);
  } else {
    toast.info('选中的行已被修改，未执行覆盖，请重新预览');
  }
  previewNormalizePlan();
  return applied > 0;
}
