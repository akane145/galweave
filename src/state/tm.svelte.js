// src/state/tm.svelte.js — 翻译记忆 v2（审核分级 draft/confirmed + 角色多变体）响应式状态

import {
  emptyTm,
  normalizeTm,
  loadTm,
  pruneTm,
  collectFromParas,
  confirmEntry,
  addEntry,
  TM_STATUS,
  TM_VERSION,
} from '../core/tm.js';
import { readGalweaveFile, writeGalweaveFile } from '../core/fs.js';
import { dirnameOf } from '../core/project-root.js';
import { platform } from '../platform/adapter.js';
import { documentsStore } from './documents.svelte.js';
import { toast } from './toast.svelte.js';
import { scheduleDocAutosave } from '../services/document-service.js';

let tmLoadSeq = 0;

function tmKeyForNamespace(ns) {
  return ns.mode === 'record' ? ns.portableKey : (ns.projectDir || ns.stateKey || 'global');
}

export function tmKeyForDoc(doc) {
  return tmKeyForNamespace(platform.namespaceFor(doc));
}

export function isTmReadyForDoc(doc) {
  if (!doc || tmState.loading) return false;
  return tmState.projectKey === tmKeyForDoc(doc);
}

export async function getTmDataForDoc(doc) {
  if (!doc) return emptyTm();
  if (isTmReadyForDoc(doc)) return normalizeTm(tmState.data);
  return readTmByDoc(doc, await platform.resolveProjectNamespace(doc));
}

async function readTmByDoc(doc, ns) {
  if (ns.mode === 'record') {
    const saved = await platform.kvGet(`record-tm:${ns.portableKey}`);
    if (saved) return normalizeTm(saved);
    return normalizeTm(await loadTm(ns.portableKey));
  }
  if (ns.projectDir) {
    const raw = await readGalweaveFile(ns.projectDir, 'tm.json', { directory: true });
    if (raw == null && dirnameOf(doc.path) !== ns.projectDir) return loadTm(doc.path);
    try { return normalizeTm(JSON.parse(raw)); } catch { return emptyTm(); }
  }
  const saved = await platform.kvGet('tm:global');
  return saved ? normalizeTm(saved) : emptyTm();
}

async function writeTmByDoc(ns, tmData) {
  const clean = normalizeTm(tmData);
  try {
    if (ns.mode === 'record') {
      await platform.kvPut(`record-tm:${ns.portableKey}`, clean);
    } else if (ns.projectDir) {
      const payload = { version: TM_VERSION, updatedAt: new Date().toISOString(), entries: pruneTm(clean).entries };
      await writeGalweaveFile(ns.projectDir, 'tm.json', JSON.stringify(payload, null, 2), { directory: true });
    } else {
      await platform.kvPut('tm:global', clean);
    }
  } catch (e) { /* 忽略持久化异常 */ }
}

export const tmState = $state({
  data: emptyTm(),
  projectKey: '',
  loading: false,
});

export async function loadTmForDoc(doc) {
  const seq = ++tmLoadSeq;
  const targetDocId = doc?.id || '';
  let nextKey = tmKeyForDoc(doc);
  if (tmState.projectKey !== nextKey) {
    // 切换命名空间时立即清空旧项目记忆，防止加载空窗期内把 A 项目的 TM 展示或写入 B 项目
    tmState.projectKey = '';
    tmState.data = emptyTm();
  }
  tmState.loading = true;
  try {
    const ns = await platform.resolveProjectNamespace(doc);
    if (seq !== tmLoadSeq) return;
    nextKey = tmKeyForNamespace(ns);
    const loaded = await readTmByDoc(doc, ns);
    if (seq !== tmLoadSeq) return;
    if (targetDocId && documentsStore.activeId && documentsStore.activeId !== targetDocId) return;
    tmState.projectKey = nextKey;
    tmState.data = loaded;
  } catch (e) {
    if (seq === tmLoadSeq) {
      tmState.projectKey = nextKey;
      tmState.data = emptyTm();
    }
  } finally {
    if (seq === tmLoadSeq) tmState.loading = false;
  }
}

async function persistTm(doc, tmData = tmState.data) {
  await writeTmByDoc(platform.namespaceFor(doc), tmData);
}

/** 从指定文档收割已完成行写入其所属命名空间的翻译记忆（正确解构 {tm, added}，绝不写错对象结构） */
export async function harvestTmFromDoc(doc = documentsStore.active, rowIndices = null) {
  if (!doc || !doc.paras?.length) return 0;
  const ns = await platform.resolveProjectNamespace(doc);
  const targetKey = tmKeyForNamespace(ns);
  const paras = Array.isArray(rowIndices)
    ? rowIndices.map((i) => doc.paras[i]).filter(Boolean)
    : doc.paras;
  if (!paras.length) return 0;

  const isCurrentKey = targetKey === tmState.projectKey;
  const baseTm = isCurrentKey ? normalizeTm(tmState.data) : await readTmByDoc(doc, ns);
  const res = collectFromParas(paras, baseTm, Date.now(), { preserveConfirmedDst: true });
  const nextTm = normalizeTm(res?.tm || baseTm);
  if (tmState.projectKey === targetKey) {
    tmState.data = nextTm;
  }
  await writeTmByDoc(ns, nextTm);
  return Number(res?.added) || 0;
}

/** 一键套用一条记忆到当前激活行（同步标为 confirmed 并支持 Ctrl+Z 撤销） */
export async function applyTmSuggestionToActiveRow(entry) {
  const doc = documentsStore.active;
  if (!doc || !entry) return false;
  if (!isTmReadyForDoc(doc)) {
    toast.info('翻译记忆正在切换加载，请稍候重试');
    return false;
  }
  const expectedSeq = tmLoadSeq;
  const expectedKey = tmKeyForDoc(doc);
  const idx = doc.activeRowIndex;
  const p = doc.paras[idx];
  if (!p || p.isName) return false;

  const nextTrans = p.brackets ? `「${entry.dst}」` : entry.dst;
  documentsStore.editRow(
    doc.id,
    idx,
    { translation: nextTrans, src: 'tm' },
    { recordUndo: true },
  );
  // 套用即视为认可该译法，自动确认该条记忆
  if (tmLoadSeq !== expectedSeq || tmState.projectKey !== expectedKey) return true;
  const nextTm = confirmEntry(tmState.data, entry.src, Date.now(), entry.name);
  tmState.data = nextTm;
  await persistTm(doc, nextTm);
  scheduleDocAutosave(doc);
  toast.success('已采纳翻译记忆并标为已确认');
  return true;
}

/** 在不改译文的前提下把某条草稿记忆显式标为已确认 */
export async function confirmTmDraft(entry) {
  const doc = documentsStore.active;
  if (!doc || !entry) return false;
  if (!isTmReadyForDoc(doc)) {
    toast.info('翻译记忆正在切换加载，请稍候重试');
    return false;
  }
  const nextTm = confirmEntry(tmState.data, entry.src, Date.now(), entry.name);
  tmState.data = nextTm;
  await persistTm(doc, nextTm);
  toast.success('已将该记忆标记为「已确认」');
  return true;
}

/** 手动把当前行译文存入翻译记忆 */
export async function saveActiveRowToTm() {
  const doc = documentsStore.active;
  if (!doc) return false;
  if (!isTmReadyForDoc(doc)) {
    toast.info('翻译记忆正在切换加载，请稍候重试');
    return false;
  }
  const p = doc.paras[doc.activeRowIndex];
  if (!p || p.isName || !p.translation?.trim()) return false;
  const nextTm = addEntry(tmState.data, p.content, p.translation, Date.now(), {
    name: p.name || '',
    status: TM_STATUS.CONFIRMED,
    src: 'human',
  });
  tmState.data = nextTm;
  await persistTm(doc, nextTm);
  return true;
}
