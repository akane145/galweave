// src/state/workbench.svelte.js — 非阻塞底部工作台（跨文件搜索 / 译法查重 / 全部替换预览 / 标点规范化预览）

import { searchProjectDocs, findProjectInconsistencies } from '../core/project-search.js';
import {
  buildReplacePlan,
  buildInconsistencyUnifyPlan,
  buildGlossaryMigrationPlan,
  planReplaceCommit,
  commitReplaceEntries,
} from '../core/replace-apply.js';
import { collectNormalizable, NORM_RULES, NORM_IDS } from '../core/textnorm.js';
import { computeDone } from '../core/parsers.js';
import { platform } from '../platform/adapter.js';
import { parseScriptText } from '../services/document-codec.js';
import { openScriptPath, openProjectTreeEntry, scheduleDocAutosave } from '../services/document-service.js';
import { documentsStore } from './documents.svelte.js';
import { settingsStore } from './settings.svelte.js';
import { projectState } from './project.svelte.js';
import { requestJumpToRow, editorState } from './editor.svelte.js';
import { openWorkbench } from './workspace.svelte.js';
import { toast } from './toast.svelte.js';
import { bumpRowEditVersion } from './mt.svelte.js';
import { snapshotDocForProof, recordBatchProofDiff, settleAllInputs } from './proof.svelte.js';

const MAX_FOLDER_SCAN_FILES = 60;
const SCRIPT_EXT_RE = /\.(txt|ks)$/i;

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
async function collectProjectDocs(includeFolder = false) {
  const openList = documentsStore.list;
  const activeId = documentsStore.activeId;
  const docs = [];
  const seenKeys = Object.create(null);

  for (const d of openList) {
    const key = String(d.path || d.key || d.relPath || d.name || d.id).replace(/\\/g, '/').toLowerCase();
    seenKeys[key] = true;
    docs.push({
      name: d.relPath || d.name,
      path: d.path || null,
      relPath: d.relPath || '',
      handle: d.browserHandle || null,
      tabKey: d.id,
      isCurrent: d.id === activeId,
      paras: d.paras || [],
    });
  }

  if (includeFolder && projectState.entries.length) {
    let scanned = 0;
    for (const ent of projectState.entries) {
      if (scanned >= MAX_FOLDER_SCAN_FILES) break;
      if (!ent || ent.kind !== 'file' || !SCRIPT_EXT_RE.test(ent.name || '')) continue;
      const entRel = ent.relPath || ent.name;
      const entKey = ent.path
        ? String(ent.path).replace(/\\/g, '/').toLowerCase()
        : String(ent.projectId ? `browser-dir:${ent.projectId}/${entRel}` : entRel).replace(/\\/g, '/').toLowerCase();
      if (seenKeys[entKey]) continue;
      seenKeys[entKey] = true;
      scanned += 1;
      try {
        let rawText = '';
        if (ent.path && platform.isDesktop()) {
          const res = await platform.readFile({ path: ent.path });
          rawText = res?.content || '';
        } else if (ent.handle && typeof ent.handle.getFile === 'function') {
          const f = await ent.handle.getFile();
          const res = await platform.readFile(f);
          rawText = res?.content || '';
        }
        if (!rawText) continue;
        const parsed = parseScriptText(rawText);
        docs.push({
          name: entRel,
          path: ent.path || null,
          relPath: entRel,
          projectId: ent.projectId || '',
          handle: ent.handle || null,
          tabKey: null,
          isCurrent: false,
          paras: parsed.paras || [],
        });
      } catch (e) { /* 跳过无法读取的文件 */ }
    }
  }
  return docs;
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
  workbenchState.dupScanning = true;
  try {
    const docs = await collectProjectDocs(workbenchState.includeFolder);
    workbenchState.dupScannedDocs = docs.length;
    workbenchState.dupGroups = findProjectInconsistencies(docs);
    return workbenchState.dupGroups;
  } finally {
    workbenchState.dupScanning = false;
  }
}

/* ---------------- 全部替换预览与按字段原子落盘 ---------------- */

export function previewReplacePlan(opts = {}) {
  const doc = documentsStore.active;
  if (!doc) {
    toast.info('请先打开一份脚本再预览替换');
    return null;
  }
  if (typeof opts.find === 'string') workbenchState.replaceFind = opts.find;
  else if (!workbenchState.replaceFind && editorState.findQuery) {
    workbenchState.replaceFind = editorState.findQuery;
  }
  if (typeof opts.replace === 'string') workbenchState.replaceWith = opts.replace;
  else if (!workbenchState.replaceWith && editorState.replaceQuery) {
    workbenchState.replaceWith = editorState.replaceQuery;
  }
  if (opts.scope) workbenchState.replaceScope = opts.scope;
  if (typeof opts.matchCase === 'boolean') workbenchState.replaceCase = opts.matchCase;

  const q = workbenchState.replaceFind;
  if (!q) {
    workbenchState.replacePlan = null;
    workbenchState.replacePicked = [];
    return null;
  }

  const plan = buildReplacePlan(
    doc.paras,
    q,
    workbenchState.replaceWith,
    workbenchState.replaceScope,
    workbenchState.replaceCase,
  );
  workbenchState.replaceDocId = doc.id;
  workbenchState.replaceStructRev = doc.structureRevision || 0;
  workbenchState.replacePlan = plan;
  workbenchState.replacePicked = plan.rows.map((r) => r.i);
  openWorkbench('replace');
  return plan;
}

export function toggleReplacePick(rowIndex) {
  const has = workbenchState.replacePicked.includes(rowIndex);
  workbenchState.replacePicked = has
    ? workbenchState.replacePicked.filter((x) => x !== rowIndex)
    : [...workbenchState.replacePicked, rowIndex];
}

export function selectAllReplacePicks(selectAll) {
  if (!workbenchState.replacePlan) return;
  workbenchState.replacePicked = selectAll ? workbenchState.replacePlan.rows.map((r) => r.i) : [];
}

/** 按 replace-apply.js 硬约定校验并原子落盘（单次撤销 + 只写目标字段 + 仅译文写 human） */
export function commitReplacePlan() {
  const plan = workbenchState.replacePlan;
  const doc = workbenchState.replaceDocId ? documentsStore.getById(workbenchState.replaceDocId) : null;
  if (!doc || !plan || !plan.rows.length) return false;
  if (!workbenchState.replacePicked.length) {
    toast.info('请先勾选至少一条要替换的行');
    return false;
  }

  settleAllInputs(doc);
  if ((doc.structureRevision || 0) !== (workbenchState.replaceStructRev || 0)) {
    toast.warning('文档结构在预览后已被重新解析，已中止替换以防错行，请重新预览');
    return false;
  }
  const check = planReplaceCommit({
    paras: doc.paras,
    rows: plan.rows,
    picked: workbenchState.replacePicked,
    field: plan.field,
  });

  if (!check.ok) {
    const msg = check.reason === 'row-missing'
      ? `第 ${check.i + 1} 行已不存在，请重新生成替换预览`
      : check.reason === 'readonly-name'
        ? `第 ${check.i + 1} 行角色名为只读结构，已拒绝替换`
        : `第 ${check.i + 1} 行在预览后已被改动，已中止提交以防覆盖，请重新预览`;
    toast.warning(msg);
    return false;
  }

  const snap = snapshotDocForProof(doc);
  const indices = check.entries.map((e) => e.i);
  documentsStore.pushUndo(doc.id, indices);
  const applied = commitReplaceEntries(doc.paras, check.entries, check.field);

  for (const i of applied) {
    const p = doc.paras[i];
    if (p) p.done = computeDone(p);
    bumpRowEditVersion(doc.id, i);
  }

  recordBatchProofDiff(doc, snap, 'batch');
  documentsStore.bumpRevision(doc.id);
  documentsStore.markDirty(doc.id, true);
  documentsStore.notify();
  scheduleDocAutosave(doc);

  toast.success(`已替换 ${applied.length} 行（可 Ctrl+Z 单次撤销）`);
  // 刷新预览以反映最新状态（仅普通查找替换模式刷新，定向迁移预览提交后清空防混淆）
  if (plan.customKind) {
    workbenchState.replacePlan = null;
    workbenchState.replacePicked = [];
  } else {
    previewReplacePlan();
  }
  return true;
}

/** 预览统一当前文档中的同源异译条目（优先聚焦命中已打开文档；若含未打开文件则提示先打开） */
export function previewUnifyInconsistency(group, targetTrans) {
  if (!group || !targetTrans) return null;
  const openRefs = [];
  let unopenedCount = 0;
  for (const v of group.variants || []) {
    if (v.trans === targetTrans) continue;
    for (const ref of v.refs || []) {
      if (ref.tabKey && documentsStore.getById(ref.tabKey)) openRefs.push(ref);
      else unopenedCount += 1;
    }
  }
  const targetDocId = openRefs[0]?.tabKey || documentsStore.activeId;
  const doc = targetDocId ? documentsStore.getById(targetDocId) : null;
  if (!doc) {
    toast.info('涉及的脚本尚未打开，请先点击文件标签打开后再生成统一替换预览');
    return null;
  }
  documentsStore.activate(doc.id);
  const plan = buildInconsistencyUnifyPlan(doc.paras, group.orig, targetTrans);
  if (!plan.rows.length) {
    if (unopenedCount > 0) {
      toast.info(`当前已打开脚本中无需统一；另有 ${unopenedCount} 处位于未打开文件，请先点击文件芯片打开`);
    } else {
      toast.info('当前文档中该句已统一为此译法');
    }
    return null;
  }
  workbenchState.replaceDocId = doc.id;
  workbenchState.replaceStructRev = doc.structureRevision || 0;
  workbenchState.replacePlan = plan;
  workbenchState.replacePicked = plan.defaultPicked.slice();
  openWorkbench('replace');
  if (unopenedCount > 0) {
    toast.info(`已生成「${doc.name}」的统一预览（默认跳过已定稿行）；另有 ${unopenedCount} 处位于未打开文件`);
  }
  return plan;
}

/** 预览当前文档中旧术语/旧译名向新译法的安全迁移 */
export function previewGlossaryMigration({ src, oldDst, newDst, kind = 'term' } = {}) {
  const doc = documentsStore.active;
  if (!doc) {
    toast.info('请先打开一份脚本再预览旧译法迁移');
    return null;
  }
  const plan = buildGlossaryMigrationPlan(doc.paras, { src, oldDst, newDst, kind });
  if (!plan.rows.length) {
    toast.info(`当前文档「${doc.name}」中没有需要从「${oldDst}」迁移的未更改条目`);
    return null;
  }
  workbenchState.replaceDocId = doc.id;
  workbenchState.replaceStructRev = doc.structureRevision || 0;
  workbenchState.replacePlan = plan;
  workbenchState.replacePicked = plan.defaultPicked.slice();
  openWorkbench('replace');
  return plan;
}

/* ---------------- 标点规范化预览与单次撤销应用 ---------------- */

export function previewNormalizePlan(customRules) {
  const doc = documentsStore.active;
  if (!doc) {
    toast.info('请先打开一份脚本再预览标点规范化');
    return [];
  }
  const rules = Array.isArray(customRules) ? customRules : settingsStore.current.customNormRules || [];
  try {
    const items = collectNormalizable(doc.paras, workbenchState.normEnabledIds, rules);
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
