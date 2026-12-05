// src/state/document-registry.js — 纯逻辑多文档注册表（零 DOM 依赖，可 node --test 单测）
//
// 取代旧版「model.js 全局单文档单例 + tabdock.js 切换快照回灌」模式：
// 每篇已打开文档持有独立状态实例（paras、undoStack/redoStack、dirty、encoding、fileStat、编辑锚点），
// 切换文档零序列化开销，跨文件搜索与查重可直接读取内存最新状态。

import { computeDone, isReadonlyNameRow } from '../core/parsers.js';
import { codecFields } from '../services/document-codec.js';

export const UNDO_LIMIT = 100;

/** 规范化文档键（统一正斜杠分隔，保留合法尾部空格） */
export function normalizeDocKey(key) {
  return String(key || '').replace(/\\/g, '/');
}

function basenameOf(p) {
  const s = normalizeDocKey(p).split('/').pop();
  return s || '未命名';
}

function clonePrSnapshot(pr) {
  if (!pr || typeof pr !== 'object') return null;
  return {
    status: pr.status || 'pending',
    annotations: Array.isArray(pr.annotations) ? pr.annotations.map((a) => ({ ...a })) : [],
  };
}

function captureRowSnapshot(paras, i, includePr = false) {
  const p = paras[i];
  const snap = {
    i,
    translation: p ? String(p.translation ?? '') : '',
    nameTr: p ? String(p.nameTr ?? '') : '',
    // 译文来源归因（'human'/'mt'/'tm'/''）必须与文本一起进出撤销栈（model.js R3 契约）
    src: p ? String(p.src || '') : '',
  };
  if (includePr) {
    snap.hasPr = true;
    snap.pr = clonePrSnapshot(p?.pr);
  }
  return snap;
}

function applyRowDeltas(paras, deltas) {
  let prTouched = false;
  for (const d of deltas) {
    const p = paras[d.i];
    if (!p) continue;
    if (!p.readOnly) p.translation = d.translation;
    if (!isReadonlyNameRow(p)) {
      p.nameTr = d.nameTr;
    }
    if (typeof d.src === 'string') p.src = d.src;
    if (d.hasPr) {
      prTouched = true;
      if (d.pr) p.pr = clonePrSnapshot(d.pr);
      else delete p.pr;
    }
    p.done = computeDone(p);
  }
  return prTouched;
}

/**
 * 创建纯逻辑多文档注册表实例。
 */
export function createDocumentRegistry() {
  /** @type {Map<string, object>} */
  const sessions = new Map();
  /** @type {string[]} */
  const order = [];
  let activeId = null;
  let seq = 1;

  function findByKey(key) {
    const norm = normalizeDocKey(key);
    if (!norm) return null;
    for (const s of sessions.values()) {
      if (s.key === norm) return s;
    }
    return null;
  }

  return {
    /**
     * 打开或聚焦文档。若传入非记录包路径且已存在同 key 文档，则直接激活并返回原文档。
     * 记录包文档每次导入都是独立实例（符合 record-pack 契约：不覆盖既有文档）。
     */
    openSession(input = {}) {
      const isRecord = !!input.recordKey;
      const key = isRecord
        ? normalizeDocKey(input.recordKey)
        : normalizeDocKey(input.key || input.path || input.relPath || input.name || `untitled-${seq}`);

      if (!isRecord && key) {
        const existing = findByKey(key);
        if (existing) {
          activeId = existing.id;
          return { session: existing, reused: true };
        }
      }

      const id = `doc-${seq++}`;
      const paras = Array.isArray(input.paras) ? input.paras : [];
      for (const p of paras) {
        if (p && typeof p.done !== 'boolean') p.done = computeDone(p);
      }

      const session = {
        id,
        key,
        name: input.name || basenameOf(input.path || input.relPath || key),
        path: input.path || null,
        relPath: typeof input.relPath === 'string' ? input.relPath : '',
        paras,
        rawText: typeof input.rawText === 'string' ? input.rawText : '',
        nl: typeof input.nl === 'string' ? input.nl : '\n',
        trailingBlank: !!input.trailingBlank,
        sourceEncoding: typeof input.sourceEncoding === 'string' ? input.sourceEncoding : '',
        sourceBom: !!input.sourceBom,
        sourceLossy: !!input.sourceLossy,
        writeEncoding: typeof input.writeEncoding === 'string' ? input.writeEncoding : '',
        canonicalDoc: !!input.canonicalDoc,
        recordKey: typeof input.recordKey === 'string' ? input.recordKey : '',
        parseConf: input.parseConf ? { ...input.parseConf } : null,
        offlineRule: input.offlineRule || null,
        offlineDocument: input.offlineDocument || paras[0]?.offlineDocument || null,
        ...codecFields(input),
        get jsonMeta() {
          return this.codecMeta?.kind === 'json' ? this.codecMeta : null;
        },
        writebackDisabled: !!input.writebackDisabled,
        formatGuidance: input.formatGuidance || null,
        browserHandle: input.browserHandle || null,
        fileBacked: input.fileBacked === true,
        fileStat: input.fileStat || null,
        dirty: !!input.dirty,
        editRevision: 0,
        structureRevision: 0,
        undoStack: [],
        redoStack: [],
        activeRowIndex: Number.isInteger(input.activeRowIndex) ? input.activeRowIndex : 0,
        selection: input.selection || null,
        scrollTop: Number.isFinite(input.scrollTop) ? input.scrollTop : 0,
        proofEnabled: !!input.proofEnabled,
        proofFilter: input.proofFilter || 'all',
      };

      sessions.set(id, session);
      order.push(id);
      activeId = id;
      return { session, reused: false };
    },

    list() {
      return order.map((id) => sessions.get(id)).filter(Boolean);
    },

    getById(id) {
      return sessions.get(id) || null;
    },

    getActive() {
      return activeId ? sessions.get(activeId) || null : null;
    },

    activeId() {
      return activeId;
    },

    activate(id) {
      if (id === null) {
        activeId = null;
        return true;
      }
      if (!sessions.has(id)) return false;
      activeId = id;
      return true;
    },

    /** 关闭文档，若为当前活动文档则自动切到相邻文档（优先右邻，否则左邻） */
    closeSession(id) {
      const idx = order.indexOf(id);
      if (idx === -1) return null;
      const removed = sessions.get(id);
      sessions.delete(id);
      order.splice(idx, 1);
      if (activeId === id) {
        if (order.length === 0) activeId = null;
        else activeId = order[Math.min(idx, order.length - 1)];
      }
      return removed;
    },

    /** 手动调整已打开文档的显示顺序，不改变 activeId 与会话状态 */
    reorderSession(id, toIndex) {
      const from = order.indexOf(id);
      if (from === -1 || !Number.isInteger(toIndex)) return false;
      const clamped = Math.max(0, Math.min(order.length - 1, toIndex));
      if (from === clamped) return false;
      order.splice(from, 1);
      order.splice(clamped, 0, id);
      return true;
    },

    /** 按指定比较函数（默认按文件名自然序）重排已打开文档顺序 */
    sortSessions(compareFn) {
      if (order.length < 2) return false;
      const cmp = typeof compareFn === 'function'
        ? compareFn
        : (a, b) => String(a?.name || '').localeCompare(String(b?.name || ''), undefined, { numeric: true, sensitivity: 'base' });
      const prev = order.slice();
      const sortedIds = order
        .map((id) => sessions.get(id))
        .filter(Boolean)
        .sort(cmp)
        .map((s) => s.id);
      if (sortedIds.length !== order.length) return false;
      const changed = sortedIds.some((id, idx) => id !== prev[idx]);
      if (!changed) return false;
      order.splice(0, order.length, ...sortedIds);
      return true;
    },

    markDirty(id, dirty = true) {
      const s = sessions.get(id);
      if (!s) return false;
      s.dirty = !!dirty;
      return true;
    },

    anyDirty() {
      for (const s of sessions.values()) {
        if (s.dirty) return true;
      }
      return false;
    },

    /** 变更前推入增量撤销快照（单文档独立维护，上限 UNDO_LIMIT = 100） */
    pushUndo(id, rowIndices, opts = {}) {
      const s = sessions.get(id);
      if (!s || !Array.isArray(rowIndices) || rowIndices.length === 0) return false;
      const includePr = !!opts?.includePr;
      s.undoStack.push(rowIndices.map((i) => captureRowSnapshot(s.paras, i, includePr)));
      if (s.undoStack.length > UNDO_LIMIT) s.undoStack.shift();
      s.redoStack = [];
      return true;
    },

    /** 编辑单行并更新 done 态、editRevision 与脏标记（拒绝写入只读角色名） */
    editRow(id, rowIndex, patch = {}, opts = {}) {
      const s = sessions.get(id);
      if (!s) return false;
      const p = s.paras[rowIndex];
      if (!p) return false;
      const canWriteTrans = !p.readOnly && typeof patch.translation === 'string';
      const canWriteName = typeof patch.nameTr === 'string' && !isReadonlyNameRow(p);
      const canWriteSrc = !p.readOnly && typeof patch.src === 'string';
      if (!canWriteTrans && !canWriteName && !canWriteSrc) return false;
      if (opts.recordUndo) {
        this.pushUndo(id, [rowIndex]);
      }
      if (canWriteTrans) p.translation = patch.translation;
      if (canWriteName) p.nameTr = patch.nameTr;
      if (canWriteSrc) p.src = patch.src;
      p.done = computeDone(p);
      s.dirty = true;
      s.editRevision = (s.editRevision || 0) + 1;
      return true;
    },

    bumpRevision(id) {
      const s = sessions.get(id);
      if (!s) return 0;
      s.editRevision = (s.editRevision || 0) + 1;
      return s.editRevision;
    },

    undo(id) {
      const s = sessions.get(id);
      if (!s || s.undoStack.length === 0) return false;
      const deltas = s.undoStack.pop();
      const includePr = deltas.some((d) => !!d.hasPr);
      s.redoStack.push(deltas.map((d) => captureRowSnapshot(s.paras, d.i, includePr)));
      const prTouched = applyRowDeltas(s.paras, deltas);
      s.dirty = true;
      s.editRevision = (s.editRevision || 0) + 1;
      s.lastMutatedRows = deltas.map((d) => d.i);
      s.lastMutatedPr = prTouched;
      return true;
    },

    redo(id) {
      const s = sessions.get(id);
      if (!s || s.redoStack.length === 0) return false;
      const deltas = s.redoStack.pop();
      const includePr = deltas.some((d) => !!d.hasPr);
      s.undoStack.push(deltas.map((d) => captureRowSnapshot(s.paras, d.i, includePr)));
      const prTouched = applyRowDeltas(s.paras, deltas);
      s.dirty = true;
      s.editRevision = (s.editRevision || 0) + 1;
      s.lastMutatedRows = deltas.map((d) => d.i);
      s.lastMutatedPr = prTouched;
      return true;
    },

    canUndo(id) {
      const s = sessions.get(id);
      return !!s && s.undoStack.length > 0;
    },

    canRedo(id) {
      const s = sessions.get(id);
      return !!s && s.redoStack.length > 0;
    },

    setEditorAnchor(id, anchor = {}) {
      const s = sessions.get(id);
      if (!s) return false;
      if (Number.isInteger(anchor.activeRowIndex)) s.activeRowIndex = anchor.activeRowIndex;
      if (anchor.selection !== undefined) s.selection = anchor.selection;
      if (Number.isFinite(anchor.scrollTop)) s.scrollTop = anchor.scrollTop;
      return true;
    },
  };
}
