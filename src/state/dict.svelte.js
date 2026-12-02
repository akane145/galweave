// src/state/dict.svelte.js — GoldenDict 级多源词典引擎、MDD 资源水合、SQLite 持久化与可固定悬浮窗状态

import {
  parseDictJson,
  createJsonDictProvider,
  createHttpDictProvider,
  registerProvider,
  removeProvider,
  getProvider,
  getProviders,
  groupDictResults,
  collectDictEntriesFromTree,
  toggleFavorite,
  isFavorite,
  extractEntryHtml,
  extractEntryPlainText,
  executeDictLookup,
} from '../core/dict.js';
import { deinflect, describePath } from '../core/deinflect.js';
import { makeEntry, pushHistory, normalizeHistory, describeHistorySource } from '../core/dict-history.js';
import {
  htmlToPlainText,
  createMdxProvider,
  createTauriMdxProvider,
  createTauriMdd,
  mddPartPaths,
  createCompositeMdd,
  createDiskResourceMdd,
} from '../core/mdx.js';
import { profileForDictionary, dictionaryCssCandidates } from '../core/dictionary-profiles.js';
import { dbListSources, dbAddSource, dbRemoveSource, dbSetEnabled, dbMigrateFromSettings } from '../core/db.js';
import {
  loadSettings,
  saveSettings,
  loadDictHistory,
  saveDictHistory,
  loadFavorites,
  saveFavorites,
} from '../core/settings.js';
import {
  ANKI_DEFAULT_URL,
  ANKI_DEFAULT_DECK,
  ANKI_DEFAULT_MODEL,
  buildNote,
  addNoteRequest,
  parseResponse,
  describeError,
  autoTags,
} from '../core/anki.js';
import { platform } from '../platform/adapter.js';
import { documentsStore } from './documents.svelte.js';
import { settingsStore } from './settings.svelte.js';
import { workspace } from './workspace.svelte.js';
import { toast } from './toast.svelte.js';

export { describeHistorySource, groupDictResults };

const FAV_KEY = 'galweave_v6_dict_favs';
const HIST_KEY = 'galweave_v6_dict_hist';
const ANKI_KEY = 'galweave_v6_anki';
const FLOATING_KEY = 'galweave_v6_dict_floating';
const POPOVER_SIZE_KEY = 'galweave_v6_dict_popover_size';
const POPOVER_POS_KEY = 'galweave_v6_dict_popover_pos';

// 词典源附属资产（profile / 独立 CSS / 分卷与磁盘 MDD）：不用 Map 以满足 svelte/prefer-svelte-reactivity 规则
const sourceAssets = Object.create(null);

export const dictState = $state({
  query: '',
  fuzzy: false,
  floatingLookup: false, // 默认关闭：直接在右侧功能栏「词典」里查词
  loading: false,
  results: [],
  deinflectInfo: null, // { original, baseForm, pathText } | null
  lastError: '',
  sources: [], // [{ id, name, type, enabled, path?, url? }]
  favorites: [],
  history: [],
  showFavoritesOnly: false,
  assetsVersion: 0,

  // 框选词语后的轻量「查词」触发按钮
  selActionOpen: false,
  selActionWord: '',
  selActionX: 0,
  selActionY: 0,

  // 划词即查可拖拽/缩放/固定位置悬浮窗
  popoverOpen: false,
  popoverPinned: false,
  popoverPinnedX: 0,
  popoverPinnedY: 0,
  popoverX: 0,
  popoverY: 0,
  popoverW: 400,
  popoverH: 360,
  popoverWord: '',
  popoverLoading: false,
  popoverResults: [],
  popoverDeinflect: null,

  // AnkiConnect 设置
  anki: {
    url: ANKI_DEFAULT_URL,
    deck: ANKI_DEFAULT_DECK,
    model: ANKI_DEFAULT_MODEL,
  },
});

let dictInitialized = false;
let dictIdSeq = 0;
let quickLookupSeq = 0;
const nextDictId = (prefix) => `${prefix}-${Date.now()}-${++dictIdSeq}`;

function persistLocal(key, val) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch (e) { /* 忽略 */ }
}

/** 探测同名 .mdd 资源包（含分卷 .1/.2…）、同目录磁盘资源（KogoGaiji.ttf / image/**）与独立 CSS */
export async function tryPairMdd(provider, mdxPath, sourceId) {
  if (!platform.isDesktop() || !provider || !mdxPath) return null;
  const profileInfo = dictionaryCssCandidates(mdxPath);
  const profile = profileInfo.profile;
  const dir = mdxPath.replace(/[\\/][^\\/]*$/, '');
  const assets = { profile, css: [], mdd: null };

  const parts = [];
  for (const partPath of mddPartPaths(mdxPath)) {
    try {
      const mdd = createTauriMdd({
        name: `${provider.name} 资源${parts.length ? ` · 卷${parts.length}` : ''}`,
        path: partPath,
      });
      await mdd.resourceB64(''); // 触发 mdd_open 校验；文件不存在会抛错
      parts.push(mdd);
    } catch (e) {
      if (!parts.length) continue;
      break;
    }
  }
  parts.push(createDiskResourceMdd({
    name: `${provider.name} 磁盘资源`,
    dir,
    readB64: (p) => platform.readFileB64(p),
  }));

  assets.mdd = parts.length === 1 ? parts[0] : createCompositeMdd(parts);
  provider.mdd = assets.mdd;

  for (const candidate of profileInfo.candidates) {
    try {
      const text = await platform.readTextFile(`${dir}/${candidate}`);
      if (text) assets.css.push({ key: candidate, text });
    } catch (e) { /* 缺少候选 CSS 正常 */ }
  }

  const keyId = sourceId || provider.id;
  sourceAssets[keyId] = assets;
  if (provider.name) sourceAssets[provider.name] = assets;
  provider.extraAssets = assets;
  dictState.assetsVersion += 1;
  return assets.mdd;
}

export function getDictionaryAssets(sourceId, sourceName) {
  return (sourceId && sourceAssets[sourceId])
    || (sourceName && sourceAssets[sourceName])
    || { profile: profileForDictionary(sourceName || sourceId || ''), css: [], mdd: null };
}

function disposeSourceAssets(id, name) {
  const assets = sourceAssets[id] || (name ? sourceAssets[name] : null);
  if (assets?.mdd?.dispose) {
    try { assets.mdd.dispose(); } catch (e) { /* 忽略 */ }
  }
  if (id) delete sourceAssets[id];
  if (name && sourceAssets[name] === assets) delete sourceAssets[name];
}

function syncSourcesSnapshot() {
  dictState.sources = getProviders().map((p) => ({
    id: p.id,
    name: p.name,
    type: p.type || 'json',
    enabled: p.enabled !== false,
    ...(p.path ? { path: p.path } : {}),
    ...(p.url ? { url: p.url } : {}),
  }));
}

function serializeProviderForStorage(p) {
  return {
    id: p.id,
    name: p.name,
    type: p.type || 'json',
    enabled: p.enabled !== false,
    ...(p.path ? { path: p.path } : {}),
    ...(p.url ? { urlTemplate: p.url, url: p.url, headers: p.headers || {}, map: p.map || {} } : {}),
  };
}

async function persistDictSourcesBrowser() {
  try {
    const s = await loadSettings();
    const list = getProviders()
      .filter((p) => (p.type === 'http' && p.url) || (platform.isDesktop() && p.path))
      .map(serializeProviderForStorage);
    await saveSettings({ ...s, dicts: list });
  } catch (e) { /* 忽略 */ }
}

async function persistOneSource(provider) {
  if (!provider) return;
  if (platform.isDesktop()) {
    await dbAddSource(serializeProviderForStorage(provider));
    return;
  }
  await persistDictSourcesBrowser();
}

function registerSourceConfig(cfg) {
  if (!cfg || !cfg.type) return null;
  if (cfg.type === 'mdx' && cfg.path && platform.isDesktop()) {
    if (getProviders().some((p) => p.type === 'mdx' && p.path === cfg.path)) return null;
    const p = createTauriMdxProvider({
      id: cfg.id || nextDictId('mdx'),
      name: cfg.name || cfg.path.split(/[\\/]/).pop()?.replace(/\.mdx$/i, '') || 'MDX 词典',
      path: cfg.path,
    });
    p.type = 'mdx';
    p.path = cfg.path;
    p.enabled = cfg.enabled !== false;
    registerProvider(p);
    void tryPairMdd(p, cfg.path, p.id);
    return p;
  }
  if (cfg.type === 'json' && cfg.path && platform.isDesktop()) {
    if (getProviders().some((p) => p.type === 'json' && p.path === cfg.path)) return null;
    const p = createJsonDictProvider({
      id: cfg.id || nextDictId('json'),
      name: cfg.name || 'JSON 词典',
      path: cfg.path,
      loadFile: (path) => platform.readTextFile(path),
    });
    p.type = 'json';
    p.path = cfg.path;
    p.enabled = cfg.enabled !== false;
    registerProvider(p);
    return p;
  }
  const tpl = cfg.urlTemplate || cfg.url || '';
  if (cfg.type === 'http' && tpl) {
    if (getProviders().some((p) => p.type === 'http' && p.url === tpl)) return null;
    const p = createHttpDictProvider({
      id: cfg.id || nextDictId('http'),
      name: cfg.name || 'HTTP 词典',
      urlTemplate: tpl,
      headers: cfg.headers || {},
      map: cfg.map || {},
    });
    p.type = 'http';
    p.url = tpl;
    p.headers = cfg.headers || {};
    p.map = cfg.map || {};
    p.enabled = cfg.enabled !== false;
    registerProvider(p);
    return p;
  }
  return null;
}

async function restorePersistedDictSourcesAndPrefs() {
  try {
    const s = await loadSettings();
    if (typeof s?.ui?.dictFloating === 'boolean') {
      dictState.floatingLookup = s.ui.dictFloating;
    }

    // 同步收藏与查词历史（兼容 5.4 settings 存储 + localStorage）
    try {
      const favs = await loadFavorites();
      if (Array.isArray(favs) && favs.length) {
        dictState.favorites = favs;
        persistLocal(FAV_KEY, favs);
      }
    } catch (e) { /* 忽略 */ }
    try {
      const hist = normalizeHistory(await loadDictHistory());
      if (hist.length) {
        dictState.history = hist;
        persistLocal(HIST_KEY, hist);
      }
    } catch (e) { /* 忽略 */ }

    let saved = [];
    if (platform.isDesktop()) {
      const dbRows = await dbListSources();
      if (Array.isArray(dbRows)) {
        saved = dbRows;
        if (!saved.length) {
          const legacy = [
            ...(Array.isArray(s?.dict?.sources) ? s.dict.sources : []),
            ...(Array.isArray(s?.dicts) ? s.dicts : []),
          ].filter((x) => x && (x.path || x.urlTemplate || x.url));
          if (legacy.length) {
            await dbMigrateFromSettings(legacy.map((x) => ({ ...x, id: x.id || nextDictId(x.type || 'dict') })));
            saved = (await dbListSources()) || [];
          }
        }
      } else {
        saved = Array.isArray(s?.dicts) ? s.dicts : [];
      }
    } else {
      saved = [
        ...(Array.isArray(s?.dicts) ? s.dicts : []),
        ...(Array.isArray(s?.dict?.sources) ? s.dict.sources : []),
      ];
    }

    for (const cfg of saved) {
      registerSourceConfig(cfg);
    }
    syncSourcesSnapshot();
  } catch (e) { /* 恢复失败不影响应用启动 */ }
}

export function initDictState() {
  if (dictInitialized) return;
  dictInitialized = true;
  if (typeof localStorage !== 'undefined') {
    try {
      const f = JSON.parse(localStorage.getItem(FAV_KEY) || '[]');
      if (Array.isArray(f)) dictState.favorites = f;
    } catch (e) { /* 忽略 */ }
    try {
      const h = JSON.parse(localStorage.getItem(HIST_KEY) || '[]');
      dictState.history = normalizeHistory(h);
    } catch (e) { /* 忽略 */ }
    try {
      const a = JSON.parse(localStorage.getItem(ANKI_KEY) || 'null');
      if (a && typeof a === 'object') {
        dictState.anki = {
          url: typeof a.url === 'string' && a.url ? a.url : ANKI_DEFAULT_URL,
          deck: typeof a.deck === 'string' && a.deck ? a.deck : ANKI_DEFAULT_DECK,
          model: typeof a.model === 'string' && a.model ? a.model : ANKI_DEFAULT_MODEL,
        };
      }
    } catch (e) { /* 忽略 */ }
    try {
      const fl = JSON.parse(localStorage.getItem(FLOATING_KEY) || 'null');
      if (typeof fl === 'boolean') dictState.floatingLookup = fl;
    } catch (e) { /* 忽略 */ }
    try {
      const sz = JSON.parse(localStorage.getItem(POPOVER_SIZE_KEY) || 'null');
      if (sz && Number.isFinite(sz.w) && Number.isFinite(sz.h)) {
        dictState.popoverW = Math.max(280, Math.round(sz.w));
        dictState.popoverH = Math.max(200, Math.round(sz.h));
      }
    } catch (e) { /* 忽略 */ }
    try {
      const pos = JSON.parse(localStorage.getItem(POPOVER_POS_KEY) || 'null');
      if (pos && pos.pinned && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
        dictState.popoverPinned = true;
        dictState.popoverPinnedX = Math.round(pos.x);
        dictState.popoverPinnedY = Math.round(pos.y);
        dictState.popoverX = dictState.popoverPinnedX;
        dictState.popoverY = dictState.popoverPinnedY;
      }
    } catch (e) { /* 忽略 */ }
  }
  syncSourcesSnapshot();
  void restorePersistedDictSourcesAndPrefs();
}

export function closeQuickDictPopover() {
  dictState.popoverOpen = false;
  dictState.popoverLoading = false;
  dictState.selActionOpen = false;
}

export function openSelectionAction(word, x, y) {
  const w = String(word || '').trim();
  if (!w) return;
  dictState.selActionWord = w;
  dictState.selActionX = x;
  dictState.selActionY = y;
  dictState.selActionOpen = true;
}

export function closeSelectionAction() {
  dictState.selActionOpen = false;
}

export function setFloatingLookup(enabled) {
  const next = !!enabled;
  dictState.floatingLookup = next;
  persistLocal(FLOATING_KEY, next);
  if (!next) {
    dictState.popoverOpen = false;
    dictState.popoverLoading = false;
  }
  void loadSettings()
    .then((s) => saveSettings({ ...s, ui: { ...(s.ui || {}), dictFloating: next } }))
    .catch(() => {});
}

export function setPopoverPosition(x, y, pinOnMove = true) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  dictState.popoverX = rx;
  dictState.popoverY = ry;
  if (pinOnMove) {
    dictState.popoverPinned = true;
    dictState.popoverPinnedX = rx;
    dictState.popoverPinnedY = ry;
    persistLocal(POPOVER_POS_KEY, { pinned: true, x: rx, y: ry });
  }
}

export function togglePopoverPinned() {
  const next = !dictState.popoverPinned;
  dictState.popoverPinned = next;
  if (next) {
    dictState.popoverPinnedX = Math.round(dictState.popoverX);
    dictState.popoverPinnedY = Math.round(dictState.popoverY);
    persistLocal(POPOVER_POS_KEY, { pinned: true, x: dictState.popoverPinnedX, y: dictState.popoverPinnedY });
    toast.info('已固定悬浮窗位置');
  } else {
    persistLocal(POPOVER_POS_KEY, { pinned: false, x: 0, y: 0 });
    toast.info('已取消固定位置，下次将跟随选词出现');
  }
}

export function setPopoverSize(w, h, persist = true) {
  dictState.popoverW = Math.max(280, Math.round(w));
  dictState.popoverH = Math.max(200, Math.round(h));
  if (persist) {
    persistLocal(POPOVER_SIZE_KEY, { w: dictState.popoverW, h: dictState.popoverH });
  }
}

export function openDictInspector() {
  workspace.inspectorOpen = true;
  workspace.inspectorTab = 'dict';
}

export function clearDictLookupHistory() {
  dictState.history = [];
  persistLocal(HIST_KEY, []);
  void saveDictHistory([]).catch(() => {});
}

/** 核心并发查词 + 20 候选并行变形还原兜底（严守 hasDirectHit 判定契约） */
async function executeLookup(rawWord, useFuzzy = false) {
  const activeProviders = getProviders().filter((p) => p.enabled !== false);
  return executeDictLookup(rawWord, activeProviders, {
    fuzzy: useFuzzy,
    deinflectFn: deinflect,
    describePathFn: describePath,
  });
}

function recordHistory(word, source) {
  const next = pushHistory(dictState.history, makeEntry(word, Date.now(), source));
  if (next === dictState.history) return;
  dictState.history = next;
  persistLocal(HIST_KEY, next);
  void saveDictHistory(next).catch(() => {});
}

export async function lookupInPanel(word, source = 'manual') {
  const w = String(word ?? dictState.query).trim();
  dictState.query = w;
  dictState.showFavoritesOnly = false;
  dictState.lastError = '';
  if (!w) {
    dictState.results = [];
    dictState.deinflectInfo = null;
    return;
  }
  dictState.loading = true;
  try {
    const res = await executeLookup(w, dictState.fuzzy);
    dictState.results = res.results;
    dictState.deinflectInfo = res.deinflectInfo;
    recordHistory(w, source);
    if (res.noSources) {
      toast.info('尚未启用词典源，请在词典面板底部添加或启用 JSON / MDX / HTTP 词典');
    } else if (!res.results.length && res.errors?.length) {
      const msg = res.errors.map((e) => `${e.source}：${e.message}`).join('；');
      dictState.lastError = msg;
      toast.warning(`查词出错：${msg}`);
    }
  } catch (e) {
    const msg = e?.message || String(e);
    dictState.results = [];
    dictState.deinflectInfo = null;
    dictState.lastError = msg;
    toast.error(`查词失败：${msg}`);
  } finally {
    dictState.loading = false;
  }
}

/** 划词即查迷你悬浮窗（已固定位置时始终停留固定位置） */
export async function openQuickLookup(word, x, y, opts = {}) {
  const w = String(word || '').trim();
  if (!w) return;
  const seq = ++quickLookupSeq;
  dictState.popoverWord = w;
  if (dictState.popoverPinned) {
    dictState.popoverX = dictState.popoverPinnedX || x;
    dictState.popoverY = dictState.popoverPinnedY || y;
  } else if (!opts?.keepPos) {
    dictState.popoverX = x;
    dictState.popoverY = y;
  }
  dictState.popoverOpen = true;
  dictState.popoverLoading = true;
  dictState.popoverResults = [];
  dictState.popoverDeinflect = null;
  try {
    const res = await executeLookup(w, dictState.fuzzy);
    if (seq !== quickLookupSeq) return;
    dictState.popoverResults = res.results;
    dictState.popoverDeinflect = res.deinflectInfo;
    recordHistory(w, 'selection');
    if (!res.results.length && res.errors?.length) {
      toast.warning(`划词查词出错：${res.errors[0].source}：${res.errors[0].message}`);
    }
  } catch (e) {
    if (seq === quickLookupSeq) toast.error(`划词查词失败：${e?.message || e}`);
  } finally {
    if (seq === quickLookupSeq) dictState.popoverLoading = false;
  }
}

/** 按用户偏好查词：关闭悬浮窗开关时在右侧功能栏查询，开启时弹出可拖拽固定悬浮窗 */
export async function lookupByPreference(word, x, y, source = 'selection') {
  closeSelectionAction();
  const w = String(word || '').trim();
  if (!w) return;
  if (dictState.floatingLookup) {
    await openQuickLookup(w, x, y);
  } else {
    openDictInspector();
    await lookupInPanel(w, source);
  }
}

export function closeQuickLookup() {
  dictState.popoverOpen = false;
}

export function toggleDictFavorite(entry) {
  if (!entry) return;
  const plain = entryPlainMeaning(entry);
  const fav = {
    word: entry.headword || entry.word || '',
    reading: entry.reading || '',
    meaning: plain.slice(0, 240),
    source: entry.source || entry.sources?.[0]?.source || '',
  };
  dictState.favorites = toggleFavorite(dictState.favorites, fav);
  persistLocal(FAV_KEY, dictState.favorites);
  void saveFavorites(dictState.favorites).catch(() => {});
}

export function isEntryFavorited(entry) {
  if (!entry) return false;
  return isFavorite(dictState.favorites, {
    word: entry.headword || entry.word || '',
    source: entry.source || entry.sources?.[0]?.source || '',
  });
}

export function entryHtml(entry) {
  return extractEntryHtml(entry);
}

export function entryPlainMeaning(entry) {
  return extractEntryPlainText(entry, htmlToPlainText);
}

/** 添加本地 JSON 词典（galtrans-dict-v1） */
export async function addJsonDictFromText(rawText, fallbackName = 'JSON 词典', opts = {}) {
  try {
    const parsed = parseDictJson(rawText);
    if (!parsed) {
      if (opts?.skipNonDictJson) return 'skipped';
      throw new Error('JSON 词典格式无效（缺少 entries 字段）');
    }
    const sourcePath = opts?.path || '';
    if (sourcePath) {
      const existing = getProviders().find((p) => p.type === 'json' && p.path === sourcePath);
      if (existing) {
        existing.enabled = true;
        syncSourcesSnapshot();
        if (platform.isDesktop()) await dbSetEnabled(existing.id, true);
        else await persistDictSourcesBrowser();
        if (!opts?.silent) toast.success(`已重新启用词典：${existing.name}`);
        return true;
      }
    }
    const id = nextDictId('json');
    const provider = createJsonDictProvider({
      id,
      name: parsed.name || String(fallbackName).replace(/\.json$/i, '') || 'JSON 词典',
      ...(sourcePath ? { path: sourcePath } : {}),
      entries: parsed.entries,
    });
    provider.type = 'json';
    provider.enabled = true;
    if (sourcePath) provider.path = sourcePath;
    registerProvider(provider);
    syncSourcesSnapshot();
    if (sourcePath) await persistOneSource(provider);
    if (!opts?.silent) toast.success(`已加载词典：${provider.name}（${Object.keys(parsed.entries).length} 条）`);
    return true;
  } catch (e) {
    if (!opts?.silent) toast.error(`词典 JSON 解析失败：${e?.message || e}`);
    return false;
  }
}

/** 添加本地 MDX 词典（桌面走 Rust 原生解析 + 自动配对 MDD/CSS，浏览器走会话 ArrayBuffer） */
export async function addMdxDictFile(fileOrPath, opts = {}) {
  try {
    let provider;
    if (typeof fileOrPath === 'string' && platform.isDesktop()) {
      const existing = getProviders().find((p) => p.type === 'mdx' && p.path === fileOrPath);
      if (existing) {
        existing.enabled = true;
        syncSourcesSnapshot();
        await dbSetEnabled(existing.id, true);
        if (!sourceAssets[existing.id]) void tryPairMdd(existing, fileOrPath, existing.id);
        if (!opts?.silent) toast.success(`已重新启用 MDX 词典：${existing.name}`);
        return true;
      }
      const name = fileOrPath.split(/[\\/]/).pop()?.replace(/\.mdx$/i, '') || 'MDX 词典';
      const id = `mdx:${fileOrPath}`;
      provider = createTauriMdxProvider({ id, name, path: fileOrPath });
      await provider.prefix('', 1);
      provider.type = 'mdx';
      provider.path = fileOrPath;
      provider.enabled = true;
      await tryPairMdd(provider, fileOrPath, id);
    } else if (fileOrPath && typeof fileOrPath.arrayBuffer === 'function') {
      const name = fileOrPath.name.replace(/\.mdx$/i, '') || 'MDX 词典';
      const buf = await fileOrPath.arrayBuffer();
      provider = await createMdxProvider({ id: nextDictId('mdx'), name, buffer: buf });
      provider.type = 'mdx';
      provider.enabled = true;
    }
    if (provider) {
      registerProvider(provider);
      syncSourcesSnapshot();
      if (provider.path) await persistOneSource(provider);
      if (!opts?.silent) toast.success(`已加载 MDX 词典：${provider.name}`);
      return true;
    }
    return false;
  } catch (e) {
    if (!opts?.silent) toast.error(`加载 MDX 失败：${e?.message || e}`);
    return false;
  }
}

/**
 * 批量添加本地词典（支持多个 .mdx 与 .json 混合或同批导入）。
 * @param {Array<File | string | { path: string, name?: string }>} items
 */
export async function addDictFilesBatch(items, opts = {}) {
  const list = Array.isArray(items) ? items.filter(Boolean) : [];
  if (!list.length) return { loaded: 0, failed: 0, skipped: 0 };
  const skipNonDictJson = !!opts?.skipNonDictJson;

  if (list.length === 1 && !skipNonDictJson) {
    const single = list[0];
    const targetPath = typeof single === 'string' ? single : single?.path;
    const name = typeof single === 'string' ? single : (single?.name || targetPath || '');
    const isMdx = /\.mdx$/i.test(name);
    let ok = false;
    try {
      if (isMdx) {
        ok = await addMdxDictFile(targetPath || single);
      } else {
        const raw = targetPath && platform.isDesktop()
          ? await platform.readTextFile(targetPath)
          : await single.text();
        ok = (await addJsonDictFromText(raw, name, targetPath ? { path: targetPath } : {})) === true;
      }
    } catch (e) {
      toast.error(`无法读取词典：${e?.message || e}`);
    }
    return { loaded: ok ? 1 : 0, failed: ok ? 0 : 1, skipped: 0 };
  }

  let loaded = 0;
  let failed = 0;
  let skipped = 0;
  for (const item of list) {
    const targetPath = typeof item === 'string' ? item : item?.path;
    const name = typeof item === 'string' ? item : (item?.name || targetPath || '');
    const isMdx = /\.mdx$/i.test(name);
    try {
      let res = false;
      if (isMdx) {
        res = await addMdxDictFile(targetPath || item, { silent: true });
      } else {
        const raw = targetPath && platform.isDesktop()
          ? await platform.readTextFile(targetPath)
          : await item.text();
        res = await addJsonDictFromText(raw, name, {
          silent: true,
          skipNonDictJson,
          ...(targetPath ? { path: targetPath } : {}),
        });
      }
      if (res === true) loaded += 1;
      else if (res === 'skipped') skipped += 1;
      else failed += 1;
    } catch (e) {
      failed += 1;
    }
  }

  if (loaded > 0 && failed === 0) {
    toast.success(`已批量加载 ${loaded} 个词典${skipped ? `（跳过 ${skipped} 个非词典 JSON）` : ''}`);
  } else if (loaded > 0 && failed > 0) {
    toast.warning(`已批量加载 ${loaded} 个词典，${failed} 个读取或格式失败`);
  } else if (skipped > 0 && failed === 0) {
    toast.info('所选文件中未包含有效的 MDX 或 galtrans JSON 词典');
  } else {
    toast.error(`批量添加词典失败（共 ${failed} 个文件无法解析）`);
  }
  return { loaded, failed, skipped };
}

/** 直接选择一个文件夹，递归扫描其中全部 .mdx / 词典 .json 并批量导入（自动各自配对同目录 .mdd / .css） */
export async function importDictDirectory() {
  if (platform.isDesktop()) {
    const dir = await platform.pickDirDialog();
    if (!dir) return { cancelled: true, loaded: 0, failed: 0 };
    const entries = await platform.listDir(dir);
    const dictItems = collectDictEntriesFromTree(entries);
    if (!dictItems.length) {
      toast.info('所选文件夹及其子目录下未找到 .mdx 或 .json 词典文件');
      return { loaded: 0, failed: 0 };
    }
    return addDictFilesBatch(dictItems, { skipNonDictJson: true });
  }

  // 浏览器端优先使用 showDirectoryPicker
  if (typeof window !== 'undefined' && window.showDirectoryPicker) {
    const dirHandle = await platform.pickBrowserDir();
    if (!dirHandle) return { cancelled: true, loaded: 0, failed: 0 };
    const entries = await platform.listBrowserDir(dirHandle);
    const dictEntries = collectDictEntriesFromTree(entries);
    if (!dictEntries.length) {
      toast.info('所选文件夹及其子目录下未找到 .mdx 或 .json 词典文件');
      return { loaded: 0, failed: 0 };
    }
    const files = [];
    for (const ent of dictEntries) {
      if (ent.handle && typeof ent.handle.getFile === 'function') {
        files.push(await ent.handle.getFile());
      }
    }
    return addDictFilesBatch(files, { skipNonDictJson: true });
  }
  return { unsupported: true, loaded: 0, failed: 0 };
}

/** 浏览器兜底（<input webkitdirectory>）导入文件夹 */
export async function importDictFilesFromList(fileList) {
  const rawFiles = Array.from(fileList || []);
  const wrapped = rawFiles.map((f) => ({ kind: 'file', name: f.name, relPath: f.webkitRelativePath || f.name, file: f }));
  const matched = collectDictEntriesFromTree(wrapped).map((x) => x.file);
  if (!matched.length) {
    toast.info('所选文件夹中未找到 .mdx 或 .json 词典文件');
    return { loaded: 0, failed: 0 };
  }
  return addDictFilesBatch(matched, { skipNonDictJson: true });
}

/** 添加 HTTP 在线词典源 */
export function addHttpDictSource(cfg) {
  if (!cfg?.name || !cfg?.url) return false;
  const url = cfg.url.trim();
  const headers = cfg.headers || {};
  const map = cfg.map || {};
  const provider = createHttpDictProvider({
    id: nextDictId('http'),
    name: cfg.name.trim(),
    urlTemplate: url,
    headers,
    map,
  });
  provider.type = 'http';
  provider.url = url;
  provider.headers = headers;
  provider.map = map;
  provider.enabled = true;
  registerProvider(provider);
  syncSourcesSnapshot();
  void persistOneSource(provider);
  toast.success(`已添加 HTTP 词典：${provider.name}`);
  return true;
}

export function toggleDictSource(id) {
  const p = getProvider(id);
  if (!p) return false;
  p.enabled = p.enabled === false;
  syncSourcesSnapshot();
  if (platform.isDesktop()) void dbSetEnabled(id, p.enabled);
  else void persistDictSourcesBrowser();
  return true;
}

export function removeDictSource(id) {
  const p = getProvider(id);
  const name = p?.name || '';
  disposeSourceAssets(id, name);
  const ok = removeProvider(id);
  if (ok) {
    syncSourcesSnapshot();
    if (platform.isDesktop()) void dbRemoveSource(id);
    else void persistDictSourcesBrowser();
    toast.info('已移除词典源');
  }
  return ok;
}

export function saveAnkiConfig(next) {
  dictState.anki = { ...dictState.anki, ...next };
  persistLocal(ANKI_KEY, dictState.anki);
  settingsStore.setImmediate({ anki: { ...dictState.anki } });
  toast.success('已保存 AnkiConnect 配置');
}

/** 一键制作为 Anki 卡片（正面只放生词+读音，背面放释义+当前行原译上下文） */
export async function sendDictEntryToAnki(entry) {
  if (!entry) return false;
  const doc = documentsStore.active;
  const p = doc ? doc.paras[doc.activeRowIndex] : null;
  const ankiCfg = {
    ...dictState.anki,
    ...(settingsStore.current.anki || {}),
  };
  const meaning = entryPlainMeaning(entry);
  const note = buildNote(
    {
      word: entry.headword || entry.word || dictState.query,
      reading: entry.reading || '',
      meaning,
      origSentence: p?.content || '',
      transSentence: p?.translation || '',
      speaker: p?.nameTr || p?.name || '',
    },
    {
      deckName: ankiCfg.deck || ANKI_DEFAULT_DECK,
      modelName: ankiCfg.model || ANKI_DEFAULT_MODEL,
      tags: autoTags('Galweave', doc?.name?.replace(/\.[^.]+$/, '') || ''),
    },
  );

  try {
    const res = await fetch(ankiCfg.url || ANKI_DEFAULT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(addNoteRequest(note)),
    });
    const json = await res.json();
    const parsed = parseResponse(json);
    if (!parsed.ok) {
      toast.error(`Anki 制卡失败：${describeError(parsed.error)}`);
      return false;
    }
    toast.success(`已添加 Anki 卡片：${entry.headword || entry.word}`);
    return true;
  } catch (e) {
    toast.error(`无法连接 AnkiConnect：${describeError(e?.message || e)}`);
    return false;
  }
}
