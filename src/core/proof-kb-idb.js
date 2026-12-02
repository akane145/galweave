// src/core/proof-kb-idb.js — 浏览器单文件形态专用译注库 IndexedDB 存储层
//
// 设计约束：
//   1. 独立数据库 `galweave_proof_kb_v1`，绝不复用会吞异常的旧 `fs.js:kvPut`；
//   2. 按 UUID 逐条存储 + 单调递增全局 revision 序列（删除重建同 UUID 绝不复用旧版本号）；
//   3. 全部读写在单个事务内完成，统一处理 onabort/onerror 并关闭连接释放句柄。

const DB_NAME = 'galweave_proof_kb_v1';
const DB_VERSION = 1;
const STORE_ENTRIES = 'entries';
const STORE_META = 'meta';
const REV_SEQ_KEY = '__rev_seq__';

function openKbDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前环境不支持 IndexedDB 本地存储'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_ENTRIES)) {
        db.createObjectStore(STORE_ENTRIES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('无法打开译注库数据库'));
  });
}

function makeConflictError(message) {
  const err = new Error(message || 'KB_CONFLICT: 该译注已被其他窗口修改，请刷新后重试');
  err.code = 'KB_CONFLICT';
  return err;
}

function allocMonotonicRev(metaStore, entriesStore, minRev, cb, onErr) {
  const req = metaStore.get(REV_SEQ_KEY);
  req.onerror = () => onErr(req.error || new Error('读取版本序列失败'));
  req.onsuccess = () => {
    const commitWithBase = (baseCur) => {
      const next = Math.max(baseCur, minRev - 1) + 1;
      const put = metaStore.put(next, REV_SEQ_KEY);
      put.onerror = () => onErr(put.error || new Error('更新版本序列失败'));
      put.onsuccess = () => cb(next);
    };
    if (Number.isInteger(req.result)) {
      commitWithBase(req.result);
      return;
    }
    // 旧库升级且序列键尚未初始化时，按已有条目最大 revision 预热序列，防止首删旧 rev.1 后重建复用 rev.1
    const allReq = entriesStore.getAll();
    allReq.onerror = () => onErr(allReq.error || new Error('预热版本序列失败'));
    allReq.onsuccess = () => {
      let maxRev = 0;
      for (const item of Array.isArray(allReq.result) ? allReq.result : []) {
        if (Number.isInteger(item?.revision) && item.revision > maxRev) maxRev = item.revision;
      }
      commitWithBase(maxRev);
    };
  };
}

export async function idbListKbEntries() {
  const db = await openKbDb();
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      try { db.close(); } catch { /* ignore */ }
      fn(val);
    };
    const tx = db.transaction(STORE_ENTRIES, 'readonly');
    const req = tx.objectStore(STORE_ENTRIES).getAll();
    let result = [];
    req.onsuccess = () => { result = Array.isArray(req.result) ? req.result : []; };
    req.onerror = () => done(reject, req.error || new Error('读取译注库失败'));
    tx.oncomplete = () => done(resolve, result);
    tx.onerror = () => done(reject, tx.error || new Error('读取译注库事务失败'));
    tx.onabort = () => done(reject, tx.error || new Error('读取译注库事务中止'));
  });
}

export async function idbSaveKbEntry(entry, expectedRevision = null) {
  const db = await openKbDb();
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      try { db.close(); } catch { /* ignore */ }
      fn(val);
    };
    const tx = db.transaction([STORE_ENTRIES, STORE_META], 'readwrite');
    const store = tx.objectStore(STORE_ENTRIES);
    const metaStore = tx.objectStore(STORE_META);
    let saved = null;
    const getReq = store.get(entry.id);
    getReq.onerror = () => done(reject, getReq.error || new Error('校验译注版本失败'));
    getReq.onsuccess = () => {
      const existing = getReq.result || null;
      let minRev = 1;
      if (expectedRevision === null || expectedRevision === undefined) {
        if (existing) {
          tx.abort();
          done(reject, makeConflictError('KB_CONFLICT: 译注库中已存在同 ID 条目'));
          return;
        }
      } else {
        if (!existing || existing.revision !== expectedRevision) {
          tx.abort();
          done(reject, makeConflictError('KB_CONFLICT: 该译注已被其他标签页修改或删除，请刷新后重试'));
          return;
        }
        minRev = existing.revision + 1;
      }
      allocMonotonicRev(
        metaStore,
        store,
        minRev,
        (nextRev) => {
          saved = { ...entry, revision: nextRev };
          const putReq = store.put(saved);
          putReq.onerror = () => done(reject, putReq.error || new Error('写入译注失败'));
        },
        (err) => {
          tx.abort();
          done(reject, err);
        },
      );
    };
    tx.oncomplete = () => done(resolve, saved);
    tx.onerror = () => done(reject, tx.error || new Error('保存译注事务失败'));
    tx.onabort = () => done(reject, tx.error || new Error('保存译注事务被中止'));
  });
}

export async function idbDeleteKbEntry(id, expectedRevision = null) {
  const db = await openKbDb();
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      try { db.close(); } catch { /* ignore */ }
      fn(val);
    };
    const tx = db.transaction([STORE_ENTRIES, STORE_META], 'readwrite');
    const store = tx.objectStore(STORE_ENTRIES);
    const metaStore = tx.objectStore(STORE_META);
    let deleted = false;
    const getReq = store.get(id);
    getReq.onerror = () => done(reject, getReq.error || new Error('读取待删除译注失败'));
    getReq.onsuccess = () => {
      const existing = getReq.result || null;
      if (!existing) {
        deleted = false;
        return;
      }
      if (expectedRevision !== null && expectedRevision !== undefined && existing.revision !== expectedRevision) {
        tx.abort();
        done(reject, makeConflictError('KB_CONFLICT: 该译注已被修改，已中止删除，请刷新后重试'));
        return;
      }
      allocMonotonicRev(
        metaStore,
        store,
        existing.revision || 1,
        () => {
          deleted = true;
          store.delete(id);
        },
        (err) => {
          tx.abort();
          done(reject, err);
        },
      );
    };
    tx.oncomplete = () => done(resolve, deleted);
    tx.onerror = () => done(reject, tx.error || new Error('删除译注事务失败'));
    tx.onabort = () => done(reject, tx.error || new Error('删除译注事务被中止'));
  });
}

export async function idbBatchUpsertKbEntries(entries = [], { skipExisting = false } = {}) {
  const db = await openKbDb();
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      try { db.close(); } catch { /* ignore */ }
      fn(val);
    };
    const tx = db.transaction([STORE_ENTRIES, STORE_META], 'readwrite');
    const store = tx.objectStore(STORE_ENTRIES);
    const metaStore = tx.objectStore(STORE_META);
    let inserted = 0;
    let updated = 0;
    let skipped = 0;
    let idx = 0;

    const step = () => {
      if (idx >= entries.length) return;
      const item = entries[idx++];
      const getReq = store.get(item.id);
      getReq.onerror = () => done(reject, getReq.error || new Error('批量导入校验失败'));
      getReq.onsuccess = () => {
        const existing = getReq.result || null;
        if (existing && skipExisting) {
          skipped += 1;
          step();
          return;
        }
        const minRev = existing ? (existing.revision || 0) + 1 : 1;
        allocMonotonicRev(
          metaStore,
          store,
          minRev,
          (nextRev) => {
            if (existing) updated += 1;
            else inserted += 1;
            const putReq = store.put({ ...item, revision: nextRev });
            putReq.onerror = () => done(reject, putReq.error || new Error('批量写入译注失败'));
            putReq.onsuccess = () => step();
          },
          (err) => {
            tx.abort();
            done(reject, err);
          },
        );
      };
    };

    if (entries.length > 0) step();
    tx.oncomplete = () => done(resolve, { inserted, updated, skipped });
    tx.onerror = () => done(reject, tx.error || new Error('批量导入事务失败'));
    tx.onabort = () => done(reject, tx.error || new Error('批量导入事务中止（可能超出存储配额）'));
  });
}

export async function idbBatchSaveConditionalKbEntries(items = []) {
  const db = await openKbDb();
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      try { db.close(); } catch { /* ignore */ }
      fn(val);
    };
    const tx = db.transaction([STORE_ENTRIES, STORE_META], 'readwrite');
    const store = tx.objectStore(STORE_ENTRIES);
    const metaStore = tx.objectStore(STORE_META);
    let inserted = 0;
    let updated = 0;
    let skipped = 0;
    let idx = 0;

    const step = () => {
      if (idx >= items.length) return;
      const { entry, expectedRevision } = items[idx++];
      const getReq = store.get(entry.id);
      getReq.onerror = () => done(reject, getReq.error || new Error('导回校验失败'));
      getReq.onsuccess = () => {
        const existing = getReq.result || null;
        let minRev = 1;
        if (expectedRevision === null || expectedRevision === undefined) {
          if (existing) {
            skipped += 1;
            step();
            return;
          }
        } else {
          if (!existing || existing.revision !== expectedRevision) {
            skipped += 1;
            step();
            return;
          }
          minRev = existing.revision + 1;
        }
        allocMonotonicRev(
          metaStore,
          store,
          minRev,
          (nextRev) => {
            if (existing) updated += 1;
            else inserted += 1;
            const putReq = store.put({ ...entry, revision: nextRev });
            putReq.onerror = () => done(reject, putReq.error || new Error('导回写入失败'));
            putReq.onsuccess = () => step();
          },
          (err) => {
            tx.abort();
            done(reject, err);
          },
        );
      };
    };

    if (items.length > 0) step();
    tx.oncomplete = () => done(resolve, { inserted, updated, skipped });
    tx.onerror = () => done(reject, tx.error || new Error('导回事务失败'));
    tx.onabort = () => done(reject, tx.error || new Error('导回事务中止'));
  });
}

export async function idbGetKbMeta(key) {
  const db = await openKbDb();
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      try { db.close(); } catch { /* ignore */ }
      fn(val);
    };
    const tx = db.transaction(STORE_META, 'readonly');
    const req = tx.objectStore(STORE_META).get(key);
    let result;
    req.onsuccess = () => { result = req.result; };
    req.onerror = () => done(reject, req.error || new Error('读取译注库偏好失败'));
    tx.oncomplete = () => done(resolve, result);
    tx.onerror = () => done(reject, tx.error || new Error('读取译注库偏好事务失败'));
    tx.onabort = () => done(reject, tx.error || new Error('读取译注库偏好事务中止'));
  });
}

export async function idbSetKbMeta(key, value) {
  const db = await openKbDb();
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      try { db.close(); } catch { /* ignore */ }
      fn(val);
    };
    const tx = db.transaction(STORE_META, 'readwrite');
    tx.objectStore(STORE_META).put(value, key);
    tx.oncomplete = () => done(resolve, true);
    tx.onerror = () => done(reject, tx.error || new Error('写入译注库偏好失败'));
    tx.onabort = () => done(reject, tx.error || new Error('写入译注库偏好事务中止'));
  });
}
