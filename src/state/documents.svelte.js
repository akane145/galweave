// src/state/documents.svelte.js — Svelte 5 Runes 多文档状态封装（按维度拆细响应式信号，杜绝“一字动全身”）

import { createDocumentRegistry } from './document-registry.js';

const registry = createDocumentRegistry();

// 五条正交响应式信号：
// 1. activeIdState  — 仅在切换/开关活动文档时变化（供 App.svelte 文档加载副作用订阅）
// 2. listVersion    — 仅在文档列表、脏态、编码、校对开关、撤销/重做可用性变化时递增
// 3. activeRowState — 仅在当前活动行号变化时变化（保存 selection / scrollTop 绝不触发刷新）
// 4. contentVersion — 仅在段落译文/译名/状态发生实质变化时递增
// 5. structureVersion — 在重新解码/整篇结构变化时递增
let activeIdState = $state(null);
let listVersion = $state(0);
let activeRowState = $state(0);
let contentVersion = $state(0);
let structureVersion = $state(0);
const closeListeners = [];

function syncActiveSignals() {
  const nextId = registry.activeId();
  if (activeIdState !== nextId) activeIdState = nextId;
  const doc = nextId ? registry.getById(nextId) : null;
  const nextRow = doc ? (doc.activeRowIndex ?? 0) : 0;
  if (activeRowState !== nextRow) activeRowState = nextRow;
}

export const documentsStore = {
  /** 注册关闭文档后的资源回收回调（proof/history/mt 缓存回收） */
  onClose(fn) {
    if (typeof fn === 'function' && !closeListeners.includes(fn)) closeListeners.push(fn);
    return () => {
      const idx = closeListeners.indexOf(fn);
      if (idx >= 0) closeListeners.splice(idx, 1);
    };
  },

  /** 文档列表（仅订阅 listVersion） */
  get list() {
    void listVersion;
    return registry.list();
  },

  /** 列表与文档元数据修订号（供 TopBar / StatusBar 等订阅脏态、编码、校对开关变化） */
  get listVersion() {
    return listVersion;
  },

  /** 当前活动文档（订阅 activeIdState + contentVersion + structureVersion） */
  get active() {
    void activeIdState;
    void contentVersion;
    void structureVersion;
    return registry.getActive();
  },

  /** 当前活动文档 ID（仅订阅 activeIdState —— 不会因打字或切行触发！） */
  get activeId() {
    return activeIdState;
  },

  /** 当前活动文档的聚焦行号（仅订阅 activeIdState + activeRowState） */
  get activeRowIndex() {
    void activeIdState;
    return activeRowState;
  },

  /** 内容修订号（仅文本或校对状态变化时递增） */
  get contentVersion() {
    return contentVersion;
  },

  /** 结构修订号（重新解码/替换整篇段落数组时递增） */
  get structureVersion() {
    return structureVersion;
  },

  /** 不建立任何响应式依赖，安全读取当前活动文档引用（供仅订阅 activeId 的副作用使用） */
  getActiveRaw() {
    return registry.getActive();
  },

  getById(id) {
    void listVersion;
    return registry.getById(id);
  },

  get anyDirty() {
    void listVersion;
    return registry.anyDirty();
  },

  get canUndo() {
    void listVersion;
    void contentVersion;
    const id = registry.activeId();
    return id ? registry.canUndo(id) : false;
  },

  get canRedo() {
    void listVersion;
    void contentVersion;
    const id = registry.activeId();
    return id ? registry.canRedo(id) : false;
  },

  open(input) {
    const res = registry.openSession(input);
    syncActiveSignals();
    listVersion += 1;
    contentVersion += 1;
    return res;
  },

  activate(id) {
    const prev = registry.activeId();
    const ok = registry.activate(id);
    if (ok && prev !== id) {
      syncActiveSignals();
      listVersion += 1;
    }
    return ok;
  },

  reorder(id, toIndex) {
    const ok = registry.reorderSession(id, toIndex);
    if (ok) listVersion += 1;
    return ok;
  },

  sortByName() {
    const ok = registry.sortSessions();
    if (ok) listVersion += 1;
    return ok;
  },

  close(id) {
    const removed = registry.closeSession(id);
    if (removed) {
      syncActiveSignals();
      listVersion += 1;
      contentVersion += 1;
      for (const fn of closeListeners) {
        try { fn(removed); } catch (e) { /* 忽略清理异常 */ }
      }
    }
    return removed;
  },

  editRow(id, rowIndex, patch, opts) {
    const doc = registry.getById(id);
    const wasDirty = !!doc?.dirty;
    const ok = registry.editRow(id, rowIndex, patch, opts);
    if (ok) {
      contentVersion += 1;
      if (!wasDirty || opts?.recordUndo) listVersion += 1;
    }
    return ok;
  },

  pushUndo(id, rowIndices, opts) {
    const ok = registry.pushUndo(id, rowIndices, opts);
    if (ok) listVersion += 1;
    return ok;
  },

  bumpRevision(id) {
    const rev = registry.bumpRevision(id);
    if (rev) contentVersion += 1;
    return rev;
  },

  notify() {
    contentVersion += 1;
    listVersion += 1;
  },

  notifyStructure() {
    structureVersion += 1;
    contentVersion += 1;
    listVersion += 1;
  },

  notifyMeta() {
    listVersion += 1;
  },

  undo(id = registry.activeId()) {
    const ok = id ? registry.undo(id) : false;
    if (ok) {
      contentVersion += 1;
      listVersion += 1;
    }
    return ok;
  },

  redo(id = registry.activeId()) {
    const ok = id ? registry.redo(id) : false;
    if (ok) {
      contentVersion += 1;
      listVersion += 1;
    }
    return ok;
  },

  markDirty(id, dirty = true) {
    const doc = registry.getById(id);
    const prev = !!doc?.dirty;
    const ok = registry.markDirty(id, dirty);
    if (ok && prev !== !!dirty) {
      listVersion += 1;
    }
    return ok;
  },

  setEditorAnchor(id, anchor) {
    const doc = registry.getById(id);
    const prevRow = doc ? doc.activeRowIndex : -1;
    const ok = registry.setEditorAnchor(id, anchor);
    if (ok && id === registry.activeId() && Number.isInteger(anchor?.activeRowIndex) && anchor.activeRowIndex !== prevRow) {
      activeRowState = anchor.activeRowIndex;
    }
    return ok;
  },
};
