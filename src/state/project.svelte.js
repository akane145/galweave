// src/state/project.svelte.js — 左侧项目抽屉目录树与最近文件状态

import { dirnameOf, normalizePath, relativeProjectPath } from '../core/project-root.js';
import { parseImportedFormatRules, sameOfflineRule } from '../core/offline-formats.js';
import { platform } from '../platform/adapter.js';
import {
  listProjectScriptEntries,
  scanProjectScripts,
} from '../services/project-indexer.js';
import { documentsStore } from './documents.svelte.js';
import { toast } from './toast.svelte.js';

export {
  findOpenProjectDocument,
  projectEntryKey as progressKeyForEntry,
} from '../services/project-indexer.js';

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

export function getActiveProjectRoot() {
  return projectState.folderPath || '';
}

platform.setActiveProjectRootGetter(getActiveProjectRoot);

export function listProjectSubDirs() {
  const dirs = Object.create(null);
  for (const entry of projectState.entries) {
    const relPath = normalizePath(entry.relPath);
    let dir = entry.kind === 'directory' ? relPath : dirnameOf(relPath);
    while (dir && dir !== '/' && !dirs[dir]) {
      dirs[dir] = true;
      dir = dirnameOf(dir);
    }
  }
  return Object.keys(dirs).sort();
}

const RECENT_KEY = 'galweave_v6_recent_v1';
const FOLDER_HANDLES_KEY = 'browser-folder-handles-v1';
let folderReqSeq = 0;
let scanReqSeq = 0;
let knownBrowserFolders = []; // [{ id, handle }]
let folderHandlesLoaded = false;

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

function resetProjectProgress() {
  scanReqSeq++;
  projectState.fileProgress = {};
  projectState.scanning = false;
  projectState.scanDone = 0;
  projectState.scanTotal = 0;
}

export function projectFormatRulesPath(root = getActiveProjectRoot()) {
  return root && platform.isDesktop() ? `${root.replace(/[\\/]+$/, '')}/.galweave/formats.json` : '';
}

export async function readProjectFormatRules(path = projectFormatRulesPath()) {
  if (!path) return { rules: [], stat: null };
  const meta = await platform.fileMeta(path);
  if (meta?.exists === false) return { rules: [], stat: meta };
  const { content, stat, lossy } = await platform.readFile({ path, encoding: 'utf-8' });
  if (lossy) throw new Error('项目规则文件须使用 UTF-8 编码');
  return { ...parseImportedFormatRules(content.replace(/^\uFEFF/, ''), { allowEmpty: true }), stat };
}

export async function loadProjectOfflineRules(root = getActiveProjectRoot()) {
  const project = await readProjectFormatRules(projectFormatRulesPath(root)).catch(() => ({ rules: [] }));
  let global = [];
  try {
    const fw = await import('./format-wizard.svelte.js');
    global = fw.formatWizardState.loaded ? fw.formatWizardState.rules : await fw.loadOfflineFormatRules();
  } catch { /* 项目规则仍可使用 */ }
  return [...project.rules, ...global.filter(rule => !project.rules.some(local => sameOfflineRule(local, rule)))];
}

export async function scanProjectProgress({ maxFiles = 200, openDocs = documentsStore.list } = {}) {
  const reqId = ++scanReqSeq;
  const folderPath = projectState.folderPath;
  const entries = listProjectScriptEntries(projectState.entries, { maxFiles, folderPath });
  projectState.fileProgress = {};
  projectState.scanning = entries.length > 0;
  projectState.scanDone = 0;
  projectState.scanTotal = entries.length;

  try {
    if (!entries.length) return;
    const offlineRules = await loadProjectOfflineRules();
    await scanProjectScripts({
      entries, openDocs, folderPath, offlineRules, maxFiles,
      includeProof: false,
      includeProgressOverlay: true,
      isCancelled: () => reqId !== scanReqSeq,
      onProgress({ done, record }) {
        if (record?.stats?.total || record?.isOpen) projectState.fileProgress[record.key] = record.stats;
        projectState.scanDone = done;
      },
    });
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

async function openDesktopProject(dirPath, canApply) {
  const entries = await platform.listDir(dirPath);
  if (!canApply()) return false;
  const doc = documentsStore.getActiveRaw();
  const previousProjectDir = platform.namespaceFor(doc).projectDir;
  const folderPath = normalizePath(dirPath);
  resetProjectProgress();
  projectState.folderPath = folderPath;
  projectState.browserDirHandle = null;
  projectState.browserProjectId = '';
  projectState.folderName = dirPath.split(/[\\/]/).filter(Boolean).pop() || dirPath;
  projectState.entries = (Array.isArray(entries) ? entries : []).map((entry) => ({
    ...entry,
    relPath: relativeProjectPath(entry.path, dirPath),
  }));
  if (doc && platform.namespaceFor(doc).projectDir !== previousProjectDir) {
    const [glossary, tm] = await Promise.all([import('./glossary.svelte.js'), import('./tm.svelte.js')]);
    if (projectState.folderPath === folderPath && documentsStore.getActiveRaw() === doc) {
      await Promise.all([glossary.loadGlossaryForDoc(doc), tm.loadTmForDoc(doc)]);
    }
  }
  return canApply();
}

export function restoreProjectFolder(dirPath, shouldContinue) {
  const reqId = folderReqSeq;
  if (projectState.loading || getActiveProjectRoot() === normalizePath(dirPath)) return false;
  return openDesktopProject(dirPath, () => reqId === folderReqSeq && shouldContinue());
}

export async function pickProjectFolder() {
  const reqId = ++folderReqSeq;
  projectState.loading = true;
  try {
    if (platform.isDesktop()) {
      const dirPath = await platform.pickDirDialog();
      if (!dirPath || reqId !== folderReqSeq) return false;
      if (!await openDesktopProject(dirPath, () => reqId === folderReqSeq)) return false;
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
