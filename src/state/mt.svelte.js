// src/state/mt.svelte.js — 单行流式机翻、批量机翻任务控制器与行版本防覆盖闸门

import {
  ensureProviderConfigs,
  getMTSettings,
  saveMTSettings,
  getProvider,
  getProviderConfig,
  resetLlmContext,
  translateText,
  translateTextProtected,
  translateLinesBatched,
  stripControlChars,
  recoverProtectedTokens,
  buildContextBlock,
  buildSpeechPrompt,
  buildTmExamplesBlock,
  filterGlossaryForTexts,
  sliceSceneWindow,
  isMtAbort,
  normalizeBatchMode,
  normalizeBatchSize,
} from '../core/mt.js';
import { maskProtectedTokens } from '../core/universal-parser.js';
import {
  createTask,
  beginRow,
  markDone,
  markFailed,
  markEdited,
  settleStale,
  requestStop,
  pendingIndexes,
  retryTask,
  summarize,
  progressLabel,
  summaryText,
  failureList,
  createEditTracker,
} from '../core/mt-task.js';
import { cloneGloss, personaText, readGlossaryByNamespace } from '../core/glossary.js';
import { findConfirmed, findSimilar, TM_STATUS } from '../core/tm.js';
import { normalizeText } from '../core/textnorm.js';
import { computeDone, transValue } from '../core/parsers.js';
import { documentsStore } from './documents.svelte.js';
import { settingsStore } from './settings.svelte.js';
import { currentGlossaryNamespace, glossaryState } from './glossary.svelte.js';
import { harvestTmFromDoc, getTmDataForDoc } from './tm.svelte.js';
import { platform } from '../platform/adapter.js';
import { workspace, openWorkbench } from './workspace.svelte.js';
import { toast } from './toast.svelte.js';
import { scheduleDocAutosave, flushDocAutosave } from '../services/document-service.js';
import {
  recordMtBaselineEntries,
  snapshotDocForProof,
  recordBatchProofDiff,
  settleRowInput,
} from './proof.svelte.js';

export const IS_NO_MT = typeof __GALWEAVE_NO_MT__ !== 'undefined' && __GALWEAVE_NO_MT__;

// 每篇文档独立的行编辑版本台账（任何人工编辑都 +1，阻断迟到机翻覆盖人工输入）
const trackers = Object.create(null);
let batchRunSeq = 0;
let activeBatchToken = 0;
let activeBatchDoc = null;
let activeBatchDoneRows = [];
let activeBatchPendingBaseline = [];
let batchAbort = null;
const rowAborts = Object.create(null); // `${docId}:${rowIndex}` -> AbortController
const rowOwners = Object.create(null); // `${docId}:${rowIndex}` -> ownerToken
let ownerSeq = 0;

function trackerFor(docId) {
  if (!docId) return createEditTracker();
  let t = trackers[docId];
  if (!t) {
    t = createEditTracker();
    trackers[docId] = t;
  }
  return t;
}

documentsStore.onClose((doc) => {
  if (IS_NO_MT || !doc?.id) return;
  void abortAndFlushMtForDoc(doc.id);
  clearDocEditTracker(doc.id);
});

export const mtState = $state({
  initialized: false,
  provider: 'sakura', // 'sakura' | 'llm'
  configured: { sakura: false, llm: false },
  rowLoading: {}, // { [rowIndex]: true }
  rowPreview: {}, // { [rowIndex]: '流式实时片段...' }
  batchRunning: false,
  batchDocId: '',
  batchDocName: '',
  batchScope: 'untranslated', // 'untranslated' | 'all'
  useTmFirst: true,
  autoNormalize: false,
  batchMode: 'perLine', // 'perLine' | 'batched'
  batchSize: 5,
  task: null,
  taskVersion: 0,
  memApplied: 0,
  lastSummary: '',
});

function bumpTask() {
  mtState.taskVersion += 1;
}

/** 任何人工输入/替换/标点/还原都调用此方法递增版本，阻止在途机翻覆盖 */
export function bumpRowEditVersion(docId, rowIndex) {
  if (!docId || !Number.isInteger(rowIndex)) return;
  trackerFor(docId).bump(rowIndex);
}

export function clearDocEditTracker(docId) {
  if (docId) delete trackers[docId];
}

async function flushBatchCompletedToStorage(doc, doneRows, pendingBaseline) {
  if (!doc) return;
  try {
    if (pendingBaseline && pendingBaseline.length) {
      await recordMtBaselineEntries(doc, pendingBaseline);
    }
  } catch (e) { /* 忽略基线刷新异常 */ }
  try {
    if (doneRows && doneRows.length) {
      await harvestTmFromDoc(doc, doneRows);
    }
  } catch (e) { /* 忽略 TM 收割异常 */ }
  try {
    await flushDocAutosave(doc);
  } catch (e) { /* 忽略自动保存异常 */ }
}

/** 中止指定文档的机翻任务，释放忙态并把已完成行刷入基线/TM/自动保存。 */
export async function abortAndFlushMtForDoc(docId) {
  if (IS_NO_MT || !docId) return;
  const prefix = `${docId}:`;
  for (const key of Object.keys(rowAborts)) {
    if (!key.startsWith(prefix)) continue;
    try { rowAborts[key].abort(); } catch (e) { /* 忽略 */ }
    delete rowAborts[key];
    delete rowOwners[key];
    if (mtState.rowLoading[key]) {
      const nextLoad = { ...mtState.rowLoading };
      delete nextLoad[key];
      mtState.rowLoading = nextLoad;
    }
    if (key in mtState.rowPreview) {
      const nextPrev = { ...mtState.rowPreview };
      delete nextPrev[key];
      mtState.rowPreview = nextPrev;
    }
  }
  resetLlmContext(docId);

  if (activeBatchDoc && activeBatchDoc.id === docId) {
    const oldDoc = activeBatchDoc;
    const oldDone = activeBatchDoneRows.slice();
    const oldBaseline = activeBatchPendingBaseline.slice();
    activeBatchToken = 0;
    activeBatchDoc = null;
    activeBatchDoneRows = [];
    activeBatchPendingBaseline = [];
    if (mtState.task && mtState.batchDocId === docId) {
      requestStop(mtState.task);
      mtState.lastSummary = summaryText(mtState.task, mtState.memApplied);
    }
    const ctrl = batchAbort;
    batchAbort = null;
    mtState.batchRunning = false;
    bumpTask();
    if (ctrl) {
      try { ctrl.abort(); } catch (e) { /* 忽略 */ }
    }
    await flushBatchCompletedToStorage(oldDoc, oldDone, oldBaseline);
  }
}

/** 保留批量目标文档的会话和行归属，离开其他文档时清理其单行预览。 */
export function onMtDocumentSwitch(prevDocId = '', nextDocId = '') {
  if (IS_NO_MT || !prevDocId || prevDocId === nextDocId || activeBatchDoc?.id === prevDocId) return;
  void abortAndFlushMtForDoc(prevDocId);
}

export function jumpToActiveBatchDoc() {
  if (IS_NO_MT || !mtState.batchDocId || !documentsStore.activate(mtState.batchDocId)) return false;
  openWorkbench('mt');
  return true;
}

export async function refreshMtConfigState() {
  if (IS_NO_MT) return;
  try {
    await ensureProviderConfigs();
    const mt = await getMTSettings();
    mtState.provider = mt.provider === 'llm' ? 'llm' : 'sakura';
    mtState.configured = {
      sakura: !!getProvider('sakura')?.isConfigured(),
      llm: !!getProvider('llm')?.isConfigured(),
    };
    const llmConf = await getProviderConfig('llm');
    mtState.batchMode = normalizeBatchMode(llmConf.batchMode);
    mtState.batchSize = normalizeBatchSize(llmConf.batchSize);
    mtState.initialized = true;
  } catch (e) { /* 忽略初始化异常 */ }
}

export async function setActiveMtProvider(providerId) {
  if (IS_NO_MT) return;
  const next = providerId === 'llm' ? 'llm' : 'sakura';
  mtState.provider = next;
  try {
    const mt = await getMTSettings();
    mt.provider = next;
    await saveMTSettings(mt);
  } catch (e) { /* 忽略 */ }
}

function activeProviderLabel() {
  return mtState.provider === 'llm' ? '通用大模型' : 'Sakura 本地';
}

function snapshotGlossaryForDoc(doc) {
  const { projectDir, portableKey } = platform.namespaceFor(doc);
  const current = currentGlossaryNamespace();
  if (current.seq && !glossaryState.loading && current.projectDir === projectDir && current.portableKey === portableKey) {
    return cloneGloss(glossaryState.data);
  }
  return readGlossaryByNamespace({ projectDir, portableKey });
}

function confirmedTmForPrompt(tm) {
  return { entries: tm?.entries?.filter(entry => entry.status === TM_STATUS.CONFIRMED && entry.dst) || [] };
}

function buildRowContextForProvider(providerId, paras, rowIndex, glossary, llmConf, confirmedTm) {
  // 硬约定（AGENTS.md / DEVELOPMENT.md）：绝不给 Sakura 塞通用上下文或角色人设
  if (providerId !== 'llm') return { context: '', glossary };
  const p = paras[rowIndex];
  const speakerKey = p.name || '';
  const per = speakerKey ? glossary?.personas?.[speakerKey] : null;
  const pText = per ? personaText(per) : '';
  const addrText = per?.addresses ? String(per.addresses).trim() : '';

  const around = Math.max(0, Math.min(8, Number(settingsStore.current.mtAround) || 0));
  const rows = sliceSceneWindow(paras, rowIndex, around).filter(row => !row.isName);
  const contextBlock = buildContextBlock(rows.map(row => ({
    orig: row.content || row.orig || '',
    speaker: glossary?.personas?.[row.name]?.displayName || row.nameTr || row.name || '',
    translation: row === p ? '' : transValue(row),
    status: row.pr?.status || (row.done ? 'pending' : 'todo'),
    current: row === p,
  })));
  const examples = findSimilar(confirmedTm, p.content || p.orig || '', { threshold: 0.75, limit: 2 });
  const tmExamplesBlock = buildTmExamplesBlock(examples.map(({ entry }) => entry));
  return {
    context: buildSpeechPrompt({ personaText: pText, addressText: addrText, contextBlock, tmExamplesBlock }),
    glossary: llmConf.useFullGlossary ? glossary : filterGlossaryForTexts(
      glossary, rows.flatMap(row => [row.content || row.orig || '', row.name]),
    ),
  };
}

function formatFinalTranslation(para, rawTranslated) {
  const raw = String(rawTranslated ?? '');
  let out = para.tokenProfile === 'renpy' ? raw.replace(/^[^\S\r\n]+|[^\S\r\n]+$/g, '') : raw.trim();
  if (mtState.autoNormalize && out) {
    try {
      out = normalizeText(out, undefined, settingsStore.current.customNormRules || [], para.tokenProfile);
    } catch (e) { /* 保护控制符时保持原值 */ }
  }
  if (para.brackets) {
    const inner = out.startsWith('「') && out.endsWith('」') ? out.slice(1, -1) : out;
    return `「${inner}」`;
  }
  return out;
}

/** 保护控制符并支持流式预览的单行翻译封装 */
async function translateOneProtectedStream(providerId, text, glossary, context, opts = {}) {
  const rawText = String(text ?? '');
  if (!rawText.trim()) return rawText;
  const mask = maskProtectedTokens(rawText, opts.tokenProfile);
  const inputClean = stripControlChars(mask.text);

  const onChunk = typeof opts.onChunk === 'function'
    ? (chunk, acc) => {
        const cleanAcc = String(acc || '').replace(/⟦GWCTRL:\d+⟧/g, '·');
        opts.onChunk(chunk, cleanAcc);
      }
    : null;

  const translated = await translateText(providerId, inputClean, glossary, onChunk, context, {
    signal: opts.signal,
    sessionKey: opts.sessionKey,
  });
  const recovered = recoverProtectedTokens(stripControlChars(String(translated)), mask, rawText, opts.tokenProfile);
  if (recovered.repaired && typeof opts.onTokenWarning === 'function') {
    opts.onTokenWarning(recovered.warnings);
  }
  return recovered.text;
}

/** 单行流式机翻（Ctrl+Enter 或点击行内操作） */
export async function translateSingleRow(rowIndex, opts = {}) {
  if (IS_NO_MT) return false;
  const doc = opts.doc || documentsStore.active;
  if (!doc || documentsStore.getById(doc.id) !== doc || !doc.paras?.[rowIndex]) return false;
  const p = doc.paras[rowIndex];
  if (p.readOnly) return false;
  if (p.isName) {
    toast.info('角色名行请使用人名表或直接译名');
    return false;
  }

  const key = `${doc.id}:${rowIndex}`;
  if (rowAborts[key]) {
    rowAborts[key].abort();
    delete rowAborts[key];
  }
  const ac = new AbortController();
  const myOwner = ++ownerSeq;
  rowAborts[key] = ac;
  rowOwners[key] = myOwner;

  const ownsOpenRow = () => !ac.signal.aborted && rowOwners[key] === myOwner
    && documentsStore.getById(doc.id) === doc && doc.paras[rowIndex] === p;
  try {
    const glossarySnapshot = snapshotGlossaryForDoc(doc);
    if (!mtState.initialized) await refreshMtConfigState();
    if (!ownsOpenRow()) return false;

    const providerId = opts.provider || mtState.provider;
    const provider = getProvider(providerId);
    if (!provider || !provider.isConfigured()) {
      toast.warning(`尚未配置「${activeProviderLabel()}」，请先在设置中心配置接口。`);
      workspace.settingsSection = 'mt';
      workspace.settingsOpen = true;
      return false;
    }

    settleRowInput(doc, rowIndex);
    const tracker = trackerFor(doc.id);
    const verBefore = tracker.get(rowIndex);

    mtState.rowLoading = { ...mtState.rowLoading, [key]: true };
    mtState.rowPreview = { ...mtState.rowPreview, [key]: '' };

    const [docGlossary, llmConf, docTm] = await Promise.all([
      glossarySnapshot,
      providerId === 'llm' ? getProviderConfig('llm') : null,
      providerId === 'llm' ? getTmDataForDoc(doc).catch(() => null) : null,
    ]);
    if (!ownsOpenRow()) return false;
    const { context, glossary } = buildRowContextForProvider(providerId, doc.paras, rowIndex, docGlossary, llmConf,
      llmConf ? confirmedTmForPrompt(docTm) : null);
    let tokenWarned = null;
    const translated = await translateOneProtectedStream(
      providerId,
      p.content || p.orig || '',
      glossary,
      context,
      {
        signal: ac.signal,
        sessionKey: doc.id,
        tokenProfile: doc.tokenProfile,
        onChunk: (_chunk, acc) => {
          if (ownsOpenRow() && tracker.get(rowIndex) === verBefore) {
            mtState.rowPreview = { ...mtState.rowPreview, [key]: acc };
          }
        },
        onTokenWarning: (warnings) => {
          tokenWarned = warnings;
        },
      },
    );

    if (!ownsOpenRow()) return false;
    // 防覆盖闸门：等待期间用户手动改过该行 → 绝不覆写
    if (tracker.get(rowIndex) !== verBefore) {
      toast.info(`第 ${rowIndex + 1} 行在等待期间已被你修改，已保留你的译文。`);
      return false;
    }

    const snap = snapshotDocForProof(doc);
    const finalTrans = formatFinalTranslation(p, translated);
    documentsStore.editRow(doc.id, rowIndex, { translation: finalTrans, src: 'mt' }, { recordUndo: true });
    recordBatchProofDiff(doc, snap, 'edit');
    await recordMtBaselineEntries(doc, [{ i: rowIndex, text: transValue(p) }]);
    scheduleDocAutosave(doc);

    if (tokenWarned && tokenWarned.length) {
      toast.warning(`第 ${rowIndex + 1} 行机翻完成（已自动修补控制符：${tokenWarned.join('、')}）`);
    }
    return true;
  } catch (e) {
    if (isMtAbort(e)) return false;
    toast.error(`第 ${rowIndex + 1} 行机翻失败：${e?.message || e}`);
    return false;
  } finally {
    if (rowAborts[key] === ac) {
      delete rowAborts[key];
      if (rowOwners[key] === myOwner) delete rowOwners[key];
      const nextLoad = { ...mtState.rowLoading };
      delete nextLoad[key];
      mtState.rowLoading = nextLoad;
      const nextPrev = { ...mtState.rowPreview };
      delete nextPrev[key];
      mtState.rowPreview = nextPrev;
    }
  }
}

/** 启动批量机翻（非阻塞运行于底部工作台；在任何 await 前绑定会话与运行令牌，杜绝切文档串写） */
export async function startBatchMt(opts = {}) {
  if (IS_NO_MT) return false;
  if (mtState.batchRunning) {
    openWorkbench('mt');
    toast.info('当前已有批量机翻任务正在运行');
    return false;
  }
  const doc = opts.doc || documentsStore.active;
  if (!doc || documentsStore.getById(doc.id) !== doc || !doc.paras.length) {
    toast.info('请先打开一份脚本再启动批量机翻');
    return false;
  }

  // 在任何 await 前即刻预占运行令牌、AbortController 与忙态，防止启动前切文档竞态
  const runToken = ++batchRunSeq;
  const ac = new AbortController();
  const glossarySnapshot = snapshotGlossaryForDoc(doc);
  const structureRevision = doc.structureRevision;
  activeBatchToken = runToken;
  activeBatchDoc = doc;
  activeBatchDoneRows = [];
  activeBatchPendingBaseline = [];
  batchAbort = ac;
  mtState.batchRunning = true;
  mtState.batchDocId = doc.id;
  mtState.batchDocName = doc.name;
  mtState.task = null;
  mtState.memApplied = 0;
  mtState.lastSummary = '';
  bumpTask();

  const isRunValid = () =>
    activeBatchToken === runToken &&
    !ac.signal.aborted &&
    documentsStore.getById(doc.id) === doc &&
    doc.structureRevision === structureRevision;

  const releaseEarly = () => {
    if (activeBatchToken === runToken) {
      activeBatchToken = 0;
      activeBatchDoc = null;
      activeBatchDoneRows = [];
      activeBatchPendingBaseline = [];
      batchAbort = null;
      mtState.batchRunning = false;
    }
  };

  if (!mtState.initialized) await refreshMtConfigState();
  if (!isRunValid()) {
    releaseEarly();
    return false;
  }

  const providerId = opts.provider || mtState.provider;
  const provider = getProvider(providerId);
  if (!provider || !provider.isConfigured()) {
    releaseEarly();
    toast.warning(`尚未配置「${activeProviderLabel()}」，请先在设置中心完成配置。`);
    workspace.settingsSection = 'mt';
    workspace.settingsOpen = true;
    return false;
  }

  const [batchGlossary, llmConf] = await Promise.all([
    glossarySnapshot,
    providerId === 'llm' ? getProviderConfig('llm') : null,
  ]);
  if (!isRunValid()) {
    releaseEarly();
    return false;
  }

  const scope = opts.scope || mtState.batchScope;
  mtState.batchScope = scope;

  // 收集目标行
  let targetIndexes = [];
  if (Array.isArray(opts.indexes)) {
    targetIndexes = opts.indexes.filter((i) => Number.isInteger(i) && doc.paras[i] && !doc.paras[i].isName && !doc.paras[i].readOnly);
  } else {
    for (let i = 0; i < doc.paras.length; i += 1) {
      const p = doc.paras[i];
      if (!p || p.isName || p.readOnly) continue;
      if (scope === 'untranslated' && p.done) continue;
      targetIndexes.push(i);
    }
  }

  if (!targetIndexes.length) {
    releaseEarly();
    toast.info('没有需要批量翻译的目标行');
    return false;
  }

  openWorkbench('mt');

  // 可选先套用「已确认」TM 精确命中（绝不自动扩散 draft）
  let memApplied = 0;
  let docTm = null;
  const needMtIndexes = [];
  const tmAppliedRows = [];
  if (mtState.useTmFirst && !opts.isRetry) {
    const trackerBeforeTm = trackerFor(doc.id);
    const snapVers = Object.create(null);
    const snapTrans = Object.create(null);
    for (const i of targetIndexes) {
      snapVers[i] = trackerBeforeTm.get(i);
      snapTrans[i] = doc.paras[i]?.translation || '';
    }
    docTm = await getTmDataForDoc(doc).catch(() => null);
    if (!isRunValid()) {
      releaseEarly();
      return false;
    }
    for (const i of targetIndexes) {
      const p = doc.paras[i];
      if (!p || p.isName || p.readOnly) continue;
      // 读取 TM 期间被人工编辑过的行跳过预填，防止覆盖用户刚输入的内容
      if (trackerBeforeTm.get(i) !== snapVers[i] || (p.translation || '') !== snapTrans[i]) {
        continue;
      }
      const hit = findConfirmed(docTm, p.content || p.orig || '', p.name || '');
      if (hit && hit.dst) {
        tmAppliedRows.push({ i, dst: hit.dst });
      } else {
        needMtIndexes.push(i);
      }
    }
    if (tmAppliedRows.length) {
      const snap = snapshotDocForProof(doc);
      documentsStore.pushUndo(doc.id, tmAppliedRows.map((x) => x.i));
      for (const item of tmAppliedRows) {
        const p = doc.paras[item.i];
        p.translation = p.brackets ? `「${item.dst}」` : item.dst;
        p.src = 'tm';
        p.done = computeDone(p);
        memApplied += 1;
      }
      recordBatchProofDiff(doc, snap, 'batch');
      documentsStore.bumpRevision(doc.id);
      documentsStore.markDirty(doc.id, true);
      documentsStore.notify();
      scheduleDocAutosave(doc);
    }
  } else {
    if (llmConf) docTm = await getTmDataForDoc(doc).catch(() => null);
    if (!isRunValid()) {
      releaseEarly();
      return false;
    }
    needMtIndexes.push(...targetIndexes);
  }
  const confirmedTm = llmConf ? confirmedTmForPrompt(docTm) : null;

  const task = opts.task || createTask(needMtIndexes, {
    label: `${doc.name} · ${activeProviderLabel()}`,
    now: Date.now(),
  });
  mtState.task = task;
  mtState.memApplied = memApplied;
  mtState.lastSummary = '';
  bumpTask();

  if (!needMtIndexes.length) {
    releaseEarly();
    mtState.lastSummary = summaryText(task, memApplied);
    toast.success(mtState.lastSummary);
    return true;
  }

  const tracker = trackerFor(doc.id);
  const useBatched = providerId === 'llm' && mtState.batchMode === 'batched' && mtState.batchSize >= 2;
  const batchSize = normalizeBatchSize(mtState.batchSize);

  const commitOneResult = async (i, translatedText, expectedOwner) => {
    if (!isRunValid() || task.stopped) return;
    const key = `${doc.id}:${i}`;
    if (rowOwners[key] !== expectedOwner) {
      // 期间该行被单行机翻接管，绝不抢写覆盖
      markEdited(task, i);
      bumpTask();
      return;
    }
    const p = doc.paras[i];
    if (!p) return;
    if (!settleStale(task, i, tracker.get(i))) {
      markEdited(task, i);
      bumpTask();
      return;
    }
    const finalTrans = formatFinalTranslation(p, translatedText);
    const beforeTrans = String(p.translation ?? '');
    documentsStore.editRow(doc.id, i, { translation: finalTrans, src: 'mt' }, { recordUndo: true });
    if (beforeTrans !== finalTrans) {
      recordBatchProofDiff(doc, [{ i, orig: p.orig, translation: beforeTrans, nameTr: String(p.nameTr ?? '') }], 'batch');
    }
    markDone(task, i);
    activeBatchDoneRows.push(i);
    activeBatchPendingBaseline.push({ i, text: transValue(p) });
    scheduleDocAutosave(doc);
    bumpTask();
    if (activeBatchPendingBaseline.length >= 10) {
      const flushChunk = activeBatchPendingBaseline.splice(0, activeBatchPendingBaseline.length);
      await recordMtBaselineEntries(doc, flushChunk);
    }
  };

  const runSingle = async (i) => {
    if (!isRunValid() || task.stopped) return;
    const p = doc.paras[i];
    if (!p) return;
    const key = `${doc.id}:${i}`;
    const myOwner = ++ownerSeq;
    rowOwners[key] = myOwner;
    beginRow(task, i, tracker.get(i));
    try {
      const { context, glossary } = buildRowContextForProvider(providerId, doc.paras, i, batchGlossary, llmConf, confirmedTm);
      const out = await translateTextProtected(providerId, p.content || p.orig || '', glossary, context, {
        signal: ac.signal,
        sessionKey: doc.id,
        tokenProfile: doc.tokenProfile,
      });
      await commitOneResult(i, out, myOwner);
    } catch (e) {
      if (isMtAbort(e) || ac.signal.aborted || !isRunValid()) return;
      markFailed(task, i, e);
      bumpTask();
    } finally {
      if (rowOwners[key] === myOwner) delete rowOwners[key];
    }
  };

  try {
    const queue = pendingIndexes(task);
    if (!useBatched) {
      for (const i of queue) {
        if (!isRunValid() || task.stopped) break;
        await runSingle(i);
      }
    } else {
      for (let pos = 0; pos < queue.length; pos += batchSize) {
        if (!isRunValid() || task.stopped) break;
        const slice = queue.slice(pos, pos + batchSize);
        if (slice.length === 1) {
          await runSingle(slice[0]);
          continue;
        }
        const sliceOwners = Object.create(null);
        for (const i of slice) {
          const myOwner = ++ownerSeq;
          rowOwners[`${doc.id}:${i}`] = myOwner;
          sliceOwners[i] = myOwner;
          beginRow(task, i, tracker.get(i));
        }
        try {
          const texts = slice.map((i) => doc.paras[i]?.content || doc.paras[i]?.orig || '');
          const glossary = llmConf.useFullGlossary ? batchGlossary : filterGlossaryForTexts(batchGlossary, texts);
          const batchOut = await translateLinesBatched(providerId, texts, glossary, '', {
            signal: ac.signal,
            sessionKey: doc.id,
            tokenProfile: doc.tokenProfile,
          });
          if (!isRunValid() || task.stopped) break;
          if (!batchOut || batchOut.length !== slice.length) {
            // 序号对齐失败 → 绝不猜对齐，安全回退逐行翻译
            for (const i of slice) {
              if (!isRunValid() || task.stopped) break;
              await runSingle(i);
            }
          } else {
            for (let k = 0; k < slice.length; k += 1) {
              if (!isRunValid() || task.stopped) break;
              await commitOneResult(slice[k], batchOut[k], sliceOwners[slice[k]]);
            }
          }
        } catch (e) {
          if (isMtAbort(e) || ac.signal.aborted || !isRunValid()) break;
          if (e && e.code === 'MT_CONTROL_TOKEN_ERROR') {
            // 批次中存在控制符违规 → 回退逐行，只标失败违规行、正常行仍可完成
            for (const i of slice) {
              if (!isRunValid() || task.stopped) break;
              await runSingle(i);
            }
          } else {
            // 整批网络/服务失败时标记本批失败，供用户逐条或一键重试
            for (const i of slice) markFailed(task, i, e);
            bumpTask();
          }
        } finally {
          for (const i of slice) {
            const key = `${doc.id}:${i}`;
            if (rowOwners[key] === sliceOwners[i]) delete rowOwners[key];
          }
        }
      }
    }
  } finally {
    if (ac.signal.aborted && !task.stopped) {
      requestStop(task);
    }
    const stillOwner = activeBatchToken === runToken;
    const doneToFlush = stillOwner ? activeBatchDoneRows.slice() : [];
    const baseToFlush = stillOwner ? activeBatchPendingBaseline.slice() : [];
    if (stillOwner) {
      activeBatchToken = 0;
      activeBatchDoc = null;
      activeBatchDoneRows = [];
      activeBatchPendingBaseline = [];
      batchAbort = null;
      mtState.batchRunning = false;
      mtState.lastSummary = summaryText(task, memApplied);
      bumpTask();
    }
    if (doneToFlush.length || baseToFlush.length) {
      await flushBatchCompletedToStorage(doc, doneToFlush, baseToFlush);
    }
    if (stillOwner) {
      toast.info(mtState.lastSummary.split('\n')[0]);
    }
  }
  return true;
}

/** 停止正在运行的批量机翻（已完成的 DONE 保留，未处理标 STOPPED） */
export function stopBatchMt() {
  if (IS_NO_MT || !mtState.batchRunning) return;
  if (mtState.task) requestStop(mtState.task);
  if (batchAbort) batchAbort.abort();
  bumpTask();
}

/** 仅重试上次任务中 FAILED 的行（严格绑定原任务文档，源文档已关闭时拒绝落到其它文档） */
export async function retryFailedMt() {
  if (IS_NO_MT || mtState.batchRunning || !mtState.task) return false;
  const doc = mtState.batchDocId ? documentsStore.getById(mtState.batchDocId) : null;
  if (!doc) {
    mtState.task = null;
    mtState.batchDocId = '';
    mtState.batchDocName = '';
    bumpTask();
    toast.warning('原任务所属文档已关闭，无法继续重试失败行');
    return false;
  }
  const nextTask = retryTask(mtState.task, { now: Date.now() });
  if (!nextTask.all.length) {
    toast.info('当前没有失败的行需要重试');
    return false;
  }
  return startBatchMt({
    doc,
    indexes: nextTask.all,
    task: nextTask,
    isRetry: true,
  });
}

export function getMtTaskView() {
  void mtState.taskVersion;
  const t = mtState.task;
  return {
    summary: summarize(t),
    progressText: progressLabel(t),
    failures: failureList(t),
    stopped: !!t?.stopped,
  };
}
