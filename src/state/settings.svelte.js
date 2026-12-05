// src/state/settings.svelte.js — 全局设置中心状态（持久化 + 事务式实时预览与一键回滚 + 背景/字体应用）

import {
  normalizeThemeMode,
  normalizeDensity,
  densityAttr,
  defaultFontSettings,
  mergeFontSettings,
  colorForMode,
  normalizeTextAreaTransparency,
  textAreaAlpha,
} from '../core/theme.js';
import {
  loadSettings,
  saveSettings,
  saveWorkspaceModes,
  loadBackground,
  saveBackground,
  clearBackground,
  loadThemeMode,
  saveThemeMode,
  loadDensity,
  saveDensity,
  loadByteEncoding,
  saveByteEncoding,
  loadByteLimit,
  saveByteLimit,
  loadWidthLimit,
  saveWidthLimit,
  loadCheckControls,
  saveCheckControls,
  loadMtAround,
  saveMtAround,
  loadTextAreaTransparency,
  saveTextAreaTransparency,
  loadFontSettings,
  saveFontSettings,
  loadFontLibrary,
  saveFontLibrary,
} from '../core/settings.js';
import {
  mergeFontLibrary,
  addEntries,
  removeFamily,
  cssFamilyValue,
} from '../core/fonts.js';
import {
  loadFamily,
  unloadFamily,
  importBrowserFiles,
  scanFolderBrowser,
  scanFolderTauri,
  entriesFromPaths,
} from '../core/fontloader.js';
import { validateCustomRules } from '../core/textnorm.js';
import { ANKI_DEFAULT_URL, ANKI_DEFAULT_DECK, ANKI_DEFAULT_MODEL } from '../core/anki.js';
import { defaultKeymap, normalizeKeymapConfig } from '../core/keymap.js';
import { platform } from '../platform/adapter.js';
import { validateBackgroundFile } from './phase5-logic.js';
import { toast } from './toast.svelte.js';

const DEFAULT_PREFS = {
  keymap: defaultKeymap(),
  deliveryAutoModeLanding: true,
  themeMode: 'dark',
  density: 'cozy',
  byteEncoding: 'utf8',
  byteLimit: 120,
  widthLimit: 30,
  checkControls: false,
  autoBrackets: true,
  autoResumeSession: true,
  mtAround: 2,
  bgDataUrl: null,
  bgOpacity: 0.85,
  bgFit: 'cover',
  textAreaOpacity: 0, // 0 = 实色，100 = 全透明
  font: defaultFontSettings(),
  fontLibrary: { folder: '', folderName: '', files: [] },
  customNormRules: [],
  anki: {
    url: ANKI_DEFAULT_URL,
    deck: ANKI_DEFAULT_DECK,
    model: ANKI_DEFAULT_MODEL,
  },
};

function clonePrefs(p) {
  return {
    ...DEFAULT_PREFS,
    ...p,
    keymap: normalizeKeymapConfig(p?.keymap),
    deliveryAutoModeLanding: p?.deliveryAutoModeLanding !== false,
    autoBrackets: p?.autoBrackets !== false,
    autoResumeSession: p?.autoResumeSession !== false,
    font: mergeFontSettings(p?.font),
    fontLibrary: mergeFontLibrary(p?.fontLibrary),
    customNormRules: Array.isArray(p?.customNormRules) ? p.customNormRules.map((r) => ({ ...r })) : [],
    anki: {
      url: p?.anki?.url || ANKI_DEFAULT_URL,
      deck: p?.anki?.deck || ANKI_DEFAULT_DECK,
      model: p?.anki?.model || ANKI_DEFAULT_MODEL,
    },
  };
}

let committed = $state(clonePrefs(DEFAULT_PREFS));
let draft = $state(null);
let hydrated = $state(false);
let savedWorkspaceModes;
let pendingWorkspaceModes;
let workspaceSaveTimer;
let workspaceSave = Promise.resolve();

function flushWorkspaceModes() {
  clearTimeout(workspaceSaveTimer);
  if (!pendingWorkspaceModes) return workspaceSave;
  const snapshot = pendingWorkspaceModes;
  pendingWorkspaceModes = undefined;
  savedWorkspaceModes = snapshot;
  workspaceSave = saveWorkspaceModes(snapshot).then((result) => {
    if (!result.ok) {
      if (savedWorkspaceModes === snapshot) savedWorkspaceModes = undefined;
      toast.warning('工作模式布局保存失败，已在本次会话生效');
    }
  });
  return workspaceSave;
}

function applyDomPrefs(prefs) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const mode = normalizeThemeMode(prefs.themeMode);
  root.setAttribute('data-theme', mode);
  document.body?.classList.toggle('theme-bw', mode === 'bw');

  const dAttr = densityAttr(prefs.density);
  if (dAttr) root.setAttribute('data-density', dAttr);
  else root.removeAttribute('data-density');

  // 背景图与遮罩（AGENTS.md Q7）
  const bgLayer = document.getElementById('bgLayer');
  const bgVeil = document.getElementById('bgVeil');
  const hasBg = typeof prefs.bgDataUrl === 'string' && prefs.bgDataUrl.length > 0;
  if (bgLayer) {
    bgLayer.style.backgroundImage = hasBg ? `url("${prefs.bgDataUrl}")` : '';
    bgLayer.style.backgroundSize = prefs.bgFit === 'contain' ? 'contain' : 'cover';
    bgLayer.style.backgroundRepeat = 'no-repeat';
    bgLayer.style.backgroundPosition = 'center';
    bgLayer.style.opacity = hasBg ? '1' : '0';
  }
  const opacity = Math.min(0.98, Math.max(0.5, Number(prefs.bgOpacity) || 0.85));
  root.style.setProperty('--bg-veil-opacity', String(opacity));
  if (bgVeil) {
    bgVeil.style.opacity = hasBg ? String(opacity) : '0';
  }

  const transAlpha = textAreaAlpha(prefs.textAreaOpacity);
  root.style.setProperty('--text-area-alpha', transAlpha);
  root.style.setProperty('--manuscript-alpha', String((100 - normalizeTextAreaTransparency(prefs.textAreaOpacity)) / 100));

  // 自定义字体、字号与按主题分槽颜色
  const font = mergeFontSettings(prefs.font);
  if (font.orig.family) root.style.setProperty('--font-orig', cssFamilyValue(font.orig.family));
  else root.style.removeProperty('--font-orig');

  if (font.trans.family) root.style.setProperty('--font-trans', cssFamilyValue(font.trans.family));
  else root.style.removeProperty('--font-trans');

  if (font.orig.size && font.orig.size !== 17) root.style.setProperty('--fs-orig', `${font.orig.size}px`);
  else root.style.removeProperty('--fs-orig');

  if (font.trans.size && font.trans.size !== 17) root.style.setProperty('--fs-trans', `${font.trans.size}px`);
  else root.style.removeProperty('--fs-trans');

  const origColor = colorForMode(font.orig, mode);
  if (origColor) root.style.setProperty('--ink-orig', origColor);
  else root.style.removeProperty('--ink-orig');

  const transColor = colorForMode(font.trans, mode);
  if (transColor) root.style.setProperty('--ink-trans', transColor);
  else root.style.removeProperty('--ink-trans');
}

async function ensureCustomFontsLoaded(prefs) {
  const lib = mergeFontLibrary(prefs?.fontLibrary);
  const families = [prefs?.font?.orig?.family, prefs?.font?.trans?.family].filter(Boolean);
  for (const fam of families) {
    try {
      await loadFamily(fam, lib);
    } catch (e) { /* 未在自定义库中的系统字体直接跳过 */ }
  }
}

async function persistAll(prefs) {
  try {
    await saveThemeMode(normalizeThemeMode(prefs.themeMode));
    await saveDensity(normalizeDensity(prefs.density));
    await saveByteEncoding(prefs.byteEncoding);
    await saveByteLimit(prefs.byteLimit);
    await saveWidthLimit(prefs.widthLimit);
    await saveCheckControls(!!prefs.checkControls);
    await saveMtAround(prefs.mtAround);
    await saveTextAreaTransparency(normalizeTextAreaTransparency(prefs.textAreaOpacity));
    await saveFontSettings(mergeFontSettings(prefs.font));
    await saveFontLibrary(mergeFontLibrary(prefs.fontLibrary));

    if (prefs.bgDataUrl) {
      await saveBackground(prefs.bgDataUrl, prefs.bgOpacity, prefs.bgFit);
    } else {
      await clearBackground();
    }

    const raw = await loadSettings();
    raw.textnorm = { ...(raw.textnorm || {}), customRules: prefs.customNormRules || [] };
    raw.anki = { ...(raw.anki || {}), ...prefs.anki };
    raw.keymap = normalizeKeymapConfig(prefs.keymap);
    raw.autoBrackets = prefs.autoBrackets;
    raw.autoResumeSession = prefs.autoResumeSession;
    raw.deliveryAutoModeLanding = committed.deliveryAutoModeLanding;
    const result = await saveSettings(raw);
    if (!result.ok) throw result.error;
    return true;
  } catch (e) {
    toast.warning('部分设置保存失败，已在本次会话生效');
    return false;
  }
}

export const settingsStore = {
  get current() {
    return draft || committed;
  },
  get savedKeymap() {
    return committed.keymap;
  },
  get autoResumeSession() {
    return committed.autoResumeSession;
  },
  get isPreviewing() {
    return draft !== null;
  },
  get hydrated() {
    return hydrated;
  },
  get savedWorkspaceModes() {
    return savedWorkspaceModes;
  },
  syncWorkspaceModes(snapshot) {
    clearTimeout(workspaceSaveTimer);
    pendingWorkspaceModes = JSON.stringify(snapshot) === JSON.stringify(savedWorkspaceModes) ? undefined : snapshot;
    if (pendingWorkspaceModes) workspaceSaveTimer = setTimeout(flushWorkspaceModes, 180);
  },
  flushWorkspaceModes,

  hydrate(partial = {}) {
    committed = clonePrefs({ ...committed, ...partial });
    draft = null;
    applyDomPrefs(committed);
  },

  async hydrateFromDisk() {
    try {
      const [
        mode,
        density,
        byteEnc,
        byteLim,
        widthLim,
        checkCtrl,
        mtAround,
        bg,
        taOpacity,
        font,
        fontLib,
        raw,
      ] = await Promise.all([
        loadThemeMode(),
        loadDensity(),
        loadByteEncoding(),
        loadByteLimit(),
        loadWidthLimit(),
        loadCheckControls(),
        loadMtAround(),
        loadBackground(),
        loadTextAreaTransparency(),
        loadFontSettings(),
        loadFontLibrary(),
        loadSettings(),
      ]);

      let safeCustomNorm = [];
      try {
        safeCustomNorm = validateCustomRules(raw?.textnorm?.customRules || []);
      } catch (e) {
        safeCustomNorm = [];
      }

      committed = clonePrefs({
        keymap: raw?.keymap,
        deliveryAutoModeLanding: raw?.deliveryAutoModeLanding,
        themeMode: normalizeThemeMode(mode || 'dark'),
        density: normalizeDensity(density || 'cozy'),
        byteEncoding: byteEnc || 'utf8',
        byteLimit: Number.isFinite(Number(byteLim)) ? Number(byteLim) : 120,
        widthLimit: Number.isFinite(Number(widthLim)) ? Number(widthLim) : 30,
        checkControls: !!checkCtrl,
        autoBrackets: raw?.autoBrackets,
        autoResumeSession: raw?.autoResumeSession,
        mtAround: Number.isFinite(Number(mtAround)) ? Number(mtAround) : 2,
        bgDataUrl: bg?.dataUrl || null,
        bgOpacity: Number.isFinite(Number(bg?.opacity)) ? Number(bg.opacity) : 0.85,
        bgFit: bg?.fit || 'cover',
        textAreaOpacity: normalizeTextAreaTransparency(taOpacity),
        font: mergeFontSettings(font),
        fontLibrary: mergeFontLibrary(fontLib),
        customNormRules: safeCustomNorm,
        anki: {
          url: raw?.anki?.url || ANKI_DEFAULT_URL,
          deck: raw?.anki?.deck || ANKI_DEFAULT_DECK,
          model: raw?.anki?.model || ANKI_DEFAULT_MODEL,
        },
      });
      savedWorkspaceModes = raw?.workspaceModes;
      draft = null;
      hydrated = true;
      applyDomPrefs(committed);
      await ensureCustomFontsLoaded(committed);
    } catch (e) {
      hydrated = true;
      applyDomPrefs(committed);
    }
  },

  setImmediate(partial = {}) {
    committed = clonePrefs({ ...committed, ...partial });
    if (draft) draft = clonePrefs({ ...draft, ...partial });
    applyDomPrefs(draft || committed);
    void persistAll(committed);
  },

  beginPreview() {
    if (!draft) draft = clonePrefs(committed);
  },

  updateDraft(partial = {}) {
    const base = draft || committed;
    draft = clonePrefs({ ...base, ...partial });
    applyDomPrefs(draft);
    if (partial.font) void ensureCustomFontsLoaded(draft);
  },

  async commit() {
    if (!draft) return committed;
    const { appCommands } = await import('./app-commands.js');
    if (!draft) return committed;
    const [keymapError] = appCommands.resolveKeymap(draft.keymap).errors;
    if (keymapError) {
      toast.error(keymapError.message);
      return null;
    }
    try {
      validateCustomRules(draft.customNormRules || []);
    } catch (e) {
      toast.error(e?.message || '自定义标点规则格式有误');
      return null;
    }
    committed = clonePrefs(draft);
    draft = null;
    applyDomPrefs(committed);
    await ensureCustomFontsLoaded(committed);
    await persistAll(committed);
    return committed;
  },

  revert() {
    draft = null;
    applyDomPrefs(committed);
  },

  async uploadBackgroundFile(file) {
    const check = validateBackgroundFile(file);
    if (!check.ok) {
      toast.warning(check.error);
      return false;
    }
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('读取图片失败'));
        reader.readAsDataURL(file);
      });
      this.updateDraft({ bgDataUrl: dataUrl });
      return true;
    } catch (e) {
      toast.error(e?.message || '读取背景图失败');
      return false;
    }
  },

  clearBackgroundDraft() {
    this.updateDraft({ bgDataUrl: null });
  },

  async importCustomFontFiles(fileList) {
    const cur = this.current;
    try {
      let added = [];
      if (platform.isDesktop() && !fileList) {
        const picked = await platform.openFileDialog([
          { name: '字体文件', extensions: ['ttf', 'otf', 'woff', 'woff2'] },
        ]);
        if (!picked?.path) return 0;
        added = entriesFromPaths([picked.path]);
      } else if (fileList && fileList.length) {
        const res = await importBrowserFiles(Array.from(fileList));
        added = res.entries || [];
      }
      if (!added.length) return 0;
      const nextLib = addEntries(cur.fontLibrary, added);
      this.updateDraft({ fontLibrary: nextLib });
      toast.success(`已导入 ${added.length} 个字体文件`);
      return added.length;
    } catch (e) {
      toast.error(e?.message || '导入字体文件失败');
      return 0;
    }
  },

  async pickCustomFontFolder() {
    const cur = this.current;
    try {
      if (platform.isDesktop()) {
        const dir = await platform.pickDirDialog();
        if (!dir) return 0;
        const res = await scanFolderTauri(dir);
        const nextLib = mergeFontLibrary({
          folder: dir,
          folderName: dir.split(/[\\/]/).pop() || dir,
          files: [...(cur.fontLibrary.files || []).filter((f) => f.source !== 'folder'), ...(res.entries || [])],
        });
        this.updateDraft({ fontLibrary: nextLib });
        toast.success(`已扫描字体目录：发现 ${(res.entries || []).length} 个字体`);
        return (res.entries || []).length;
      }
      const res = await scanFolderBrowser();
      if (!res?.ok) return 0;
      const nextLib = mergeFontLibrary({
        folder: '',
        folderName: res.folderName || '已授权字体目录',
        files: [...(cur.fontLibrary.files || []).filter((f) => f.source !== 'folder'), ...(res.entries || [])],
      });
      this.updateDraft({ fontLibrary: nextLib });
      toast.success(`已扫描字体目录：发现 ${(res.entries || []).length} 个字体`);
      return (res.entries || []).length;
    } catch (e) {
      toast.error(e?.message || '扫描字体目录失败');
      return 0;
    }
  },

  removeCustomFontFamily(family) {
    const cur = this.current;
    unloadFamily(family);
    const nextLib = removeFamily(cur.fontLibrary, family);
    const nextFont = mergeFontSettings(cur.font);
    if (nextFont.orig.family === family) nextFont.orig.family = '';
    if (nextFont.trans.family === family) nextFont.trans.family = '';
    this.updateDraft({ fontLibrary: nextLib, font: nextFont });
  },
};
