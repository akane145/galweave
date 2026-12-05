// src/services/document-service.js — 真实脚本加载、解析、安全保存、多格式导出与记录包服务层
//
// 纯函数 parseScriptText / serializeDocument 独立导出，便于 node --test 直接回归；
// IO 编排统一经 platform adapter 与 dialogs.svelte.js 完成，严禁使用原生 alert/confirm。

import { mergeSavedState, mergeSavedStateWithReport, getParseConf, transValue, computeDone } from '../core/parsers.js';
import { buildExportText, suggestExportName, exportFormatLabel, normalizeExportFormat } from '../core/exporter.js';
import { buildBatchExportPlan, buildCombinedExportText, safeBatchFileName } from '../core/batch-export.js';
import { isPathInsideDir, relativeProjectPath } from '../core/project-root.js';
import { findResumeRowForDoc, restoreSessionSnapshot } from '../core/session-resume.js';
import { applyFormatRanking, canExportOriginalCopy, codecFields, parseScriptText, serializeDocument, unsupportedNamedScript } from './document-codec.js';
import { renpyTargetValue } from '../core/renpy-script.js';
export { parseScriptText, serializeDocument };
import { compareStat, conflictMessage, conflictChoices, CONFLICT_ACTIONS, describeWriteResult } from '../core/fileguard.js';
import { suggestWriteEncoding, effectiveSourceEncoding, normalizeEncoding } from '../core/encoding.js';
import { createRecordPack, readRecordPack, extractRecordPackGlossaryDelta } from '../core/record-pack.js';
import { buildRecordPackReviewPlan, recordPackGlossaryItems, resolveRecordPackRowCommit } from '../core/diff-review.js';
import { applyProofData } from '../state/proof-logic.js';
import { isRecordPackJson, detectJsonScript } from '../core/json-script.js';
import { rankFormats } from '../core/workers-client.js';
import { summarizeFormatMatch } from '../core/format-presets.js';
import { parseFormatAny } from '../core/offline-formats.js';
import { readGlossaryByNamespace, writeGlossaryByNamespace } from '../core/glossary.js';
import { saveTm } from '../core/tm.js';
import { loadBaseline, saveBaseline } from '../core/mtbaseline.js';
import { listSnapshots, readSnapshot, writeSnapshot } from '../core/history.js';
import { normalizePath, platform } from '../platform/adapter.js';
import { documentsStore } from '../state/documents.svelte.js';
import { getActiveProjectRoot, loadProjectOfflineRules, projectState, rememberRecentFile, restoreProjectFolder } from '../state/project.svelte.js';
import { editorState, requestJumpToRow } from '../state/editor.svelte.js';
import { getLastSession, getStartupSession } from '../state/session-resume.svelte.js';
import { statsState } from '../state/stats.svelte.js';
import { confirmDialog, choiceDialog } from '../state/dialogs.svelte.js';
import { getTmDataForDoc, harvestTmFromDoc } from '../state/tm.svelte.js';
import { findOpenProjectDocument } from './project-indexer.js';
import { toast } from '../state/toast.svelte.js';
import { workspace } from '../state/workspace.svelte.js';

const autosaveTimers = new Map();
const progressQueues = new Map(); // storageKey -> Promise
const saveQueues = new Map();     // docId -> Promise
const redecodeSeqs = new Map();   // docId -> number
let navSeq = 0;
let batchExportRunning = false;

function progressKeyForDoc(doc) {
  const ns = platform.namespaceFor(doc);
  return ns.stateKey || doc?.id || '';
}

function enqueueKey(map, key, task) {
  if (!key) return task();
  const prev = map.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(task);
  map.set(key, next);
  next.finally(() => {
    if (map.get(key) === next) map.delete(key);
  });
  return next;
}

function buildAutosaveParas(paras) {
  const seenOrig = new Map();
  return (paras || []).map((p) => {
    const occ = seenOrig.get(p.orig) || 0;
    seenOrig.set(p.orig, occ + 1);
    return {
      orig: p.orig,
      translation: p.translation || '',
      nameTr: p.nameTr || '',
      src: p.src || '',
      name: p.name || '',
      offlineKey: p.offlineKey,
      offlineKind: p.offlineKind,
      id: p.id,
      occ,
      baseTrans: typeof p.baseTrans === 'string' ? p.baseTrans : undefined,
      baseNameTr: typeof p.baseNameTr === 'string' ? p.baseNameTr : undefined,
    };
  });
}

function seedParagraphBaselines(paras) {
  for (const p of paras || []) {
    if (!p) continue;
    p.baseTrans = p.translation || '';
    p.baseNameTr = p.nameTr || '';
  }
}

/** 按存储键串行化 500ms 防抖自动保存，防止旧写盘晚于新写盘覆盖 */
export function scheduleDocAutosave(doc) {
  if (!doc || !doc.id) return;
  const prev = autosaveTimers.get(doc.id);
  if (prev) clearTimeout(prev);
  const key = progressKeyForDoc(doc);
  autosaveTimers.set(
    doc.id,
    setTimeout(() => {
      autosaveTimers.delete(doc.id);
      const snapshotParas = buildAutosaveParas(doc.paras);
      void enqueueKey(progressQueues, key, () =>
        platform.saveProgress(doc, snapshotParas).catch(() => {}),
      );
    }, 500),
  );
}

export async function flushDocAutosave(doc) {
  if (!doc || !doc.id) return;
  const prev = autosaveTimers.get(doc.id);
  if (prev) {
    clearTimeout(prev);
    autosaveTimers.delete(doc.id);
  }
  const key = progressKeyForDoc(doc);
  const snapshotParas = buildAutosaveParas(doc.paras);
  await enqueueKey(progressQueues, key, async () => {
    try {
      await platform.saveProgress(doc, snapshotParas);
    } catch (e) { /* 自动保存失败不阻断显式保存 */ }
  });
}

export async function flushAllDocAutosaves() {
  const docs = documentsStore.list;
  await Promise.all(docs.map((d) => flushDocAutosave(d).catch(() => {})));
}

/** 取消待发防抖、等待在途写盘完成，并清除磁盘/IndexedDB/旧 localStorage 全部副本 */
export async function clearDocAutosave(doc) {
  if (!doc || !doc.id) return false;
  const prev = autosaveTimers.get(doc.id);
  if (prev) {
    clearTimeout(prev);
    autosaveTimers.delete(doc.id);
  }
  const key = progressKeyForDoc(doc);
  return enqueueKey(progressQueues, key, async () => {
    try {
      const res = await platform.clearProgress(doc);
      return res !== false;
    } catch (e) {
      return false;
    }
  });
}

function countMergedChanges(beforeParas, afterParas) {
  let restored = 0;
  for (let i = 0; i < beforeParas.length; i += 1) {
    const a = beforeParas[i];
    const b = afterParas[i];
    if (!a || !b) continue;
    if (a.translation !== b.translation || a.nameTr !== b.nameTr) restored += 1;
  }
  return restored;
}

async function parseWithFormatGuidance(text, rules, fileName) {
  const parsed = parseScriptText(text, rules, { fileName, deferRanking: true });
  if (parsed.offlineRule || parsed.ambiguousCandidates?.length || parsed.codecMeta || unsupportedNamedScript(fileName, parsed) ||
      !text.trim() || (!parsed.needsFormatGuidance && parsed.paras.some(row => row.mirror))) return parsed;
  try {
    return applyFormatRanking(text, parsed, await rankFormats(text, rules));
  } catch {
    return parseScriptText(text, rules, { fileName });
  }
}

function showFormatGuidance(doc, parsed) {
  if (documentsStore.activeId !== doc.id) return;
  const issues = parsed.codecMeta?.issues;
  if (issues?.length) {
    const blocks = issues.slice(0, 3).map(({ id, line }) => `${id}（第 ${line} 行）`).join('、');
    toast.warning(`Ren’Py 有 ${issues.length} 个只读块：${blocks}。可导出译文副本。`);
  }
  if (parsed.appliedPreset) toast.info(`已按预设「${parsed.appliedPreset}」识别，可在格式向导中查看。`);
  if (doc.formatGuidance) {
    workspace.workbenchTab = 'raw';
    workspace.workbenchOpen = true;
  }
}

function parseAmbiguousFormatReadOnly(rawText, candidates) {
  const parsed = parseScriptText(rawText, [], { forceStandard: true });
  parsed.formatGuidance = {
    partialScan: false,
    candidates: candidates.map((candidate, index) => ({
      id: `choice:${index}`, name: candidate.rule.name, rule: candidate.rule, ...summarizeFormatMatch(candidate),
    })),
  };
  return { parsed, writebackDisabled: true };
}

async function resolveAmbiguousOfflineFormat(name, rawText, candidates) {
  const choices = candidates.map((doc, idx) => {
    const rName = doc.rule?.name || `格式档案 #${idx + 1}`;
    const count = Array.isArray(doc.records) ? doc.records.length : 0;
    const first = doc.records?.[0]?.source?.values?.text || '';
    const sample = first.length > 26 ? `${first.slice(0, 26)}…` : first;
    return {
      id: `rule:${idx}`,
      label: `${rName}（识别 ${count} 条）`,
      hint: sample ? `首条预览：${sample}` : '按此离线格式档案无损解析与写回',
    };
  });
  choices.push({
    id: 'standard',
    label: '改用标准格式只读浏览（禁用原地写回）',
    hint: '不套用离线档案，仅查看内容；禁止直接覆盖原文件以防丢行',
  });
  choices.push({
    id: 'cancel',
    label: '取消打开',
    hint: '暂不打开该脚本',
  });

  const pick = await choiceDialog({
    title: `「${name}」同时命中 ${candidates.length} 份离线格式档案`,
    message: '为避免按错档案导致回写丢行或破坏结构，请选择本次使用的格式档案：',
    choices,
  });

  if (!pick || pick === 'cancel') return { cancelled: true };
  if (pick === 'standard') return parseAmbiguousFormatReadOnly(rawText, candidates);
  const idx = Number(String(pick).slice(5));
  const chosen = candidates[idx];
  if (!chosen?.rule) return { cancelled: true };
  return {
    parsed: parseScriptText(rawText, [], { selectedOfflineRule: chosen.rule }),
    writebackDisabled: false,
  };
}

async function computeBrowserSessionKey({ name, relPath, key, browserHandle }) {
  if (key) return key;
  if (relPath) return relPath;
  if (browserHandle && typeof browserHandle.isSameEntry === 'function') {
    for (const existing of documentsStore.list) {
      if (!existing || existing.recordKey || existing.path) continue;
      if (existing.browserHandle && typeof existing.browserHandle.isSameEntry === 'function') {
        try {
          if (await existing.browserHandle.isSameEntry(browserHandle)) {
            return existing.key;
          }
        } catch (e) { /* 忽略句柄比对异常 */ }
      }
    }
    const uid =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID().slice(0, 8)
        : Math.random().toString(16).slice(2, 10);
    return `browser-handle:${uid}/${name}`;
  }
  return name;
}

/** 将已读入的原始文本解析、合并本地进度并打开为工作区文档会话 */
export async function openScriptFromText({
  name,
  path = null,
  relPath = '',
  key = '',
  rawText = '',
  encoding = 'utf-8',
  bom = false,
  lossy = false,
  browserHandle = null,
  fileStat = null,
  navToken = 0,
  background = false,
  resume = null,
}) {
  const myNav = background ? navSeq : navToken || ++navSeq;
  const jumpSeq = editorState.jumpSeq;
  let savedRow = resume?.row ?? -1;
  if (!background && !path && !platform.isDesktop()) {
    savedRow = findResumeRowForDoc(getLastSession(), { name });
    if (savedRow < 0) savedRow = findResumeRowForDoc(getStartupSession(), { name });
  }

  const offlineRules = await loadProjectOfflineRules();
  let parsed = await parseWithFormatGuidance(rawText, offlineRules, name);
  let writebackDisabled = !!parsed.writebackDisabled;
  if (background && (writebackDisabled || parsed.ambiguousCandidates?.length
    || unsupportedNamedScript(name, parsed))) return null;
  if (Array.isArray(parsed.ambiguousCandidates) && parsed.ambiguousCandidates.length > 1) {
    const resolved = resume
      ? parseAmbiguousFormatReadOnly(rawText, parsed.ambiguousCandidates)
      : await resolveAmbiguousOfflineFormat(name, rawText, parsed.ambiguousCandidates);
    if (resolved.cancelled) return null;
    parsed = resolved.parsed;
    writebackDisabled = !!resolved.writebackDisabled;
  }
  if (unsupportedNamedScript(name, parsed)) {
    writebackDisabled = true;
    if (!resume) toast.warning(`「${name}」未匹配受支持的台本结构，已锁定原地写回以防损坏原文件。`);
  }

  if (!resume && !parsed.paras.length && !unsupportedNamedScript(name, parsed) && !parsed.codecMeta) {
    toast.warning(`未能从「${name}」解析出可翻译段落，可在设置中心「格式向导」中用 3 步样本标注教会工作台识别。`);
  }

  const sessionKey = path ? path : await computeBrowserSessionKey({ name, relPath, key, browserHandle });
  const probeDoc = { path, name, relPath, key: sessionKey, canonicalDoc: false, recordKey: '' };
  seedParagraphBaselines(parsed.paras);
  let mergedParas = parsed.paras;
  let restored = 0;
  let restoreConflicts = 0;
  try {
    const saved = await platform.loadProgress(probeDoc);
    if (saved && Array.isArray(saved.paras) && saved.paras.length) {
      const report = mergeSavedStateWithReport(parsed.paras, saved.paras);
      mergedParas = report.paras;
      restored = countMergedChanges(parsed.paras, mergedParas);
      restoreConflicts = report.conflicts || 0;
    }
  } catch (e) { /* 读取历史进度失败不影响打开 */ }

  const proof = background ? await platform.readProofReadOnly(path || sessionKey) : null;
  const proofChanges = proof ? applyProofData(mergedParas, proof) : null;
  const srcEnc = normalizeEncoding(encoding || 'utf-8');
  const writeEnc = effectiveSourceEncoding(srcEnc, bom);
  const prevActiveId = documentsStore.activeId;
  if (resume && !resume.shouldContinue()) return null;
  const jumpOnBrowserOpen = !resume && myNav === navSeq && jumpSeq === editorState.jumpSeq
    && !statsState.recoveryVisible && savedRow >= 0 && mergedParas.length > 0;
  const activeRowIndex = resume || jumpOnBrowserOpen
    ? Math.max(0, Math.min(savedRow, mergedParas.length - 1))
    : 0;

  const { session, reused } = documentsStore.open({
    key: sessionKey,
    name,
    path,
    relPath,
    rawText,
    paras: mergedParas,
    nl: parsed.nl,
    trailingBlank: parsed.trailingBlank,
    sourceEncoding: srcEnc,
    sourceBom: !!bom,
    sourceLossy: !!lossy,
    writeEncoding: writeEnc,
    parseConf: getParseConf(),
    offlineRule: parsed.offlineRule,
    offlineDocument: parsed.offlineDocument || mergedParas[0]?.offlineDocument || null,
    ...codecFields(parsed),
    writebackDisabled,
    formatGuidance: parsed.formatGuidance,
    browserHandle,
    fileBacked: true,
    fileStat,
    activeRowIndex,
    dirty: restored > 0,
  });

  // 若在异步读取期间已有更新的打开/切换请求完成，不抢回焦点
  if ((background || myNav < navSeq) && prevActiveId && prevActiveId !== session.id && documentsStore.getById(prevActiveId)) {
    documentsStore.activate(prevActiveId);
  }

  if (background) {
    if (!reused && proofChanges) backgroundProofChanges.set(session, proofChanges);
    return session;
  }
  rememberRecentFile({ name: session.name, path: session.path });
  if (resume) return session;
  if (!reused && jumpOnBrowserOpen) requestJumpToRow(activeRowIndex, { docId: session.id, focus: false });

  if (lossy) {
    toast.warning(`已打开 ${session.name}，但自动解码存在替换字符，建议重新解码。`);
  } else if (reused) {
    toast.info(`已切换到已打开的 ${session.name}`);
  } else if (parsed.codecMeta?.mode === 'monolingual') {
    toast.info(`已打开单语 JSON 台本 ${session.name}（${session.paras.length} 行，已禁用原地覆写，请用「导出」生成译文副本）`);
  } else if (restoreConflicts > 0) {
    toast.warning(`已打开 ${session.name}（恢复 ${restored} 行，另有 ${restoreConflicts} 行因外部修改与本地缓存冲突已暂留原文件版本）`);
  } else if (restored > 0) {
    toast.success(`已打开 ${session.name}（${session.paras.length} 行，恢复 ${restored} 行未写盘进度）`);
  } else {
    toast.success(`已打开 ${session.name}（${session.paras.length} 行）`);
  }
  showFormatGuidance(session, reused ? {} : parsed);
  return session;
}

/** 使用当前最新离线格式规则重新解析活动文档（迁移源句匹配的本地译文/批注，并重置旧下标撤销栈与在途机翻） */
export async function reparseActiveDocumentWithRules(doc = documentsStore.active, { selectedRule } = {}) {
  if (!doc || typeof doc.rawText !== 'string') return false;
  if (doc.recordKey || doc.codecMeta || unsupportedNamedScript(doc.name, doc)) {
    toast.info('记录包与内置台本格式不使用文本离线格式规则重解析');
    return false;
  }
  try {
    const mtMod = await import('../state/mt.svelte.js');
    await mtMod.abortAndFlushMtForDoc(doc.id);
  } catch (e) { /* 忽略机翻清理异常 */ }

  const revBefore = doc.editRevision || 0;
  const structBefore = doc.structureRevision || 0;
  const parsedText = doc.rawText;
  let parsed = selectedRule
    ? parseScriptText(parsedText, [], { selectedOfflineRule: selectedRule })
    : await parseWithFormatGuidance(parsedText, await loadProjectOfflineRules(), doc.name);
  if (parsed.selectedRuleRejected) {
    toast.warning('规则未通过全文校验，已保留当前预览。请在格式向导中检查规则。');
    return false;
  }
  let writebackDisabled = !!parsed.writebackDisabled;
  if (Array.isArray(parsed.ambiguousCandidates) && parsed.ambiguousCandidates.length > 1) {
    const resolved = await resolveAmbiguousOfflineFormat(doc.name, doc.rawText, parsed.ambiguousCandidates);
    if (resolved.cancelled) return false;
    parsed = resolved.parsed;
    writebackDisabled = !!resolved.writebackDisabled;
  }
  if (unsupportedNamedScript(doc.name, parsed)) {
    writebackDisabled = true;
  }

  // 先为新解析的磁盘段落固定磁盘基线，再做三路迁移（绝不把未写盘的本地译文当成磁盘基线）
  seedParagraphBaselines(parsed.paras);

  const bySpeakerContent = new Map();
  const byContent = new Map();
  const seenSpkOld = new Map();
  const seenOld = new Map();
  const oldRows = [];
  for (let i = 0; i < (doc.paras || []).length; i += 1) {
    const oldP = doc.paras[i];
    if (!oldP) continue;
    const contentKey = String(oldP.content || oldP.orig || '');
    const spkKey = `${String(oldP.name || '')}\0${contentKey}`;
    const spkOcc = seenSpkOld.get(spkKey) || 0;
    seenSpkOld.set(spkKey, spkOcc + 1);
    const occ = seenOld.get(contentKey) || 0;
    seenOld.set(contentKey, occ + 1);

    const hasBaseTrans = typeof oldP.baseTrans === 'string';
    const oldBaseTrans = hasBaseTrans ? oldP.baseTrans : '';
    const oldTransRaw = String(oldP.translation || '');
    const oldTransVal = transValue(oldP);
    const hasTransEdit = hasBaseTrans
      ? oldTransRaw !== oldBaseTrans
      : (oldTransVal.trim() !== '' && oldTransVal !== oldP.content);

    const hasBaseName = typeof oldP.baseNameTr === 'string';
    const oldBaseName = hasBaseName ? oldP.baseNameTr : String(oldP.name || '');
    const hasNameEdit = oldP.hasNameSlot !== false && String(oldP.nameTr || '') !== oldBaseName;
    const hasPr = !!(oldP.pr && (
      oldP.pr.status !== 'pending'
      || oldP.pr.annotations?.length
      || oldP.pr.ignoredQa?.length
      || oldP.pr.pinned
    ));

    const item = { oldP, spkOcc, occ, hasBaseTrans, oldBaseTrans, oldTransRaw, hasTransEdit, hasBaseName, oldBaseName, hasNameEdit, hasPr, matched: false };
    oldRows.push(item);
    if (!bySpeakerContent.has(spkKey)) bySpeakerContent.set(spkKey, []);
    bySpeakerContent.get(spkKey).push(item);
    if (!byContent.has(contentKey)) byContent.set(contentKey, []);
    byContent.get(contentKey).push(item);
  }

  let migrated = 0;
  const seenSpkNew = new Map();
  const seenNew = new Map();
  const staged = [];
  for (const nextP of parsed.paras || []) {
    if (!nextP) continue;
    const contentKey = String(nextP.content || nextP.orig || '');
    const spkKey = `${String(nextP.name || '')}\0${contentKey}`;
    const spkOcc = seenSpkNew.get(spkKey) || 0;
    seenSpkNew.set(spkKey, spkOcc + 1);
    const occ = seenNew.get(contentKey) || 0;
    seenNew.set(contentKey, occ + 1);

    const spkBucket = bySpeakerContent.get(spkKey);
    const contentBucket = byContent.get(contentKey);
    const match = spkBucket?.find((b) => !b.matched && b.spkOcc === spkOcc)
      || (spkBucket?.length === 1 && !spkBucket[0].matched ? spkBucket[0] : null)
      || contentBucket?.find((b) => !b.matched && b.occ === occ)
      || (contentBucket?.length === 1 && !contentBucket[0].matched ? contentBucket[0] : null);
    if (!match) continue;
    match.matched = true;
    staged.push({ nextP, match });
  }

  const unmatchedEdited = oldRows.filter((r) => !r.matched && (r.hasTransEdit || r.hasNameEdit || r.hasPr)).length;
  let conflictingEdited = 0;
  for (const { nextP, match } of staged) {
    const { hasBaseTrans, oldBaseTrans, hasTransEdit, hasNameEdit } = match;
    let rowConflict = false;
    if (hasTransEdit) {
      const diskTrans = String(nextP.translation || '');
      const canMigrate = hasBaseTrans ? (diskTrans === oldBaseTrans || diskTrans === '') : !transValue(nextP).trim();
      if (!canMigrate) rowConflict = true;
    }
    if (hasNameEdit) {
      if (nextP.hasNameSlot === false) {
        rowConflict = true;
      } else {
        const diskName = String(nextP.nameTr || '');
        if (!(diskName === match.oldBaseName || diskName === String(nextP.name || ''))) rowConflict = true;
      }
    }
    if (rowConflict) conflictingEdited += 1;
  }
  if (unmatchedEdited > 0 || conflictingEdited > 0) {
    const parts = [];
    if (unmatchedEdited > 0) parts.push(`${unmatchedEdited} 行无法匹配到新结构`);
    if (conflictingEdited > 0) parts.push(`${conflictingEdited} 行新规则读出的磁盘译文/译名与当前未保存改动冲突`);
    const ok = await confirmDialog({
      title: '部分未保存改动无法自动迁移',
      message: `按新规则重解析「${doc.name}」后，有 ${parts.join('、')}。继续重解析将放弃这些行的未写盘本地改动，是否继续？`,
      confirmLabel: '继续重解析',
      cancelLabel: '取消',
      danger: true,
    });
    if (!ok) return false;
  }

  const liveDoc = documentsStore.getById(doc.id);
  if (!liveDoc || liveDoc !== doc || (liveDoc.editRevision || 0) !== revBefore || (liveDoc.structureRevision || 0) !== structBefore) {
    toast.warning('重解析确认期间文档已发生改动，已取消覆盖');
    return false;
  }

  for (const { nextP, match } of staged) {
    const { oldP, hasBaseTrans, oldBaseTrans, oldTransRaw, hasTransEdit, hasNameEdit, hasPr } = match;
    if (hasTransEdit) {
      const diskTrans = String(nextP.translation || '');
      const canMigrate = hasBaseTrans ? (diskTrans === oldBaseTrans || diskTrans === '') : !transValue(nextP).trim();
      if (canMigrate) {
        if (!oldTransRaw.trim()) {
          nextP.translation = '';
          nextP.src = '';
        } else {
          const inner = transValue(oldP);
          nextP.translation = nextP.brackets && !(inner.startsWith('「') && inner.endsWith('」'))
            ? `「${inner}」`
            : oldTransRaw;
          nextP.src = oldP.src || nextP.src || '';
        }
        if (nextP.translation !== diskTrans) migrated += 1;
      }
    }
    if (hasNameEdit && nextP.hasNameSlot !== false) {
      const diskName = String(nextP.nameTr || '');
      if (diskName === match.oldBaseName || diskName === String(nextP.name || '')) {
        nextP.nameTr = String(oldP.nameTr || '');
        if (nextP.nameTr !== diskName) migrated += 1;
      }
    }
    if (hasPr) {
      nextP.pr = {
        status: oldP.pr.status || 'pending',
        annotations: Array.isArray(oldP.pr.annotations) ? oldP.pr.annotations.map((a) => ({ ...a })) : [],
        ...(Array.isArray(oldP.pr.ignoredQa) && oldP.pr.ignoredQa.length ? { ignoredQa: [...oldP.pr.ignoredQa] } : {}),
        ...(oldP.pr.pinned ? { pinned: true } : {}),
      };
    }
    nextP.done = computeDone(nextP);
  }

  doc.paras = parsed.paras;
  doc.nl = parsed.nl;
  doc.trailingBlank = parsed.trailingBlank;
  doc.offlineRule = parsed.offlineRule || null;
  doc.offlineDocument = parsed.offlineDocument || parsed.paras[0]?.offlineDocument || null;
  Object.assign(doc, { codecMeta: parsed.codecMeta || null, tokenProfile: parsed.tokenProfile || 'default' });
  doc.writebackDisabled = writebackDisabled || !!parsed.writebackDisabled;
  doc.formatGuidance = parsed.formatGuidance || null;
  doc.structureRevision = (doc.structureRevision || 0) + 1;
  doc.undoStack = [];
  doc.redoStack = [];
  doc.selection = null;
  doc.activeRowIndex = 0;
  doc.dirty = migrated > 0;
  documentsStore.bumpRevision(doc.id);
  documentsStore.notifyStructure();
  scheduleDocAutosave(doc);
  showFormatGuidance(doc, parsed);
  toast.success(`已按最新规则重解析「${doc.name}」（共 ${doc.paras.length} 行${migrated > 0 ? `，迁移 ${migrated} 处改动` : ''}）`);
  return true;
}

/** 手动把已持久化的自动保存进度合并到指定已打开文档（恢复横幅 / 显式恢复入口用） */
export async function recoverSavedProgressForDoc(doc = documentsStore.active) {
  if (!doc || !doc.paras?.length) return 0;
  try {
    const saved = await platform.loadProgress(doc);
    if (!saved || !Array.isArray(saved.paras) || !saved.paras.length) return 0;
    const merged = mergeSavedState(doc.paras, saved.paras);
    const changedIndices = [];
    for (let i = 0; i < doc.paras.length; i += 1) {
      const prev = doc.paras[i];
      const next = merged[i];
      if (!prev || !next) continue;
      if (prev.translation !== next.translation || prev.nameTr !== next.nameTr) {
        changedIndices.push(i);
      }
    }
    if (!changedIndices.length) return 0;
    const { bumpRowEditVersion } = await import('../state/mt.svelte.js');
    documentsStore.pushUndo(doc.id, changedIndices);
    for (const i of changedIndices) {
      const target = doc.paras[i];
      const next = merged[i];
      target.translation = next.translation;
      if (target.hasNameSlot !== false) target.nameTr = next.nameTr;
      target.src = next.src || target.src || '';
      target.done = computeDone(target);
      bumpRowEditVersion(doc.id, i);
    }
    documentsStore.bumpRevision(doc.id);
    documentsStore.markDirty(doc.id, true);
    documentsStore.notify();
    scheduleDocAutosave(doc);
    return changedIndices.length;
  } catch (e) {
    return 0;
  }
}

/** 按路径打开桌面脚本（用于文件树、最近文件、Tauri 拖放与恢复横幅） */
export async function openScriptPath(filePath, forcedEncoding = null, resume = null) {
  if (!filePath) return null;
  const myNav = resume?.navToken ?? ++navSeq;
  try {
    const res = await platform.readFile({ path: filePath, encoding: forcedEncoding || undefined });
    const stat = res.stat || (await platform.fileStat(filePath));
    const name = filePath.split(/[\\/]/).pop() || filePath;
    if (!forcedEncoding && /\.json$/i.test(name) && isRecordPackJson(res.content)) {
      return resume ? null : await importRecordPackText(res.content, name);
    }
    return await openScriptFromText({
      name,
      path: filePath,
      rawText: res.content,
      encoding: res.encoding,
      bom: !!res.bom,
      lossy: !!res.lossy,
      fileStat: stat,
      navToken: myNav,
      resume,
    });
  } catch (e) {
    if (!resume) toast.error(e?.message || `读取失败：${filePath}`);
    return null;
  }
}

export function resumeDesktopSession(snapshot, canResume) {
  const navToken = ++navSeq;
  const shouldContinue = () => navToken === navSeq && canResume();
  let expectedActiveId = documentsStore.activeId;
  const canApply = () => shouldContinue() && documentsStore.activeId === expectedActiveId;
  return restoreSessionSnapshot(snapshot, {
    shouldContinue: canApply,
    openProject: (path) => restoreProjectFolder(path, canApply),
    openDocument: async ({ path, activeRowIndex }) => {
      const session = await openScriptPath(path, null, { navToken, row: activeRowIndex, shouldContinue: canApply });
      if (session) expectedActiveId = session.id;
      return session;
    },
    activateDocument: (doc, row) => {
      documentsStore.activate(doc.id);
      if (row >= 0) requestJumpToRow(row, { docId: doc.id, focus: false });
    },
  });
}

/** 打开文件选择器并导入脚本（支持桌面 Tauri 与浏览器单文件） */
export async function pickAndOpenScript() {
  if (platform.isDesktop()) {
    const picked = await platform.openFileDialog([
      { name: '脚本文件', extensions: ['txt', 'ks', 'json', 'rpy'] },
    ]);
    if (!picked) return null;
    if (String(picked.path).toLowerCase().endsWith('.json')) {
      const myNav = ++navSeq;
      const res = await platform.readFile({ path: picked.path });
      const stat = res.stat || (await platform.fileStat(picked.path));
      return openSmartJsonText(
        res.content,
        picked.name || picked.path.split(/[\\/]/).pop(),
        picked.path,
        { encoding: res.encoding, bom: !!res.bom, lossy: !!res.lossy, fileStat: stat, navToken: myNav },
      );
    }
    return openScriptPath(picked.path);
  }

  let browserPicked = null;
  try {
    browserPicked = await platform.pickBrowserFile();
  } catch (e) {
    toast.error(e?.message || '读取脚本失败');
    return null;
  }
  if (browserPicked?.cancelled) return null;
  if (browserPicked && browserPicked.file) {
    const myNav = ++navSeq;
    try {
      const res = await platform.readFile(browserPicked.file);
      return await openScriptFromText({
        name: browserPicked.name,
        rawText: res.content,
        encoding: res.encoding,
        bom: !!res.bom,
        lossy: !!res.lossy,
        browserHandle: browserPicked.handle || null,
        navToken: myNav,
      });
    } catch (e) {
      toast.error(e?.message || '读取脚本失败');
      return null;
    }
  }

  // 降级：浏览器不支持 showOpenFilePicker 时使用隐藏 <input type="file">
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.txt,.ks,.ks.txt,.json,.rpy,text/plain,application/json';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      const myNav = ++navSeq;
      try {
        if (f.name.toLowerCase().endsWith('.json')) {
          const res = await platform.readFile(f);
          resolve(await openSmartJsonText(res.content, f.name, null, {
            encoding: res.encoding,
            bom: !!res.bom,
            lossy: !!res.lossy,
            navToken: myNav,
          }));
          return;
        }
        const res = await platform.readFile(f);
        resolve(
          await openScriptFromText({
            name: f.name,
            rawText: res.content,
            encoding: res.encoding,
            bom: !!res.bom,
            lossy: !!res.lossy,
            navToken: myNav,
          }),
        );
      } catch (e) {
        toast.error(e?.message || '读取脚本失败');
        resolve(null);
      }
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
}

/** 浏览器目录树点击文件条目打开 */
const backgroundProofChanges = new WeakMap();

export function takeBackgroundProofChanges(doc) {
  const changes = backgroundProofChanges.get(doc);
  backgroundProofChanges.delete(doc);
  return changes;
}

export async function openUnopenedDocForCrossFileEdit(fileGroup) {
  if (fileGroup.skipped || fileGroup.writebackDisabled) return null;
  const existing = findOpenProjectDocument(fileGroup, documentsStore.list);
  if (existing) return existing;
  const { path, handle, relPath, projectId } = fileGroup;
  if (!path && !handle) return null;
  try {
    const file = path ? null : await handle.getFile();
    const res = await platform.readFile(path ? { path } : file);
    if (res.lossy || !res.content?.trim() || res.content.includes('\0') || isRecordPackJson(res.content)) return null;
    const stat = path ? res.stat || await platform.fileStat(path) : null;
    return await openScriptFromText({
      name: (relPath || fileGroup.name).split(/[\\/]/).pop(),
      path, relPath, key: projectId ? `browser-dir:${projectId}/${relPath}` : fileGroup.fileKey,
      rawText: res.content, encoding: res.encoding, bom: !!res.bom, browserHandle: handle,
      fileStat: stat, background: true,
    });
  } catch (e) {
    toast.error(e?.message || '读取项目脚本失败');
    return null;
  }
}

export async function openProjectTreeEntry(entry) {
  if (!entry || entry.kind !== 'file') return null;
  if (entry.path) return openScriptPath(entry.path);
  if (entry.handle && typeof entry.handle.getFile === 'function') {
    const myNav = ++navSeq;
    try {
      const f = await entry.handle.getFile();
      const res = await platform.readFile(f);
      const relPath = entry.relPath || entry.name || f.name;
      const key = entry.projectId ? `browser-dir:${entry.projectId}/${relPath}` : relPath;
      return await openScriptFromText({
        name: entry.name || f.name,
        relPath,
        key,
        rawText: res.content,
        encoding: res.encoding,
        bom: !!res.bom,
        lossy: !!res.lossy,
        browserHandle: entry.handle,
        navToken: myNav,
      });
    } catch (e) {
      toast.error(e?.message || '读取目录文件失败');
    }
  }
  return null;
}

/** 智能分流 JSON 文件：记录包 (.galweave.json) vs 社区 JSON 台本（透传读取编码与磁盘指纹元数据） */
export async function openSmartJsonText(rawText, name = 'script.json', path = null, meta = {}) {
  if (isRecordPackJson(rawText)) {
    return importRecordPackText(rawText, name);
  }
  if (detectJsonScript(rawText)) {
    return openScriptFromText({
      name,
      path,
      rawText,
      encoding: meta.encoding || 'utf-8',
      bom: meta.bom !== undefined ? !!meta.bom : String(rawText || '').startsWith('\uFEFF'),
      lossy: !!meta.lossy,
      fileStat: meta.fileStat || null,
      browserHandle: meta.browserHandle || null,
      navToken: meta.navToken,
    });
  }
  return importRecordPackText(rawText, name);
}

/** 处理浏览器拖放的文件列表（自动区分 .galweave.json 记录包、JSON 台本与普通脚本） */
export async function openDroppedFiles(fileList) {
  const files = Array.from(fileList || []);
  for (const f of files) {
    const myNav = ++navSeq;
    const res = await platform.readFile(f);
    if (f.name.toLowerCase().endsWith('.json')) {
      await openSmartJsonText(res.content, f.name, null, {
        encoding: res.encoding,
        bom: !!res.bom,
        lossy: !!res.lossy,
        navToken: myNav,
      });
    } else {
      await openScriptFromText({
        name: f.name,
        rawText: res.content,
        encoding: res.encoding,
        bom: !!res.bom,
        lossy: !!res.lossy,
        navToken: myNav,
      });
    }
  }
}

/** 安全关闭文档会话：先中止该文档的机翻并刷出已完成行的基线/TM/自动保存 */
export async function closeDocumentSession(docOrId) {
  const doc = typeof docOrId === 'string' ? documentsStore.getById(docOrId) : docOrId;
  if (!doc) return null;
  try {
    const mtMod = await import('../state/mt.svelte.js');
    await mtMod.abortAndFlushMtForDoc(doc.id);
  } catch (e) { /* 忽略机翻清理异常 */ }
  await flushDocAutosave(doc);
  try {
    const proofMod = await import('../state/proof.svelte.js');
    proofMod.settleAllInputs(doc);
    await proofMod.flushProofSave(doc);
  } catch (e) { /* 忽略校对刷新异常 */ }
  return documentsStore.close(doc.id);
}

/** 手动指定编码重新解码当前桌面文档（按会话请求号与编辑修订防过期覆写） */
export async function redecodeActiveDocument(newEncoding) {
  const doc = documentsStore.active;
  if (!doc) return false;
  if (!platform.isDesktop() || !doc.path) {
    toast.warning('仅桌面版打开的磁盘文件支持按指定编码重新解码。');
    return false;
  }
  const targetId = doc.id;
  const targetPath = doc.path;
  const revBeforeConfirm = doc.editRevision || 0;

  if (doc.dirty) {
    const ok = await confirmDialog({
      title: '重新解码当前脚本',
      message: `当前文档「${doc.name}」有未保存改动。按 ${newEncoding} 重新解码将重新解析原文结构，确定继续吗？`,
      confirmLabel: '重新解码',
      cancelLabel: '取消',
      danger: true,
    });
    if (!ok) return false;
  }

  const reqSeq = (redecodeSeqs.get(targetId) || 0) + 1;
  redecodeSeqs.set(targetId, reqSeq);
  const revAtRead = doc.editRevision || 0;

  try {
    const res = await platform.readFile({ path: targetPath, encoding: newEncoding });
    const offlineRules = await loadProjectOfflineRules();
    let parsed = await parseWithFormatGuidance(res.content, offlineRules, doc.name);
    let writebackDisabled = false;
    if (Array.isArray(parsed.ambiguousCandidates) && parsed.ambiguousCandidates.length > 1) {
      const resolved = await resolveAmbiguousOfflineFormat(doc.name, res.content, parsed.ambiguousCandidates);
      if (resolved.cancelled) return false;
      parsed = resolved.parsed;
      writebackDisabled = !!resolved.writebackDisabled;
    }
    const stat = res.stat || (await platform.fileStat(targetPath));

    // 提交前复核：会话仍存在、请求未过期、读取期间用户未产生更新的编辑
    const latest = documentsStore.getById(targetId);
    if (!latest || latest !== doc || redecodeSeqs.get(targetId) !== reqSeq) return false;
    if ((latest.editRevision || 0) !== revAtRead || (revAtRead !== revBeforeConfirm && latest.dirty)) {
      toast.warning(`「${latest.name}」在重新解码期间已有新编辑，已取消本次覆盖。`);
      return false;
    }

    seedParagraphBaselines(parsed.paras);
    doc.rawText = res.content;
    doc.paras = parsed.paras;
    doc.nl = parsed.nl;
    doc.trailingBlank = parsed.trailingBlank;
    doc.sourceEncoding = normalizeEncoding(res.encoding || newEncoding);
    doc.sourceBom = !!res.bom;
    doc.sourceLossy = !!res.lossy;
    doc.writeEncoding = effectiveSourceEncoding(doc.sourceEncoding, doc.sourceBom);
    doc.offlineRule = parsed.offlineRule || null;
    doc.offlineDocument = parsed.offlineDocument || parsed.paras[0]?.offlineDocument || null;
    Object.assign(doc, { codecMeta: parsed.codecMeta || null, tokenProfile: parsed.tokenProfile || 'default' });
    const unsupportedScript = unsupportedNamedScript(doc.name, parsed);
    doc.writebackDisabled = writebackDisabled || !!parsed.writebackDisabled || unsupportedScript;
    doc.formatGuidance = parsed.formatGuidance || null;
    showFormatGuidance(doc, parsed);
    doc.structureRevision = (doc.structureRevision || 0) + 1;
    doc.fileStat = stat;
    doc.undoStack = [];
    doc.redoStack = [];
    doc.activeRowIndex = 0;
    doc.selection = null;
    documentsStore.bumpRevision(doc.id);
    documentsStore.markDirty(doc.id, false);
    documentsStore.notifyStructure();
    toast.success(`已按 ${doc.sourceEncoding.toUpperCase()} 重新解码 ${doc.name}`);
    return true;
  } catch (e) {
    toast.error(e?.message || '重新解码失败');
    return false;
  }
}

async function runPostSaveHooks(doc, savedRevision) {
  if ((doc.editRevision || 0) === savedRevision) {
    documentsStore.markDirty(doc.id, false);
  }
  void harvestTmFromDoc(doc).catch(() => {});
  import('../state/history.svelte.js').then((m) => m.captureDocSnapshot(doc, 'save')).catch(() => {});
  import('../state/stats.svelte.js').then((m) => m.recordDocProgressToday(doc)).catch(() => {});
}

/** 保存当前文档（串行化 + 修订号校验 + FNV-1a 原子冲突守卫 + 浏览器编码守卫） */
export async function saveActiveDocument(doc = documentsStore.active) {
  if (!doc) return false;
  return enqueueKey(saveQueues, doc.id, () => saveDocumentCore(doc));
}

async function saveDocumentCore(doc) {
  if (!doc) return false;
  if (doc.recordKey) {
    return exportActiveRecordPack(doc);
  }
  if (doc.writebackDisabled) {
    toast.warning('当前文档已禁用原地写回，请使用导出功能另存。');
    return false;
  }

  // 在序列化前锁定当前修订号与本批次字段快照：保存期间如有新编辑，写完绝不误清脏态或推进未写出内容为磁盘基准
  const savedRevision = doc.editRevision || 0;
  const savedFieldSnapshot = (doc.paras || []).map((p) => ({
    translation: doc.codecMeta?.kind === 'renpy' ? renpyTargetValue(p) : p?.translation || '',
    nameTr: p?.nameTr || '',
  }));
  let content;
  try {
    content = serializeDocument(doc);
  } catch (e) {
    toast.error(`生成导出内容失败：${e?.message || e}`);
    return false;
  }

  await flushDocAutosave(doc);
  try {
    const proofMod = await import('../state/proof.svelte.js');
    proofMod.settleAllInputs(doc);
    await proofMod.flushProofSave(doc);
  } catch (e) { /* 校对数据刷新失败不阻断保存 */ }

  // 桌面版：外部修改检测 + 有损解码门禁 + Rust 写前期望散列复核 + 原编码原子写出
  if (platform.isDesktop() && doc.path) {
    const currentStat = await platform.fileStat(doc.path);
    const check = compareStat(doc.fileStat, currentStat);
    let targetPath = doc.path;
    let forceOverwrite = false;

    const resolveConflictChoice = async (verdict, reason) => {
      const pick = await choiceDialog({
        title: '原文件已被外部修改',
        message: conflictMessage(doc.name, verdict, reason),
        choices: conflictChoices(), // SAVE_AS 永远排第一并获默认焦点
      });
      if (!pick || pick === CONFLICT_ACTIONS.CANCEL) return 'cancel';
      if (pick === CONFLICT_ACTIONS.SAVE_AS) {
        const saved = await platform.saveFileDialog(doc.name);
        if (!saved) return 'cancel';
        targetPath = saved.path;
        return 'save_as';
      }
      forceOverwrite = true;
      return 'overwrite';
    };

    if (check.changed) {
      const decision = await resolveConflictChoice(check.verdict, check.reason);
      if (decision === 'cancel') return false;
    }

    if (doc.sourceLossy && targetPath === doc.path) {
      const lossyPick = await choiceDialog({
        title: '原文件解码存在乱码替换字符',
        message: `「${doc.name}」在读入时存在无法解码的字节（已替换为 ），直接覆盖原文件会永久固化乱码。\n\n建议另存为副本，或先通过底栏编码弹窗按正确编码重新解码。`,
        choices: [
          { id: 'save_as', label: '另存为副本（推荐）', hint: '保留原磁盘文件不变，将当前内容存至新路径' },
          { id: 'overwrite', label: '仍覆盖原文件（高风险）', hint: '可能永久丢失原始乱码位置字符', danger: true },
          { id: 'cancel', label: '取消保存', hint: '返回继续处理编码' },
        ],
      });
      if (!lossyPick || lossyPick === 'cancel') return false;
      if (lossyPick === 'save_as') {
        const saved = await platform.saveFileDialog(doc.name);
        if (!saved) return false;
        targetPath = saved.path;
      }
    }

    const writeEnc = normalizeEncoding(doc.writeEncoding || suggestWriteEncoding(doc.sourceEncoding));
    const attemptWrite = async (encName, allowLossy, allowConflictRetry = true) => {
      const writeOpts = {
        encoding: encName,
        allowLossy,
      };
      if (targetPath === doc.path && !forceOverwrite && doc.fileStat?.exists && doc.fileStat?.hash) {
        writeOpts.expectedHash = doc.fileStat.hash;
        if (typeof doc.fileStat.size === 'number') writeOpts.expectedSize = doc.fileStat.size;
      }
      try {
        const res = await platform.writeFile(targetPath, content, doc.name, writeOpts);
        doc.writeEncoding = encName;
        documentsStore.notifyMeta();
        if (targetPath === doc.path) {
          doc.rawText = content;
          if (doc.offlineRule) {
            try {
              const refreshed = parseFormatAny(content, doc.offlineRule);
              if (refreshed && !refreshed.errors?.length && refreshed.records.length === (doc.paras || []).length) {
                doc.offlineDocument = refreshed;
                if (doc.paras?.[0]) doc.paras[0].offlineDocument = refreshed;
              }
            } catch (e) { /* 保留原离线文档引用 */ }
          }
          for (let i = 0; i < (doc.paras || []).length; i += 1) {
            const p = doc.paras[i];
            const snap = savedFieldSnapshot[i];
            if (p && snap) {
              p.baseTrans = snap.translation;
              p.baseNameTr = snap.nameTr;
            }
          }
          if (!allowLossy) doc.sourceLossy = false;
          doc.fileStat = res?.stat || (await platform.fileStat(doc.path));
          await flushDocAutosave(doc);
          await runPostSaveHooks(doc, savedRevision);
        }
        const desc = describeWriteResult(res, targetPath);
        if (desc.warning) toast.warning(desc.text);
        else toast.success(desc.text);
        return true;
      } catch (err) {
        const msg = String(err?.message || err);
        if (allowConflictRetry && msg.includes('EXTERNAL_CONFLICT')) {
          const decision = await resolveConflictChoice('changed', '写入提交前检测到磁盘文件已被外部修改。');
          if (decision === 'cancel') return false;
          return attemptWrite(encName, allowLossy, false);
        }
        throw err;
      }
    };

    try {
      return await attemptWrite(writeEnc, false);
    } catch (err) {
      const msg = String(err?.message || err);
      if (msg.includes('无法表示')) {
        const pick = await choiceDialog({
          title: `目标编码 ${writeEnc.toUpperCase()} 无法表示部分中文字符`,
          message: `${msg}\n\n为防止静默替换为乱码实体，请选择处理方式：`,
          choices: [
            { id: 'utf8', label: '改用 UTF-8 保存（推荐）', hint: '完整保留全部中文，不丢失字符' },
            { id: 'lossy', label: `仍按 ${writeEnc.toUpperCase()} 强制写入`, hint: '无法表示的字符会被替换', danger: true },
            { id: 'cancel', label: '取消保存', hint: '原文件保持不变' },
          ],
        });
        if (pick === 'utf8') return attemptWrite('utf-8', false);
        if (pick === 'lossy') return attemptWrite(writeEnc, true);
        return false;
      }
      toast.error(msg);
      return false;
    }
  }

  // 浏览器版 / 演示文档：绝不使用全局句柄回退，且非 UTF-8 或有损解码禁止原地覆写
  try {
    const srcEnc = normalizeEncoding(doc.sourceEncoding || 'utf-8');
    const effectiveWriteEnc = normalizeEncoding(doc.writeEncoding || effectiveSourceEncoding(srcEnc, doc.sourceBom));
    const wantBom = effectiveWriteEnc === 'utf-8-bom';
    const hasOwnHandle = !!(doc.browserHandle && typeof doc.browserHandle.createWritable === 'function');
    const canWriteInPlace = hasOwnHandle && srcEnc === 'utf-8' && !doc.sourceLossy;

    if (hasOwnHandle && !canWriteInPlace) {
      const reason = doc.sourceLossy
        ? '该文件在浏览器端解码存在替换字符（有损），直接写回会永久固化乱码。'
        : `该文件原编码为 ${srcEnc.toUpperCase()}，浏览器端仅支持 UTF-8 写出，原地写回会静默改变文件编码。`;
      const pick = await choiceDialog({
        title: '已阻止浏览器端原地写回',
        message: `${reason}\n\n建议另存为 UTF-8 副本，或在桌面版中按原编码安全保存。`,
        choices: [
          { id: 'save_as', label: '另存为 UTF-8 副本（推荐）', hint: '不改动原文件，输出完整 UTF-8 文本' },
          { id: 'cancel', label: '取消保存', hint: '原文件保持不变' },
        ],
      });
      if (pick !== 'save_as') return false;
      const r = await platform.writeBrowserFile(content, doc.name, { bom: wantBom });
      if (r?.cancelled) return false;
      await runPostSaveHooks(doc, savedRevision);
      toast.success(`已导出 UTF-8 副本：${doc.name}`);
      return true;
    }

    const r = await platform.writeBrowserFile(content, doc.name, {
      handle: canWriteInPlace ? doc.browserHandle : null,
      bom: wantBom,
    });
    if (r?.cancelled) return false;
    if (canWriteInPlace && r?.saved) {
      doc.rawText = content;
      if (doc.offlineRule) {
        try {
          const refreshed = parseFormatAny(content, doc.offlineRule);
          if (refreshed && !refreshed.errors?.length && refreshed.records.length === (doc.paras || []).length) {
            doc.offlineDocument = refreshed;
            if (doc.paras?.[0]) doc.paras[0].offlineDocument = refreshed;
          }
        } catch (e) { /* 保留原离线文档引用 */ }
      }
      for (let i = 0; i < (doc.paras || []).length; i += 1) {
        const p = doc.paras[i];
        const snap = savedFieldSnapshot[i];
        if (p && snap) {
          p.baseTrans = snap.translation;
          p.baseNameTr = snap.nameTr;
        }
      }
      await flushDocAutosave(doc);
    }
    await runPostSaveHooks(doc, savedRevision);
    toast.success(r?.saved ? `已写回原文件：${doc.name}` : `已导出译文文件：${doc.name}`);
    return true;
  } catch (e) {
    toast.error(e?.message || '保存失败');
    return false;
  }
}

export async function saveAllDirtyDocuments() {
  const dirtyDocs = documentsStore.list.filter((d) => d.dirty);
  if (!dirtyDocs.length) {
    toast.info('当前没有未保存的文档');
    return true;
  }
  let okCount = 0;
  for (const d of dirtyDocs) {
    if (await saveActiveDocument(d)) okCount++;
  }
  if (okCount === dirtyDocs.length) {
    toast.success(`已全部保存（${okCount} 份文档）`);
  }
  return okCount === dirtyDocs.length;
}

/** 导出 5 种格式之一（original / bilingual / target / csv / markdown） */
export async function exportActiveDocument(format = 'original') {
  const doc = documentsStore.active;
  if (!doc) return false;
  try {
    const content =
      format === 'original'
        ? serializeDocument(doc, { exportCopy: true })
        : buildExportText(format, doc.paras, { nl: doc.nl || '\n', filename: doc.name });
    const suggested = format === 'original' && doc.writebackDisabled
      ? (() => {
        const base = suggestExportName(doc.name, format);
        const dot = base.lastIndexOf('.');
        return dot > 0 ? `${base.slice(0, dot)}.export${base.slice(dot)}` : `${base}.export`;
      })()
      : suggestExportName(doc.name, format);
    const effectiveWriteEnc = normalizeEncoding(doc.writeEncoding || effectiveSourceEncoding(doc.sourceEncoding, doc.sourceBom));
    const exportOpts = format === 'original'
      ? {
        encoding: effectiveWriteEnc,
        forbidHandle: doc.browserHandle || null,
        forceDownload: !platform.isDesktop() && !doc.browserHandle,
      }
      : undefined;
    if (platform.isDesktop() && format === 'original' && doc.path) {
      const picked = await platform.saveFileDialog(suggested);
      if (!picked) return false;
      if (normalizePath(picked.path).toLowerCase() === normalizePath(doc.path).toLowerCase()) {
        toast.warning('导出副本不能直接覆盖当前原文件，请另选文件名或使用 Ctrl+S 保存');
        return false;
      }
      await platform.writeTextFile(picked.path, content, exportOpts);
      toast.success(`已导出「${exportFormatLabel(format)}」：${picked.name || suggested}`);
      return true;
    }
    const res = await platform.downloadTextWithDialog(content, suggested, undefined, exportOpts);
    if (res?.cancelled) return false;
    toast.success(`已导出「${exportFormatLabel(format)}」：${suggested}`);
    return true;
  } catch (e) {
    toast.error(`导出失败：${e?.message || e}`);
    return false;
  }
}

async function findBatchTarget(dir, outName, occupied) {
  const dot = outName.lastIndexOf('.');
  const hasExtension = dot > outName.lastIndexOf('/') + 1;
  const stem = hasExtension ? outName.slice(0, dot) : outName;
  const ext = hasExtension ? outName.slice(dot) : '';
  for (let attempt = 0; ; attempt++) {
    const suffix = attempt === 0 ? '' : attempt === 1 ? '.export' : `.export_${attempt}`;
    const name = `${stem}${suffix}${ext}`;
    const path = dir + name;
    const key = normalizePath(path).toLowerCase();
    if (occupied.has(key)) continue;
    const meta = await platform.fileMeta(path);
    if (meta?.exists === true) continue;
    if (meta?.exists !== false) throw new Error(`无法确认目标文件状态：${name}`);
    occupied.add(key);
    return { path, name };
  }
}

export async function batchExportOpenDocuments(format = 'bilingual', { preserveHierarchy = false } = {}) {
  if (batchExportRunning) return null;
  const docs = documentsStore.list;
  if (!docs.length) {
    toast.info('当前没有已打开的文档');
    return null;
  }

  batchExportRunning = true;
  try {
    const root = getActiveProjectRoot();
    const scopedDocs = preserveHierarchy ? docs.map((doc) => ({
      ...doc,
      relPath: doc.relPath || (isPathInsideDir(doc.path, root) ? relativeProjectPath(doc.path, root) : ''),
    })) : docs;
    const report = await writeBatchExports(scopedDocs, { format, preserveHierarchy, sources: docs });
    if (!report) return null;
    const { exported, failed, dirPath } = report;
    const skipped = report.skipped.length;
    if (skipped === docs.length) {
      toast.warning(`已跳过 ${skipped} 份 · ${[...new Set(report.skipped.map(({ reason }) => reason))].join('；')}`);
      return { written: 0, skipped };
    }
    const written = exported.length;
    const combined = report.format !== 'original';
    const action = dirPath ? '导出' : combined ? '合并导出' : '逐份导出原格式';
    const message = `已${action} ${written} 份${skipped ? ` · 跳过 ${skipped} 份` : ''}`;
    if (failed.length) toast.warning(`${message} · 写入失败 ${failed.length} 份 · ${failed[0].relPath}（${failed[0].reason}）`);
    else toast.success(message);
    return dirPath ? { written, skipped, dirPath } : { written, skipped, combined };
  } catch (error) {
    toast.error(`批量导出失败：${error?.message || error}`);
    return null;
  } finally {
    batchExportRunning = false;
  }
}

async function readChecklistExportDoc(record, offlineRules) {
  const source = record.path ? { path: record.path } : await (record.handle || record.entry?.handle).getFile();
  const { content, encoding, bom, lossy } = await platform.readFile(source);
  if (!content?.trim() || content.includes('\0') || isRecordPackJson(content)) {
    return { paras: [], parseError: '源文件已变更或不是可导出的台本' };
  }
  const parsed = parseScriptText(content, offlineRules, { fileName: record.relPath });
  const parseConf = getParseConf();
  if (parsed.ambiguousCandidates?.length) return { paras: [], parseError: '命中多份格式档案，请打开脚本选择格式' };
  if (unsupportedNamedScript(record.relPath, parsed)) {
    return { paras: [], parseError: '未匹配受支持的台本结构' };
  }
  const progress = await platform.readProgressReadOnly(record.path || record.key);
  return {
    ...parsed,
    rawText: content,
    parseConf,
    paras: progress ? mergeSavedState(parsed.paras, progress.data.paras) : parsed.paras,
    writeEncoding: effectiveSourceEncoding(encoding, bom),
    sourceLossy: !!lossy,
  };
}

export async function batchExportChecklistItems(records, { format = 'original', preserveHierarchy = true } = {}) {
  if (batchExportRunning) return null;
  batchExportRunning = true;
  const report = { dirPath: null, format: normalizeExportFormat(format), exported: [], skipped: [], failed: [] };
  try {
    const offlineRules = await loadProjectOfflineRules();
    const docs = [];
    for (const [id, record] of records.entries()) {
      const { relPath } = record;
      const findOpen = () => documentsStore.getById(record.tabKey)
        || (record.entry && findOpenProjectDocument(record.entry, documentsStore.list));
      try {
        const source = findOpen() || await readChecklistExportDoc(record, offlineRules);
        const doc = findOpen() || source;
        const canCopy = format === 'original' && doc.codecMeta && canExportOriginalCopy(doc, { batch: true });
        const reason = doc.parseError || (!doc.paras?.length && !canCopy ? '未识别到可翻译段落' : '');
        if (reason) report.skipped.push({ relPath, reason });
        else docs.push({ ...doc, id, name: doc.name || record.name, relPath });
      } catch (error) {
        report.failed.push({ relPath, reason: error?.message || String(error) });
      }
    }
    return await writeBatchExports(docs, { format, preserveHierarchy, sources: records, report });
  } finally {
    batchExportRunning = false;
  }
}

async function writeBatchExports(docs, { format, preserveHierarchy, sources, report }) {
  const plan = buildBatchExportPlan(docs, {
    format, preserveHierarchy, serializeOriginal: (doc) => serializeDocument(doc, { exportCopy: true }),
  });
  report ??= { dirPath: null, format: plan.format, exported: [], skipped: [], failed: [] };
  const docsById = new Map(docs.map((doc) => [doc.id, doc]));
  const items = [];
  for (const item of plan.items) {
    const doc = docsById.get(item.docId);
    const relPath = doc.relPath || doc.name;
    if (item.skipped) report.skipped.push({ relPath, reason: item.skipReason });
    else items.push({ ...item, relPath, doc });
  }
  if (!platform.isDesktop()) {
    await downloadBatchExports(items, report);
    return report;
  }
  if (!items.length) return report;

  report.dirPath = await platform.pickDirDialog();
  if (!report.dirPath) return null;
  const dir = normalizePath(report.dirPath).replace(/\/$/, '') + '/';
  const originals = new Set([...sources, ...documentsStore.list, ...projectState.entries]
    .filter((source) => source.path).map((source) => normalizePath(source.path).toLowerCase()));
  // Reserve the other planned names so a collision fallback cannot take one.
  const occupied = new Set([...originals, ...items.map(({ outName }) => (dir + outName).toLowerCase())]);
  for (const { relPath, outName, doc, text } of items) {
    const preferred = (dir + outName).toLowerCase();
    if (!originals.has(preferred)) occupied.delete(preferred);
    const encoding = plan.format === 'original'
      ? normalizeEncoding(doc.writeEncoding || effectiveSourceEncoding(doc.sourceEncoding, doc.sourceBom))
      : 'utf-8';
    try {
      const outRelPath = await writeBatchItem(dir, outName, text, encoding, occupied);
      report.exported.push({ relPath, outRelPath });
    } catch (error) {
      report.failed.push({ relPath, reason: error?.message || String(error) });
    }
  }
  return report;
}

async function writeBatchItem(dir, outName, text, encoding, occupied) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const target = await findBatchTarget(dir, outName, occupied);
    try {
      const result = await platform.writeFile(target.path, text, target.name, { encoding, noBackup: true, createNew: true });
      if (result === false || result?.atomic === false) throw new Error('写入未完成');
      return target.name;
    } catch (error) {
      if (!String(error?.message || error).includes('ALREADY_EXISTS')) throw error;
    }
  }
  throw new Error('同名冲突重试次数超限');
}

async function downloadBatchExports(items, report) {
  if (report.format !== 'original') {
    report.browserNote = '浏览器将当前范围合并为一个下载文件。';
    if (!items.length) return;
    const outRelPath = suggestExportName('galweave-batch.txt', report.format);
    try {
      const sections = items.map((item) => ({ ...item, name: item.outRelPath ? item.relPath : item.name }));
      const text = buildCombinedExportText(sections, { format: report.format, nl: report.format === 'csv' ? '\r\n' : '\n' });
      await platform.downloadText(text, outRelPath);
      report.exported.push(...items.map(({ relPath }) => ({ relPath, outRelPath })));
    } catch (error) {
      report.failed.push(...items.map(({ relPath }) => ({ relPath, reason: error?.message || String(error) })));
    }
    return;
  }

  report.browserNote = '浏览器逐份发起 UTF-8 下载，同名脚本会加上目录前缀。';
  const counts = new Map();
  for (const { outName } of items) {
    const name = outName.split('/').at(-1).toLowerCase();
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const usedNames = new Set();
  for (const { relPath, outName, text } of items) {
    const basename = outName.split('/').at(-1);
    const name = counts.get(basename.toLowerCase()) > 1 ? outName.replaceAll('/', '__') : basename;
    const outRelPath = safeBatchFileName(name, report.format, usedNames);
    try {
      await platform.downloadText(text, outRelPath);
      report.exported.push({ relPath, outRelPath });
    } catch (error) {
      report.failed.push({ relPath, reason: error?.message || String(error) });
    }
  }
}

/** 导出当前文档为跨设备白名单记录包 (.galweave.json)，携带术语/TM/基线/历史/改动记录 */
export async function exportActiveRecordPack(doc = documentsStore.active) {
  if (!doc) return false;
  try {
    const ns = platform.namespaceFor(doc);
    const savedRevision = doc.editRevision || 0;
    const docKey = ns.mode === 'record' ? ns.portableKey : (doc.path || ns.stateKey || doc.name || '');

    const glossary = await readGlossaryByNamespace({
      projectDir: ns.projectDir,
      portableKey: ns.portableKey,
    }).catch(() => ({ names: {}, terms: {}, personas: {} }));

    const tm = await getTmDataForDoc(doc).catch(() => null);
    const baseline = await loadBaseline(docKey, doc.paras?.length || 0).catch(() => null);

    let history = [];
    try {
      const entries = await listSnapshots(docKey, doc.name);
      const loaded = await Promise.all(
        entries.slice(0, 20).map((e) => readSnapshot(docKey, doc.name, e.id).catch(() => null)),
      );
      history = loaded.filter(Boolean);
    } catch (e) { /* 历史读取失败不阻断导出 */ }

    let changes = [];
    try {
      const proofMod = await import('../state/proof.svelte.js');
      changes = proofMod.getChangesForDoc(doc.id);
    } catch (e) { /* 忽略 */ }

    const pack = createRecordPack({
      document: {
        name: doc.name,
        rawText: doc.rawText,
        encoding: doc.sourceEncoding,
        canonical: doc.canonicalDoc,
        parseConf: doc.parseConf || getParseConf(),
        offlineRule: doc.offlineRule,
        paras: doc.paras,
      },
      glossary,
      tm,
      baseline,
      history,
      changes,
      editor: { index: doc.activeRowIndex || 0 },
    });
    const base = doc.name.replace(/\.[^.]+$/, '') || 'galweave';
    const suggested = `${base}.galweave.json`;
    const res = await platform.downloadTextWithDialog(JSON.stringify(pack, null, 2), suggested);
    if (res?.cancelled) return false;
    if (doc.recordKey && (doc.editRevision || 0) === savedRevision) {
      documentsStore.markDirty(doc.id, false);
    }
    toast.success(`已导出跨设备记录包：${suggested}`);
    return true;
  } catch (e) {
    toast.error(`导出记录包失败：${e?.message || e}`);
    return false;
  }
}

/** 校验并导入跨设备记录包（独立隔离命名空间，落盘可携带资料，不覆写现有项目） */
export async function importRecordPackText(rawJson, displayName = 'record-pack.galweave.json') {
  const myNav = ++navSeq;
  try {
    const { pack, parsed } = readRecordPack(rawJson);
    const ok = await confirmDialog({
      title: '导入跨设备记录包',
      message: `文件：${pack.document.name}（来源 ${displayName}）\n共 ${parsed.paras.length} 行段落，将作为独立标签在隔离空间打开，不会覆盖你当前的任何项目或全局术语表。`,
      confirmLabel: '确认导入',
      cancelLabel: '取消',
    });
    if (!ok) return null;

    const uid =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
    const recordKey = `record:${uid}`;

    // 把白名单可携带资料落盘到独立隔离命名空间 record:<uuid>
    try {
      await writeGlossaryByNamespace({ portableKey: recordKey }, pack.glossary);
    } catch (e) { /* 忽略 */ }
    try {
      await saveTm(recordKey, pack.tm);
    } catch (e) { /* 忽略 */ }
    try {
      if (pack.baseline) await saveBaseline(recordKey, pack.baseline);
    } catch (e) { /* 忽略 */ }
    try {
      for (const snap of (pack.history || []).slice().reverse()) {
        await writeSnapshot(recordKey, pack.document.name, snap);
      }
    } catch (e) { /* 忽略 */ }

    const prevActiveId = documentsStore.activeId;
    const { session } = documentsStore.open({
      name: pack.document.name,
      path: null,
      rawText: pack.document.rawText,
      paras: parsed.paras,
      nl: parsed.nl,
      trailingBlank: parsed.trailingBlank,
      sourceEncoding: pack.document.encoding || 'utf-8',
      writeEncoding: 'utf-8',
      canonicalDoc: !!pack.document.canonical,
      parseConf: pack.document.parseConf,
      offlineRule: pack.document.offlineRule || null,
      offlineDocument: parsed.paras[0]?.offlineDocument || null,
      ...codecFields(parsed),
      writebackDisabled: !!parsed.writebackDisabled,
      recordKey,
      dirty: true,
      activeRowIndex: pack.editor?.index || 0,
    });

    if (pack.changes?.length) {
      try {
        const proofMod = await import('../state/proof.svelte.js');
        proofMod.seedChangesForDoc(session, pack.changes);
      } catch (e) { /* 忽略 */ }
    }

    if (myNav < navSeq && prevActiveId && prevActiveId !== session.id && documentsStore.getById(prevActiveId)) {
      documentsStore.activate(prevActiveId);
    }

    toast.success(`已导入记录包：${session.name}（独立隔离标签）`);
    return session;
  } catch (e) {
    toast.error(e?.message || '导入记录包失败');
    return null;
  }
}

/** 将记录包会话的译文与批注差异安全合并到指定的已打开原稿会话（支持单步 Ctrl+Z 撤销） */
export async function mergeRecordPackDocIntoTarget(recordDoc = documentsStore.active, targetDocId = '') {
  if (!recordDoc || !recordDoc.recordKey) {
    toast.info('当前文档不是跨设备记录包');
    return false;
  }
  const candidates = documentsStore.list.filter((d) => d && !d.recordKey && d.id !== recordDoc.id);
  if (!candidates.length) {
    toast.info('请先打开要接收合并的原项目脚本');
    return false;
  }

  let targetDoc = targetDocId ? documentsStore.getById(targetDocId) : null;
  if (!targetDoc) {
    if (candidates.length === 1) {
      targetDoc = candidates[0];
    } else {
      const sorted = candidates.slice().sort((a, b) => Number(b.name === recordDoc.name) - Number(a.name === recordDoc.name));
      const picked = await choiceDialog({
        title: '选择接收合并的目标脚本',
        message: `将记录包「${recordDoc.name}」的译文与批注合并到哪份已打开原稿？`,
        choices: [
          ...sorted.map((d) => ({ id: d.id, label: d.name, hint: d.path || `${d.paras?.length || 0} 行` })),
          { id: '__cancel__', label: '取消' },
        ],
      });
      if (!picked || picked === '__cancel__') return false;
      targetDoc = documentsStore.getById(picked);
    }
  }
  if (!targetDoc || targetDoc.recordKey) return false;
  try {
    const targetNamespace = await platform.resolveProjectNamespace(targetDoc);
    const packNamespace = platform.namespaceFor(recordDoc);
    const [packGlossary, currentGlossary, workbench] = await Promise.all([
      readGlossaryByNamespace(packNamespace),
      readGlossaryByNamespace(targetNamespace),
      import('../state/workbench.svelte.js'),
    ]);
    if (documentsStore.getById(targetDoc.id) !== targetDoc || documentsStore.getById(recordDoc.id) !== recordDoc) return false;
    return Boolean(workbench.openRecordPackDiffReview({ recordDoc, targetDoc, packGlossary, currentGlossary, targetNamespace }));
  } catch (e) {
    toast.error(e?.message || '无法生成记录包合并预览');
    return false;
  }
}

function sameGlossaryNamespace(a, b) {
  return (a?.projectDir || null) === (b?.projectDir || null)
    && (a?.portableKey || '') === (b?.portableKey || '');
}

export async function applyRecordPackDiffReview(plan, rowChoices, glossaryPicks) {
  const target = documentsStore.getById(plan.targetDocId);
  const record = documentsStore.getById(plan.recordDocId);
  const rows = plan.files[0].rows.map((row) => ({ row, ...resolveRecordPackRowCommit(row, rowChoices[row.i]) }))
    .filter(({ applyText, applyAnno }) => applyText || applyAnno);
  const picks = new Set(glossaryPicks);
  const selectedGlossary = recordPackGlossaryItems(plan.glossaryDelta).filter(({ key }) => picks.has(key));
  if (!rows.length && !selectedGlossary.length) return false;

  const [proof, { bumpRowEditVersion }, glossary] = await Promise.all([
    import('../state/proof.svelte.js'), import('../state/mt.svelte.js'), import('../state/glossary.svelte.js'),
  ]);
  let ns;
  let savedGlossary;
  if (target && selectedGlossary.length) {
    ns = await platform.resolveProjectNamespace(target);
    if (ns.portableKey || !sameGlossaryNamespace(ns, plan.targetNamespace)) {
      toast.warning('目标术语表范围已变化，请重新预览');
      return false;
    }
    savedGlossary = await readGlossaryByNamespace(ns);
    if (!sameGlossaryNamespace(ns, platform.namespaceFor(target))) {
      toast.warning('目标术语表范围已变化，请重新预览');
      return false;
    }
  }

  if (target && record) {
    proof.settleAllInputs(target);
    proof.settleAllInputs(record);
  }
  if (!target || target.recordKey || !record?.recordKey
    || documentsStore.getById(target.id) !== target || documentsStore.getById(record.id) !== record
    || (target.editRevision || 0) !== plan.targetEditRev
    || (target.structureRevision || 0) !== plan.targetStructRev
    || (record.editRevision || 0) !== plan.recordEditRev) {
    toast.warning('审阅期间文档已被关闭或修改，请重新预览');
    return false;
  }
  const fresh = buildRecordPackReviewPlan({ targetDoc: target, recordDoc: record });
  const liveRows = new Map(fresh.files?.[0].rows.map((row) => [row.i, row]));
  if (!fresh.ok || rows.some(({ row }) => JSON.stringify(liveRows.get(row.i)) !== JSON.stringify(row))) {
    toast.warning('审阅期间译文或批注已变化，请重新预览');
    return false;
  }

  if (rows.length) {
    const backgroundChanges = takeBackgroundProofChanges(target);
    if (backgroundChanges && !proof.getChangesForDoc(target.id).length) proof.seedChangesForDoc(target, backgroundChanges);
    documentsStore.pushUndo(target.id, rows.map(({ row }) => row.i), { includePr: true });
    for (const { row, applyText, applyAnno } of rows) {
      const p = target.paras[row.i];
      if (applyText) {
        p.translation = row.afterTrans;
        if (p.hasNameSlot !== false) p.nameTr = row.afterName;
        p.src = row.src;
        p.done = computeDone(p);
        bumpRowEditVersion(target.id, row.i);
        if (p.pr?.status === 'approved') p.pr.status = 'pending';
      }
      if (applyAnno) {
        p.pr ||= { status: 'pending', annotations: [] };
        if (row.newAnnos.length) p.pr.annotations = [...(p.pr.annotations || []), ...row.newAnnos.map((anno) => ({ ...anno }))];
        if (row.status) p.pr.status = row.status;
      }
    }
    documentsStore.bumpRevision(target.id);
    documentsStore.markDirty(target.id, true);
    documentsStore.notify();
    scheduleDocAutosave(target);
    proof.scheduleProofSave(target);
    proof.notifyProofChanged();
  }

  let added = 0;
  if (selectedGlossary.length) {
    const liveNs = glossary.currentGlossaryNamespace();
    const active = documentsStore.active;
    const hasLiveGlossary = active && sameGlossaryNamespace(ns, platform.namespaceFor(active))
      && sameGlossaryNamespace(ns, liveNs) && !glossary.glossaryState.loading;
    const current = {};
    const incoming = {};
    for (const kind of ['names', 'terms', 'personas']) {
      current[kind] = { ...savedGlossary[kind], ...(hasLiveGlossary ? glossary.glossaryState.data[kind] : {}) };
      incoming[kind] = Object.fromEntries(selectedGlossary.filter((entry) => entry.kind === kind)
        .map((entry) => [entry.src ?? entry.speaker, entry.dst ?? entry.fields]));
    }
    const additions = recordPackGlossaryItems(extractRecordPackGlossaryDelta(incoming, current));
    for (const entry of additions) {
      Object.defineProperty(current[entry.kind], entry.src ?? entry.speaker, {
        value: entry.dst ?? entry.fields, enumerable: true, configurable: true, writable: true,
      });
    }
    if (additions.length) {
      try {
        await writeGlossaryByNamespace(ns, current, { strict: true });
        added = additions.length;
        if (documentsStore.active && sameGlossaryNamespace(ns, platform.namespaceFor(documentsStore.active))) {
          await glossary.loadGlossaryForDoc(documentsStore.active);
        }
      } catch (e) {
        toast.warning(`${rows.length ? `已合并 ${rows.length} 行，` : ''}术语表保存失败：${e?.message || e}`);
        return rows.length > 0;
      }
    }
  }
  toast.success(`已合并 ${rows.length} 行${rows.length ? '（可 Ctrl+Z 撤销）' : ''}，新增 ${added} 条术语表记录`);
  return true;
}

export async function pickAndImportRecordPack() {
  if (platform.isDesktop()) {
    const picked = await platform.openFileDialog([
      { name: 'Galweave 记录包', extensions: ['json'] },
    ]);
    if (!picked) return null;
    try {
      const raw = await platform.readTextFile(picked.path);
      return await importRecordPackText(raw, picked.name);
    } catch (e) {
      toast.error(e?.message || '读取记录包失败');
      return null;
    }
  }

  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      resolve(await importRecordPackText(await f.text(), f.name));
    };
    input.click();
  });
}

// 兼容检查：避免未使用 transValue lint 警告
void transValue;
