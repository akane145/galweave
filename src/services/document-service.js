// src/services/document-service.js — 真实脚本加载、解析、安全保存、多格式导出与记录包服务层
//
// 纯函数 parseScriptText / serializeDocument 独立导出，便于 node --test 直接回归；
// IO 编排统一经 platform adapter 与 dialogs.svelte.js 完成，严禁使用原生 alert/confirm。

import { mergeSavedState, mergeSavedStateWithReport, getParseConf, transValue, computeDone } from '../core/parsers.js';
import { buildExportText, suggestExportName, exportFormatLabel } from '../core/exporter.js';
import { buildBatchExportPlan, buildCombinedExportText } from '../core/batch-export.js';
import { parseScriptText, serializeDocument } from './document-codec.js';
export { parseScriptText, serializeDocument };
import { compareStat, conflictMessage, conflictChoices, CONFLICT_ACTIONS, describeWriteResult } from '../core/fileguard.js';
import { suggestWriteEncoding, effectiveSourceEncoding, normalizeEncoding } from '../core/encoding.js';
import { createRecordPack, readRecordPack, diffRecordPackAgainstParas } from '../core/record-pack.js';
import { isRecordPackJson, detectJsonScript } from '../core/json-script.js';
import { parseFormatAny } from '../core/offline-formats.js';
import { readGlossaryByNamespace, writeGlossaryByNamespace } from '../core/glossary.js';
import { loadTm, saveTm } from '../core/tm.js';
import { loadBaseline, saveBaseline } from '../core/mtbaseline.js';
import { listSnapshots, readSnapshot, writeSnapshot } from '../core/history.js';
import { normalizePath, platform } from '../platform/adapter.js';
import { documentsStore } from '../state/documents.svelte.js';
import { rememberRecentFile } from '../state/project.svelte.js';
import { confirmDialog, choiceDialog } from '../state/dialogs.svelte.js';
import { harvestTmFromDoc } from '../state/tm.svelte.js';
import { toast } from '../state/toast.svelte.js';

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
  if (pick === 'standard') {
    const std = parseScriptText(rawText, [], { forceStandard: true });
    return { parsed: std, writebackDisabled: true };
  }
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
}) {
  const myNav = navToken || ++navSeq;

  let offlineRules = [];
  try {
    const fw = await import('../state/format-wizard.svelte.js');
    if (!fw.formatWizardState.loaded) await fw.loadOfflineFormatRules();
    offlineRules = fw.formatWizardState.rules || [];
  } catch (e) { /* 忽略格式规则加载失败 */ }

  let parsed = parseScriptText(rawText, offlineRules);
  let writebackDisabled = !!parsed.writebackDisabled;
  if (Array.isArray(parsed.ambiguousCandidates) && parsed.ambiguousCandidates.length > 1) {
    const resolved = await resolveAmbiguousOfflineFormat(name, rawText, parsed.ambiguousCandidates);
    if (resolved.cancelled) return null;
    parsed = resolved.parsed;
    writebackDisabled = !!resolved.writebackDisabled;
  }
  if (/\.json$/i.test(String(name || '')) && !parsed.jsonMeta && !parsed.offlineRule) {
    writebackDisabled = true;
    toast.warning(`「${name}」未匹配受支持的 JSON 台本结构，已锁定原地写回以防损坏原文件。`);
  }

  if (!parsed.paras.length) {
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

  const srcEnc = normalizeEncoding(encoding || 'utf-8');
  const writeEnc = effectiveSourceEncoding(srcEnc, bom);
  const prevActiveId = documentsStore.activeId;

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
    jsonMeta: parsed.jsonMeta || null,
    writebackDisabled,
    browserHandle,
    fileStat,
    dirty: restored > 0,
  });

  // 若在异步读取期间已有更新的打开/切换请求完成，不抢回焦点
  if (myNav < navSeq && prevActiveId && prevActiveId !== session.id && documentsStore.getById(prevActiveId)) {
    documentsStore.activate(prevActiveId);
  }

  rememberRecentFile({ name: session.name, path: session.path });

  if (lossy) {
    toast.warning(`已打开 ${session.name}，但自动解码存在替换字符，建议重新解码。`);
  } else if (reused) {
    toast.info(`已切换到已打开的 ${session.name}`);
  } else if (parsed.jsonMeta?.mode === 'monolingual') {
    toast.info(`已打开单语 JSON 台本 ${session.name}（${session.paras.length} 行，已禁用原地覆写，请用「导出」生成译文副本）`);
  } else if (restoreConflicts > 0) {
    toast.warning(`已打开 ${session.name}（恢复 ${restored} 行，另有 ${restoreConflicts} 行因外部修改与本地缓存冲突已暂留原文件版本）`);
  } else if (restored > 0) {
    toast.success(`已打开 ${session.name}（${session.paras.length} 行，恢复 ${restored} 行未写盘进度）`);
  } else {
    toast.success(`已打开 ${session.name}（${session.paras.length} 行）`);
  }
  return session;
}

/** 使用当前最新离线格式规则重新解析活动文档（迁移源句匹配的本地译文/批注，并重置旧下标撤销栈与在途机翻） */
export async function reparseActiveDocumentWithRules(doc = documentsStore.active) {
  if (!doc || typeof doc.rawText !== 'string') return false;
  if (doc.recordKey || doc.jsonMeta) {
    toast.info('记录包与 JSON 台本不使用文本离线格式规则重解析');
    return false;
  }
  try {
    const mtMod = await import('../state/mt.svelte.js');
    await mtMod.abortAndFlushMtForDoc(doc.id);
  } catch (e) { /* 忽略机翻清理异常 */ }

  let offlineRules = [];
  try {
    const fw = await import('../state/format-wizard.svelte.js');
    if (!fw.formatWizardState.loaded) await fw.loadOfflineFormatRules();
    offlineRules = fw.formatWizardState.rules || [];
  } catch (e) { /* 忽略规则加载异常 */ }

  const revBefore = doc.editRevision || 0;
  const structBefore = doc.structureRevision || 0;
  let parsed = parseScriptText(doc.rawText, offlineRules);
  let writebackDisabled = !!parsed.writebackDisabled;
  if (Array.isArray(parsed.ambiguousCandidates) && parsed.ambiguousCandidates.length > 1) {
    const resolved = await resolveAmbiguousOfflineFormat(doc.name, doc.rawText, parsed.ambiguousCandidates);
    if (resolved.cancelled) return false;
    parsed = resolved.parsed;
    writebackDisabled = !!resolved.writebackDisabled;
  }
  if (/\.json$/i.test(String(doc.name || '')) && !parsed.jsonMeta && !parsed.offlineRule) {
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
    const hasPr = !!(oldP.pr && (oldP.pr.status !== 'pending' || oldP.pr.annotations?.length));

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
      };
    }
    nextP.done = computeDone(nextP);
  }

  doc.paras = parsed.paras;
  doc.nl = parsed.nl;
  doc.trailingBlank = parsed.trailingBlank;
  doc.offlineRule = parsed.offlineRule || null;
  doc.offlineDocument = parsed.offlineDocument || parsed.paras[0]?.offlineDocument || null;
  doc.jsonMeta = parsed.jsonMeta || null;
  doc.writebackDisabled = writebackDisabled || !!parsed.writebackDisabled;
  doc.structureRevision = (doc.structureRevision || 0) + 1;
  doc.undoStack = [];
  doc.redoStack = [];
  doc.selection = null;
  doc.activeRowIndex = 0;
  doc.dirty = migrated > 0;
  documentsStore.bumpRevision(doc.id);
  documentsStore.notifyStructure();
  scheduleDocAutosave(doc);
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
export async function openScriptPath(filePath, forcedEncoding = null) {
  if (!filePath) return null;
  const myNav = ++navSeq;
  try {
    const res = await platform.readFile({ path: filePath, encoding: forcedEncoding || undefined });
    const stat = res.stat || (await platform.fileStat(filePath));
    const name = filePath.split(/[\\/]/).pop() || filePath;
    if (!forcedEncoding && /\.json$/i.test(name) && isRecordPackJson(res.content)) {
      return await importRecordPackText(res.content, name);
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
    });
  } catch (e) {
    toast.error(e?.message || `读取失败：${filePath}`);
    return null;
  }
}

/** 打开文件选择器并导入脚本（支持桌面 Tauri 与浏览器单文件） */
export async function pickAndOpenScript() {
  if (platform.isDesktop()) {
    const picked = await platform.openFileDialog([
      { name: '脚本文件', extensions: ['txt', 'ks', 'json'] },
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
    input.accept = '.txt,.ks,.ks.txt,.json,text/plain,application/json';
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
    input.click();
  });
}

/** 浏览器目录树点击文件条目打开 */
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
    let offlineRules = [];
    try {
      const fw = await import('../state/format-wizard.svelte.js');
      if (!fw.formatWizardState.loaded) await fw.loadOfflineFormatRules();
      offlineRules = fw.formatWizardState.rules || [];
    } catch (e) { /* 忽略 */ }
    const res = await platform.readFile({ path: targetPath, encoding: newEncoding });
    let parsed = parseScriptText(res.content, offlineRules);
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
    doc.jsonMeta = parsed.jsonMeta || null;
    const unsupportedJson = /\.json$/i.test(String(doc.name || '')) && !parsed.jsonMeta && !parsed.offlineRule;
    doc.writebackDisabled = writebackDisabled || !!parsed.writebackDisabled || unsupportedJson;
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
    toast.warning('当前文档因多格式歧义已禁用原地写回，请使用导出功能另存。');
    return false;
  }

  // 在序列化前锁定当前修订号与本批次字段快照：保存期间如有新编辑，写完绝不误清脏态或推进未写出内容为磁盘基准
  const savedRevision = doc.editRevision || 0;
  const savedFieldSnapshot = (doc.paras || []).map((p) => ({
    translation: p?.translation || '',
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
  const stem = dot > 0 ? outName.slice(0, dot) : outName;
  const ext = dot > 0 ? outName.slice(dot) : '';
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

export async function batchExportOpenDocuments(format = 'bilingual') {
  if (batchExportRunning) return null;
  const docs = documentsStore.list;
  if (!docs.length) {
    toast.info('当前没有已打开的文档');
    return null;
  }

  batchExportRunning = true;
  try {
    const plan = buildBatchExportPlan(docs, {
      format,
      serializeOriginal: (doc) => serializeDocument(doc, { exportCopy: true }),
    });
    const { exportable, skipped } = plan.summary;
    if (!exportable) {
      const reasons = [...new Set(plan.items.map((item) => item.skipReason))];
      toast.warning(`已跳过 ${skipped} 份 · ${reasons.join('；')}`);
      return { written: 0, skipped };
    }

    const skippedNote = skipped ? ` · 跳过 ${skipped} 份` : '';
    if (!platform.isDesktop()) {
      const exportableItems = plan.items.filter((item) => !item.skipped);
      if (plan.format === 'original') {
        for (const item of exportableItems) {
          await platform.downloadText(item.text, item.outName);
        }
        toast.success(`已逐份导出原格式 ${exportable} 份${skippedNote}`);
        return { written: exportable, skipped, combined: false };
      }
      const text = buildCombinedExportText(plan.items, {
        format: plan.format,
        nl: plan.format === 'csv' ? '\r\n' : '\n',
      });
      await platform.downloadText(text, suggestExportName('galweave-batch.txt', plan.format));
      toast.success(`已合并导出 ${exportable} 份${skippedNote}`);
      return { written: exportable, skipped, combined: true };
    }

    const dirPath = await platform.pickDirDialog();
    if (!dirPath) return null;
    const sep = dirPath.includes('\\') ? '\\' : '/';
    const dir = dirPath.replace(/[\\/]+$/, '') + sep;
    const docsById = new Map(docs.map((d) => [d.id, d]));
    const originals = new Set([...docs, ...documentsStore.list]
      .filter((doc) => doc.path).map((doc) => normalizePath(doc.path).toLowerCase()));
    const items = plan.items.filter((item) => !item.skipped);
    const occupied = new Set([...originals, ...items.map((item) => normalizePath(dir + item.outName).toLowerCase())]);
    let written = 0;
    let failed = 0;
    let firstFailure = '';
    for (const item of items) {
      const preferred = normalizePath(dir + item.outName).toLowerCase();
      if (!originals.has(preferred)) occupied.delete(preferred);
      const srcDoc = docsById.get(item.docId);
      const writeEnc = plan.format === 'original' && srcDoc
        ? normalizeEncoding(srcDoc.writeEncoding || effectiveSourceEncoding(srcDoc.sourceEncoding, srcDoc.sourceBom))
        : 'utf-8';
      try {
        let done = false;
        for (let retry = 0; retry < 50; retry += 1) {
          const target = await findBatchTarget(dir, item.outName, occupied);
          try {
            const result = await platform.writeFile(target.path, item.text, target.name, {
              encoding: writeEnc,
              noBackup: true,
              createNew: true,
            });
            if (result === false || result?.atomic === false) throw new Error('写入未完成');
            done = true;
            break;
          } catch (writeErr) {
            if (String(writeErr?.message || writeErr).includes('ALREADY_EXISTS')) {
              continue;
            }
            throw writeErr;
          }
        }
        if (!done) throw new Error('同名冲突重试次数超限');
        written++;
      } catch (error) {
        failed++;
        firstFailure ||= `${item.name}（${error?.message || error}）`;
      }
    }

    const message = `已导出 ${written} 份${skippedNote}`;
    if (failed) toast.warning(`${message} · 写入失败 ${failed} 份 · ${firstFailure}`);
    else toast.success(message);
    return { written, skipped, dirPath };
  } catch (error) {
    toast.error(`批量导出失败：${error?.message || error}`);
    return null;
  } finally {
    batchExportRunning = false;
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

    const tmKey = ns.mode === 'record' ? ns.portableKey : (doc.path || ns.projectDir || 'global');
    const tm = await loadTm(tmKey).catch(() => null);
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
      jsonMeta: parsed.jsonMeta || null,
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
  if (!targetDoc) return false;

  const packLike = {
    document: {
      rows: (recordDoc.paras || []).map((p) => ({
        orig: p.orig,
        translation: p.translation || '',
        nameTr: p.nameTr || '',
        src: p.src || '',
        pr: p.pr || { status: 'pending', annotations: [] },
      })),
    },
  };
  const diff = diffRecordPackAgainstParas(packLike, targetDoc.paras);
  if (!diff.ok) {
    toast.warning(diff.reason || '记录包与目标脚本结构不匹配');
    return false;
  }
  if (!diff.textDiffs.length && !diff.annoDiffs.length) {
    toast.info(`记录包与「${targetDoc.name}」内容完全一致，无需合并`);
    return true;
  }

  const approvedTouch = diff.textDiffs.filter((d) => d.targetApproved).length;
  const targetIdSnap = targetDoc.id;
  const recordIdSnap = recordDoc.id;
  const targetEditRevSnap = targetDoc.editRevision || 0;
  const targetStructRevSnap = targetDoc.structureRevision || 0;
  const recordEditRevSnap = recordDoc.editRevision || 0;

  const ok = await confirmDialog({
    title: `合并记录包到「${targetDoc.name}」`,
    message: `共核对通过：可更新 ${diff.textDiffs.length} 行译文/译名${approvedTouch ? `（含 ${approvedTouch} 行目标已定稿）` : ''}，合并 ${diff.annoDiffs.length} 行批注/状态。\n\n仅写入内存会话（支持 Ctrl+Z 单次撤销），不会自动覆盖原磁盘文件。确定合并吗？`,
    confirmLabel: '确认合并到原稿',
    cancelLabel: '取消',
  });
  if (!ok) return false;

  const { bumpRowEditVersion } = await import('../state/mt.svelte.js');
  const proofMod = diff.annoDiffs.length ? await import('../state/proof.svelte.js').catch(() => null) : null;

  const liveTarget = documentsStore.getById(targetIdSnap);
  const liveRecord = documentsStore.getById(recordIdSnap);
  if (!liveTarget || !liveRecord
    || (liveTarget.editRevision || 0) !== targetEditRevSnap
    || (liveTarget.structureRevision || 0) !== targetStructRevSnap
    || (liveRecord.editRevision || 0) !== recordEditRevSnap) {
    toast.warning('确认期间文档已被关闭或修改，已中止合并以防覆盖，请重新触发');
    return false;
  }

  const changedIndices = [...new Set([...diff.textDiffs.map((d) => d.i), ...diff.annoDiffs.map((d) => d.i)])];
  documentsStore.pushUndo(liveTarget.id, changedIndices, { includePr: true });
  for (const d of diff.textDiffs) {
    const p = liveTarget.paras[d.i];
    if (!p) continue;
    p.translation = d.afterTrans;
    if (p.hasNameSlot !== false) p.nameTr = d.afterName;
    if (d.src) p.src = d.src;
    p.done = computeDone(p);
    bumpRowEditVersion(liveTarget.id, d.i);
  }
  for (const a of diff.annoDiffs) {
    const p = liveTarget.paras[a.i];
    if (!p) continue;
    if (!p.pr) p.pr = { status: 'pending', annotations: [] };
    if (a.newAnnos.length) p.pr.annotations = [...(p.pr.annotations || []), ...a.newAnnos.map((x) => ({ ...x }))];
    if (a.status) p.pr.status = a.status;
  }
  if (diff.annoDiffs.length && proofMod) {
    proofMod.scheduleProofSave(liveTarget);
    proofMod.notifyProofChanged();
  }
  documentsStore.bumpRevision(liveTarget.id);
  documentsStore.markDirty(liveTarget.id, true);
  documentsStore.activate(liveTarget.id);
  documentsStore.notify();
  scheduleDocAutosave(liveTarget);
  toast.success(`已将记录包差异合并到「${liveTarget.name}」（可 Ctrl+Z 撤销）`);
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
