// src/state/project.svelte.js — 左侧项目抽屉目录树与最近文件状态

import { parseScriptProgress, SCRIPT_PROGRESS_EXT_RE, summarizeParsedParas } from '../core/project-progress.js';
import { normalizePath, platform } from '../platform/adapter.js';
import { parseScriptText } from '../services/document-codec.js';
import { toast } from './toast.svelte.js';

export const projectState = $state({
  folderName: '',
  folderPath: null,
  browserDirHandle: null,
  browserProjectId: '',
  entries: [], // [{ name, relPath?, projectId?, path?, handle?, kind: 'directory'|'file', depth }]
  loading: false,
  fileProgress: {},
  scanning: false,
  scanDone: 0,
  scanTotal: 0,
  recentFiles: [], // [{ name, path, openedAt }]
});

const RECENT_KEY = 'galweave_v6_recent_v1';
const FOLDER_HANDLES_KEY = 'browser-folder-handles-v1';
let folderReqSeq = 0;
let scanReqSeq = 0;
let knownBrowserFolders = []; // [{ id, handle }]
let folderHandlesLoaded = false;
const SIDECAR_RE = /\.(?:progress|proof|galweave)\.json$/i;

async function ensureKnownBrowserFolders() {
  if (folderHandlesLoaded) return knownBrowserFolders;
  folderHandlesLoaded = true;
  try {
    const stored = await platform.kvGet(FOLDER_HANDLES_KEY);
    if (Array.isArray(stored)) {
      knownBrowserFolders = stored.filter((item) => item && typeof item.id === 'string' && item.handle);
    }
  } catch { /* 忽略不支持结构化克隆句柄的环境 */ }
  return knownBrowserFolders;
}

async function persistKnownBrowserFolders() {
  try {
    await platform.kvPut(FOLDER_HANDLES_KEY, knownBrowserFolders);
  } catch { /* 忽略持久化异常 */ }
}

function newUniqueFolderId(folderName, rawEntries) {
  const base = stableFolderId(folderName, rawEntries);
  const nonce = typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID().slice(0, 8)
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return `${base}-${nonce}`;
}

function stableFolderId(folderName, rawEntries) {
  const paths = (Array.isArray(rawEntries) ? rawEntries : [])
    .map((e) => `${e.kind || 'file'}:${normalizePath(e.relPath || e.name || '')}`)
    .sort()
    .slice(0, 500)
    .join('\n');
  let h = 2166136261;
  const input = `${folderName || 'root'}\n${paths}`;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const safeName = String(folderName || 'root').replace(/[^\w\u4e00-\u9fa5.-]/g, '_').slice(0, 32) || 'root';
  return `dir-${safeName}-${(h >>> 0).toString(36)}`;
}

export function progressKeyForEntry(ent) {
  const key = normalizePath(ent.path || ent.relPath);
  return ent.path && /^(?:[A-Za-z]:\/|\/\/)/.test(key) ? key.toLowerCase() : key;
}

export function findOpenProjectDocument(entry, openDocs) {
  const key = progressKeyForEntry(entry);
  if (!key) return undefined;
  const projectPrefix = entry.projectId && `browser-dir:${entry.projectId}/`;
  return openDocs.find((doc) => {
    if (doc.recordKey || Boolean(doc.path) !== Boolean(entry.path)) return false;
    if (projectPrefix && doc.key?.startsWith('browser-dir:') && !doc.key.startsWith(projectPrefix)) return false;
    return progressKeyForEntry(doc) === key;
  });
}

function resetProjectProgress() {
  scanReqSeq++;
  projectState.fileProgress = {};
  projectState.scanning = false;
  projectState.scanDone = 0;
  projectState.scanTotal = 0;
}

export async function scanProjectProgress({ maxFiles = 120, openDocs = [] } = {}) {
  const reqId = ++scanReqSeq;
  const entries = projectState.entries.filter((ent) => ent.kind === 'file'
    && SCRIPT_PROGRESS_EXT_RE.test(ent.name) && !SIDECAR_RE.test(ent.name))
    .slice(0, Math.max(0, maxFiles));
  projectState.fileProgress = {};
  projectState.scanning = entries.length > 0;
  projectState.scanDone = 0;
  projectState.scanTotal = entries.length;

  let offlineRules = [];
  try {
    const fw = await import('./format-wizard.svelte.js');
    if (!fw.formatWizardState.loaded) await fw.loadOfflineFormatRules();
    offlineRules = fw.formatWizardState.rules || [];
  } catch { /* 忽略离线规则加载异常 */ }
  if (reqId !== scanReqSeq) return;
  const parseWithRules = (text) => parseScriptText(text, offlineRules);

  try {
    for (const entry of entries) {
      const key = progressKeyForEntry(entry);
      let stats = null;
      try {
        const doc = findOpenProjectDocument(entry, openDocs);
        if (doc) {
          stats = summarizeParsedParas(doc.paras);
        } else if (key) {
          const source = entry.path ? { path: entry.path } : await entry.handle.getFile();
          if (reqId !== scanReqSeq) return;
          const result = await platform.readFile(source);
          if (reqId !== scanReqSeq) return;
          stats = parseScriptProgress(result?.content || '', entry.name, { parse: parseWithRules });
        }
      } catch { /* 单个文件读取失败时继续扫描 */ }
      if (reqId !== scanReqSeq) return;
      if (stats) projectState.fileProgress[key] = stats;
      projectState.scanDone++;
      if (projectState.scanDone % 6 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (reqId !== scanReqSeq) return;
      }
    }
  } finally {
    if (reqId === scanReqSeq) projectState.scanning = false;
  }
}

export function loadRecentFiles() {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    if (Array.isArray(raw)) {
      projectState.recentFiles = raw.filter((x) => x && x.name).slice(0, 10);
    }
  } catch (e) { /* 忽略损坏记录 */ }
}

export function rememberRecentFile({ name, path }) {
  if (!name) return;
  const item = { name, path: path || null, openedAt: Date.now() };
  const key = path || name;
  projectState.recentFiles = [
    item,
    ...projectState.recentFiles.filter((x) => (x.path || x.name) !== key),
  ].slice(0, 10);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(projectState.recentFiles));
    } catch (e) { /* 忽略配额错误 */ }
  }
}

export async function pickProjectFolder() {
  const reqId = ++folderReqSeq;
  projectState.loading = true;
  try {
    if (platform.isDesktop()) {
      const dirPath = await platform.pickDirDialog();
      if (!dirPath || reqId !== folderReqSeq) return false;
      const entries = await platform.listDir(dirPath);
      if (reqId !== folderReqSeq) return false;
      resetProjectProgress();
      projectState.folderPath = dirPath;
      projectState.browserDirHandle = null;
      projectState.browserProjectId = '';
      projectState.folderName = dirPath.split(/[\\/]/).pop() || dirPath;
      projectState.entries = Array.isArray(entries) ? entries : [];
      toast.success(`已载入项目目录：${projectState.folderName}`);
      return true;
    }

    const dirHandle = await platform.pickBrowserDir();
    if (!dirHandle || reqId !== folderReqSeq) return false;
    const rawEntries = await platform.listBrowserDir(dirHandle);
    if (reqId !== folderReqSeq) return false;
    await ensureKnownBrowserFolders();
    let matchedKnownId = '';
    for (const item of knownBrowserFolders) {
      if (item.handle === dirHandle) {
        matchedKnownId = item.id;
        break;
      }
      if (item.handle && typeof dirHandle.isSameEntry === 'function') {
        try {
          if (await dirHandle.isSameEntry(item.handle)) {
            matchedKnownId = item.id;
            break;
          }
        } catch { /* 忽略句柄比对失败 */ }
      }
    }
    if (reqId !== folderReqSeq) return false;
    let projectId = matchedKnownId;
    if (!projectId) {
      projectId = newUniqueFolderId(dirHandle.name || 'root', rawEntries);
      knownBrowserFolders.push({ id: projectId, handle: dirHandle });
      await persistKnownBrowserFolders();
    }
    const entries = (Array.isArray(rawEntries) ? rawEntries : []).map((e) => ({
      ...e,
      relPath: e.relPath || e.name,
      projectId,
    }));
    resetProjectProgress();
    projectState.folderPath = null;
    projectState.browserDirHandle = dirHandle;
    projectState.browserProjectId = projectId;
    projectState.folderName = dirHandle.name || '已选目录';
    projectState.entries = entries;
    toast.success(`已载入目录：${projectState.folderName}`);
    return true;
  } catch (e) {
    if (reqId === folderReqSeq) {
      toast.error(e?.message || '打开项目目录失败');
    }
    return false;
  } finally {
    if (reqId === folderReqSeq) projectState.loading = false;
  }
}
