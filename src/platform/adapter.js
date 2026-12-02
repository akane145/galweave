// src/platform/adapter.js — 统一平台与存储适配层（桌面 Tauri / 浏览器单文件 / 记录包隔离）
//
// 职责：
//   1. 为上层状态与服务提供统一文件/目录/键值存储接口，隔离 Tauri 与浏览器实现细节；
//   2. 严格维护记录包（record:<uuid>）命名空间隔离，绝不写回用户真实项目目录或覆写全局术语表；
//   3. 支持依赖注入（createPlatformAdapter(overrides)），让纯逻辑单测无需真实文件系统或 WebView。

import * as fsx from '../core/fs.js';

/** 规范化路径分隔符，保留合法尾部空格与盘根（C:/ 或 /），其余路径去尾部多余斜杠 */
export function normalizePath(p) {
  if (!p) return '';
  const unified = String(p).replace(/\\/g, '/');
  if (unified === '/' || /^[A-Za-z]:\/+$/.test(unified)) {
    return unified.startsWith('/') ? '/' : `${unified.slice(0, 2)}/`;
  }
  return unified.replace(/\/+$/, '');
}

/** 从文件路径提取所在目录（无路径返回 null，盘根文件返回 C:/ 或 /） */
export function dirnameOf(filePath) {
  const norm = normalizePath(filePath);
  if (!norm) return null;
  const idx = norm.lastIndexOf('/');
  if (idx < 0) return null;
  if (idx === 0) return '/';
  const head = norm.slice(0, idx);
  if (/^[A-Za-z]:$/.test(head)) return `${head}/`;
  return head;
}

/** 判断存储键是否属于跨设备记录包隔离命名空间 */
export function isRecordNamespace(key) {
  return typeof key === 'string' && key.startsWith('record:');
}

/**
 * 解析当前文档的存储命名空间与项目目录。
 * 优先级：recordKey（隔离命名空间） > 桌面绝对路径 > 浏览器文件名。
 *
 * @param {{ path?: string|null, name?: string, canonicalDoc?: boolean, recordKey?: string }} doc
 * @param {boolean} desktop
 * @returns {{ mode: 'record'|'desktop'|'browser', stateKey: string, projectDir: string|null, portableKey: string }}
 */
export function resolveStorageNamespace(doc, desktop) {
  const d = doc || {};
  if (d.recordKey) {
    const portableKey = isRecordNamespace(d.recordKey) ? d.recordKey : `record:${d.recordKey}`;
    return {
      mode: 'record',
      stateKey: portableKey,
      projectDir: null,
      portableKey,
    };
  }
  const suffix = d.canonicalDoc ? '.canonical' : '';
  if (desktop && d.path) {
    const norm = normalizePath(d.path);
    return {
      mode: 'desktop',
      stateKey: norm + suffix,
      projectDir: dirnameOf(norm),
      portableKey: '',
    };
  }
  const browserKey = (d.key && d.key.startsWith('browser-dir:') ? d.key : '')
    || d.relPath
    || (d.key && d.key !== d.name ? d.key : d.name)
    || '';
  return {
    mode: 'browser',
    stateKey: browserKey + suffix,
    projectDir: null,
    portableKey: '',
  };
}

/**
 * 创建平台适配器实例。生产代码使用默认单例 `platform`；测试可注入 mock 依赖。
 */
export function createPlatformAdapter(overrides = {}) {
  const io = {
    isTauri: fsx.isTauri,
    readFileSource: fsx.readFileSource,
    writeFileSource: fsx.writeFileSource,
    writeBrowserFile: fsx.writeBrowserFile,
    pickBrowserFile: fsx.pickBrowserFile,
    pickBrowserDir: fsx.pickBrowserDir,
    listBrowserDir: fsx.listBrowserDir,
    listDirTree: fsx.listDirTree,
    fileStat: fsx.fileStat,
    fileMeta: fsx.fileMeta,
    readTextFileSource: fsx.readTextFileSource,
    writeTextFileSource: fsx.writeTextFileSource,
    readFileB64: fsx.readFileB64,
    readAppFile: fsx.readAppFile,
    writeAppFile: fsx.writeAppFile,
    removeFileSource: fsx.removeFile,
    downloadText: fsx.downloadText,
    downloadTextWithDialog: fsx.downloadTextWithDialog,
    openFileDialog: fsx.openFileDialog,
    openFilesDialog: fsx.openFilesDialog,
    pickDirDialog: fsx.pickDirDialog,
    saveFileDialog: fsx.saveFileDialog,
    getAppDir: fsx.getAppDir,
    loadState: fsx.savedState,
    saveState: fsx.saveState,
    clearState: fsx.removeSavedState,
    kvGet: fsx.kvGet,
    kvPut: fsx.kvPut,
    kvDel: fsx.kvDel,
    ...overrides,
  };

  return {
    isDesktop() {
      return !!io.isTauri();
    },

    namespaceFor(doc) {
      return resolveStorageNamespace(doc, !!io.isTauri());
    },

    readFile(source) {
      return io.readFileSource(source);
    },

    writeFile(path, content, displayName, opts) {
      return io.writeFileSource(path, content, displayName, opts);
    },

    writeBrowserFile(content, displayName, opts) {
      return io.writeBrowserFile(content, displayName, opts);
    },

    fileStat(path) {
      return io.fileStat(path);
    },

    fileMeta(path) {
      return io.fileMeta(path);
    },

    listDir(dirPath) {
      return io.listDirTree(dirPath);
    },

    pickBrowserFile() {
      return io.pickBrowserFile();
    },

    pickBrowserDir() {
      return io.pickBrowserDir();
    },

    listBrowserDir(dirHandle) {
      return io.listBrowserDir(dirHandle);
    },

    readTextFile(path) {
      return io.readTextFileSource(path);
    },

    writeTextFile(path, content, opts) {
      return io.writeTextFileSource(path, content, opts);
    },

    readFileB64(path) {
      return io.readFileB64(path);
    },

    readAppFile(name) {
      return io.readAppFile(name);
    },

    writeAppFile(name, content) {
      return io.writeAppFile(name, content);
    },

    removeFile(path) {
      return io.removeFileSource(path);
    },

    downloadText(content, filename) {
      return io.downloadText(content, filename);
    },

    downloadTextWithDialog(content, filename, defaultDir, writeOpts) {
      return io.downloadTextWithDialog(content, filename, defaultDir, writeOpts);
    },

    openFileDialog(filters) {
      return io.openFileDialog(filters);
    },

    openFilesDialog(filters) {
      return io.openFilesDialog(filters);
    },

    pickDirDialog() {
      return io.pickDirDialog();
    },

    saveFileDialog(suggestedName, defaultDir, filters) {
      return io.saveFileDialog(suggestedName, defaultDir, filters);
    },

    getAppDir() {
      return io.getAppDir();
    },

    loadProgress(doc) {
      const ns = resolveStorageNamespace(doc, !!io.isTauri());
      if (!ns.stateKey) return Promise.resolve(null);
      return io.loadState(ns.stateKey);
    },

    saveProgress(doc, paras) {
      const ns = resolveStorageNamespace(doc, !!io.isTauri());
      if (!ns.stateKey) return Promise.resolve();
      return io.saveState(ns.stateKey, paras);
    },

    clearProgress(doc) {
      const ns = resolveStorageNamespace(doc, !!io.isTauri());
      if (!ns.stateKey) return Promise.resolve();
      return io.clearState(ns.stateKey);
    },

    kvGet(key) {
      return io.kvGet(key);
    },

    kvPut(key, value) {
      return io.kvPut(key, value);
    },

    kvDel(key) {
      return io.kvDel(key);
    },
  };
}

export const platform = createPlatformAdapter();
