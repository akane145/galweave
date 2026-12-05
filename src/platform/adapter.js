// src/platform/adapter.js — 统一平台与存储适配层（桌面 Tauri / 浏览器单文件 / 记录包隔离）
//
// 职责：
//   1. 为上层状态与服务提供统一文件/目录/键值存储接口，隔离 Tauri 与浏览器实现细节；
//   2. 严格维护记录包（record:<uuid>）命名空间隔离，绝不写回用户真实项目目录或覆写全局术语表；
//   3. 支持依赖注入（createPlatformAdapter(overrides)），让纯逻辑单测无需真实文件系统或 WebView。

import * as fsx from '../core/fs.js';
import { ancestorDirs, dirnameOf, isPathInsideDir, normalizePath, resolveProjectRootForPath } from '../core/project-root.js';

export { dirnameOf, normalizePath };

const PROJECT_ANCHORS = ['glossary.json', '.galweave/tm.json', '.galweave/project.json'];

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
export function resolveStorageNamespace(doc, desktop, opts = {}) {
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
      projectDir: resolveProjectRootForPath(norm, {
        openFolderPath: opts.projectRoot ?? d.projectRoot,
        probedRoot: opts.probedRoot ?? d.probedRoot,
      }),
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
    readSavedStateReadOnly: fsx.readSavedStateReadOnly,
    readProofStateReadOnly: fsx.readProofStateReadOnly,
    saveState: fsx.saveState,
    clearState: fsx.removeSavedState,
    kvGet: fsx.kvGet,
    kvPut: fsx.kvPut,
    kvDel: fsx.kvDel,
    ...overrides,
  };

  let activeProjectRootGetter;
  const probedRoots = new Map();
  const pendingProbes = new Map();

  function projectRootFor(doc, opts) {
    return opts?.projectRoot ?? doc?.projectRoot ?? activeProjectRootGetter?.(doc);
  }

  function namespaceFor(doc, opts) {
    const desktop = !!io.isTauri();
    if (!desktop || !doc?.path || doc.recordKey) return resolveStorageNamespace(doc, desktop, opts);
    return resolveStorageNamespace(doc, desktop, {
      projectRoot: projectRootFor(doc, opts),
      probedRoot: opts?.probedRoot ?? doc.probedRoot ?? probedRoots.get(dirnameOf(doc.path)),
    });
  }

  function sidecarKey(docOrKey) {
    if (typeof docOrKey !== 'string') return namespaceFor(docOrKey).stateKey;
    return io.isTauri() && fsx.isAbsPath(docOrKey) ? normalizePath(docOrKey) : docOrKey;
  }

  async function findProjectAnchor(dir) {
    for (const ancestor of ancestorDirs(dir)) {
      const prefix = ancestor.endsWith('/') ? ancestor : `${ancestor}/`;
      const metadata = await Promise.allSettled(PROJECT_ANCHORS.map(async (anchor) => io.fileMeta(prefix + anchor)));
      if (metadata.some((result) => result.status === 'fulfilled' && result.value?.exists)) return ancestor;
    }
    return null;
  }

  function probeProjectRoot(filePath) {
    if (!io.isTauri() || !fsx.isAbsPath(filePath)) return Promise.resolve(null);
    const dir = dirnameOf(filePath);
    if (!pendingProbes.has(dir)) {
      const pending = findProjectAnchor(dir).then((root) => {
        if (root) probedRoots.set(dir, root);
        else probedRoots.delete(dir);
        return root;
      }).finally(() => pendingProbes.delete(dir));
      pendingProbes.set(dir, pending);
    }
    return pendingProbes.get(dir);
  }

  return {
    isDesktop() {
      return !!io.isTauri();
    },

    namespaceFor,
    probeProjectRoot,

    setActiveProjectRootGetter(getter) {
      activeProjectRootGetter = getter;
    },

    async resolveProjectNamespace(doc) {
      const ns = namespaceFor(doc);
      if (ns.mode === 'desktop' && !isPathInsideDir(doc.path, projectRootFor(doc))
        && !isPathInsideDir(doc.path, doc.probedRoot) && !probedRoots.has(dirnameOf(doc.path))) {
        await probeProjectRoot(doc.path);
        return namespaceFor(doc);
      }
      return ns;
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

    readProgressReadOnly(docOrKey) {
      const key = sidecarKey(docOrKey);
      return key ? io.readSavedStateReadOnly(key) : Promise.resolve(null);
    },

    readProofReadOnly(docOrKey) {
      const key = sidecarKey(docOrKey);
      return key ? io.readProofStateReadOnly(key) : Promise.resolve(null);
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
