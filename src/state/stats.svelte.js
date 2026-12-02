// src/state/stats.svelte.js — 翻译进度统计、每日节奏/ETA 与异常退出恢复横幅状态

import {
  emptyStore,
  recordDay,
  historyOf,
  countBySource,
  summarize,
  etaText,
  updateStatsAtomic,
} from '../core/stats.js';
import {
  makeMarker,
  sealMarker,
  shouldOfferRecovery,
  recoveryMessage,
  readSession,
  writeSession,
  writeSessionSync,
  newSessionId,
} from '../core/recovery.js';
import { platform } from '../platform/adapter.js';
import { documentsStore } from './documents.svelte.js';
import { openScriptPath, recoverSavedProgressForDoc } from '../services/document-service.js';
import { aggregateProjectStats } from './phase5-logic.js';
import { toast } from './toast.svelte.js';

const currentSessionId = newSessionId();
let currentMarker = makeMarker({ sessionId: currentSessionId, startedAt: Date.now() });
let markerDocSet = false;
let markerQueue = Promise.resolve();
let statsRefreshSeq = 0;

function enqueueMarkerWrite(fn) {
  markerQueue = markerQueue.catch(() => {}).then(fn);
  return markerQueue;
}

export const statsState = $state({
  loading: false,
  docSummary: null,
  etaLabel: '—',
  projectSummary: aggregateProjectStats([]),
  // 异常退出恢复横幅
  recoveryMarker: null,
  recoveryInfo: null,
  recoveryVisible: false,
});

function statsKeyForDoc(doc) {
  const ns = platform.namespaceFor(doc);
  if (ns.mode === 'record') return ns.portableKey;
  return doc?.path || ns.stateKey || doc?.name || '';
}

/** 刷新统计仪表盘数据（按请求序号与活动文档校对，使用原子读改写防止同目录覆盖） */
export async function refreshStatsDashboard() {
  const reqId = ++statsRefreshSeq;
  statsState.loading = true;
  try {
    const openDocs = documentsStore.list;
    statsState.projectSummary = aggregateProjectStats(openDocs);

    const active = documentsStore.active;
    if (!active) {
      statsState.docSummary = null;
      statsState.etaLabel = '—';
      return statsState.projectSummary;
    }

    const activeId = active.id;
    const key = statsKeyForDoc(active);
    const bySrc = countBySource(active.paras || []);
    let store = emptyStore();
    if (key) {
      try {
        store = await updateStatsAtomic(key, (cur) =>
          recordDay(cur, key, {
            name: active.name,
            at: Date.now(),
            done: bySrc.done,
            total: bySrc.total,
            byMt: bySrc.mt,
            byTm: bySrc.tm,
            byHuman: bySrc.human,
          }),
        );
      } catch (e) { /* 统计落盘失败不阻断展示 */ }
    }
    if (reqId !== statsRefreshSeq || documentsStore.activeId !== activeId) {
      return statsState.docSummary;
    }
    const hist = historyOf(store, key);
    const summary = summarize({
      history: hist,
      done: bySrc.done,
      total: bySrc.total,
      bySrc,
    });
    statsState.docSummary = summary;
    statsState.etaLabel = etaText(summary);
    return summary;
  } finally {
    if (reqId === statsRefreshSeq) statsState.loading = false;
  }
}

/** 文档保存或进度变化时记录当日打卡点（按目录串行读改写，防同目录多文档互覆） */
export async function recordDocProgressToday(doc = documentsStore.active) {
  if (!doc || !doc.paras?.length) return;
  const key = statsKeyForDoc(doc);
  if (!key) return;
  try {
    const bySrc = countBySource(doc.paras);
    await updateStatsAtomic(key, (cur) =>
      recordDay(cur, key, {
        name: doc.name,
        at: Date.now(),
        done: bySrc.done,
        total: bySrc.total,
        byMt: bySrc.mt,
        byTm: bySrc.tm,
        byHuman: bySrc.human,
      }),
    );
  } catch (e) { /* 忽略 */ }
}

/* ---------------- 异常退出检测与恢复 ---------------- */

/** 应用启动时检测上次是否异常退出，同时写入本次会话标记（绝不覆盖启动期间已打开的文档标记） */
export async function initRecoverySession() {
  try {
    const prev = await readSession();
    if (shouldOfferRecovery(prev, currentSessionId)) {
      statsState.recoveryMarker = prev;
      statsState.recoveryInfo = recoveryMessage(prev);
      statsState.recoveryVisible = true;
    }
  } catch (e) { /* 读取失败视为干净启动 */ }

  if (!markerDocSet) {
    currentMarker = makeMarker({ sessionId: currentSessionId, startedAt: Date.now() });
    const snap = { ...currentMarker };
    void enqueueMarkerWrite(() => writeSession(snap));
  }
}

/** 切换活动文档时更新会话标记里的当前文档信息（串行落盘） */
export function updateRecoverySessionDoc(doc) {
  markerDocSet = true;
  currentMarker = makeMarker({
    sessionId: currentSessionId,
    startedAt: currentMarker.startedAt,
    doc: doc?.name || '',
    path: doc?.path || '',
  });
  const snap = { ...currentMarker };
  void enqueueMarkerWrite(() => writeSession(snap));
}

/** 浏览器 beforeunload 同步封存会话标记 */
export function sealRecoverySessionSync() {
  writeSessionSync(sealMarker(currentMarker, Date.now()));
}

/** 桌面 onCloseRequested 异步封存会话标记（排在队尾，确保不被未完成的旧标记写回覆盖） */
export async function sealRecoverySessionAsync() {
  await enqueueMarkerWrite(() => writeSession(sealMarker(currentMarker, Date.now())));
}

/** 用户点击「恢复进度」：桌面版打开原文件；若文件已打开则直接把持久化进度合并回当前会话 */
export async function acceptRecoveryBanner() {
  const marker = statsState.recoveryMarker;
  statsState.recoveryVisible = false;
  statsState.recoveryMarker = null;
  if (!marker) return false;
  if (marker.path && platform.isDesktop()) {
    const existing = documentsStore.list.find(
      (d) => d.path && d.path.replace(/\\/g, '/') === String(marker.path).replace(/\\/g, '/'),
    );
    if (existing) {
      documentsStore.activate(existing.id);
      const restored = await recoverSavedProgressForDoc(existing);
      toast.success(restored > 0 ? `已为「${existing.name}」恢复 ${restored} 行自动保存进度` : `「${existing.name}」已是最新进度`);
      return true;
    }
    const opened = await openScriptPath(marker.path);
    if (opened) return true;
  }
  const active = documentsStore.active;
  if (active && (!marker.doc || active.name === marker.doc)) {
    const restored = await recoverSavedProgressForDoc(active);
    if (restored > 0) {
      toast.success(`已为「${active.name}」恢复 ${restored} 行自动保存进度`);
      return true;
    }
  }
  toast.info(
    marker.doc
      ? `请重新打开「${marker.doc}」，工作台会自动恢复上次的自动保存进度。`
      : '请重新打开上次编辑的脚本，自动保存进度将自动恢复。',
  );
  return false;
}

export function dismissRecoveryBanner() {
  statsState.recoveryVisible = false;
  statsState.recoveryMarker = null;
}
