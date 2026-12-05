// src/state/app-commands.js — 应用级全局命令注册表（顶栏、快捷键、命令面板唯一事实源）

import { createCommandRegistry } from './commands.js';
import { IS_NO_MT } from '../core/workspace-modes.js';
import {
  workspace,
  openDeliveryChecklist,
  switchWorkspaceMode,
  toggleProjectDrawer,
  toggleInspector,
  toggleWorkbench,
  openWorkbench,
  toggleEditorLayout,
  toggleZenMode,
} from './workspace.svelte.js';
import { documentsStore } from './documents.svelte.js';
import { settingsStore } from './settings.svelte.js';
import { editorState, requestJumpToRow } from './editor.svelte.js';
import { isAnySystemDialogOpen, openEncodingDialog, openExportDialog, confirmDialog } from './dialogs.svelte.js';
import { pickProjectFolder } from './project.svelte.js';
import {
  glossaryState,
  openGlossaryExtractor,
  applyGlossaryToActiveDoc,
} from './glossary.svelte.js';
import { harvestTmFromDoc } from './tm.svelte.js';
import { lookupByPreference, openDictInspector } from './dict.svelte.js';
import { translateSingleRow, stopBatchMt, mtState, bumpRowEditVersion } from './mt.svelte.js';
import {
  setProofEnabled,
  approveAndContinue,
  toggleRowIssue,
  toggleRowPin,
  jumpNextPin,
  loadProjectKanaWhitelist,
  exportProofReport,
  scheduleProofSave,
  notifyProofChanged,
} from './proof.svelte.js';
import {
  previewNormalizePlan,
  runInconsistencyScan,
} from './workbench.svelte.js';
import { captureDocSnapshot } from './history.svelte.js';
import {
  pickAndOpenScript,
  saveActiveDocument,
  saveAllDirtyDocuments,
  exportActiveRecordPack,
  pickAndImportRecordPack,
  scheduleDocAutosave,
  clearDocAutosave,
} from '../services/document-service.js';
import { toast } from './toast.svelte.js';
import { openKbCaptureFromRow, openKbManager } from './proof-kb.svelte.js';

export { IS_NO_MT };

export const appCommands = createCommandRegistry({
  noMt: IS_NO_MT,
  getKeymap: () => settingsStore.current.keymap,
  getCommittedKeymap: () => settingsStore.savedKeymap,
});

export const COMMAND_SCOPE_LABELS = { global: '全局', row: '译文', name: '译名', annotation: '批注' };
export const TM_SHORTCUT_COMMANDS = ['tm.applyFirst', 'tm.applySecond', 'tm.applyThird'];
export const ROW_TERM_COMMANDS = ['row.insertTerm1', 'row.insertTerm2', 'row.insertTerm3'];

export const shortcutLabel = (id) => appCommands.shortcutLabel(id);
export function shortcutHint(id, text = '') {
  const label = shortcutLabel(id);
  return label ? `${text} (${label})` : text;
}

const editorContexts = new WeakMap();

export function registerShortcutContext(el, getContext) {
  editorContexts.set(el, getContext);
  return { destroy: () => editorContexts.delete(el) };
}

export function focusedShortcutContext(el) {
  const ctx = el?.isConnected ? editorContexts.get(el)?.(el) : null;
  return ctx?.docId === documentsStore.activeId ? ctx : null;
}

function captureEditorLine({ docId, rowIndex, field, el }) {
  const selectedText = field === 'translation'
    ? el?.value.slice(el.selectionStart, el.selectionEnd).trim()
    : '';
  return openKbCaptureFromRow({
    doc: documentsStore.getById(docId),
    rowIndex,
    fieldOverride: field,
    selectedText: selectedText || (field === 'translation' ? globalThis.getSelection?.()?.toString().trim() : ''),
  });
}

const THEME_ORDER = ['dark', 'light', 'bw'];
const THEME_NAMES = { dark: '夜读', light: '昼笺', bw: '墨影' };

const DENSITY_ORDER = ['compact', 'cozy', 'loose'];
const DENSITY_NAMES = { compact: '紧凑', cozy: '标准', loose: '宽松' };

function jumpUntranslated(direction = 1) {
  const doc = documentsStore.active;
  if (!doc || !doc.paras.length) return;
  const n = doc.paras.length;
  const start = Number.isInteger(doc.activeRowIndex) ? doc.activeRowIndex : 0;
  const spFilter = editorState.speakerFilter;
  if (spFilter) {
    for (let step = 1; step <= n; step++) {
      const idx = (start + direction * step + n) % n;
      const row = doc.paras[idx];
      if (row && !row.isName && row.name === spFilter && !row.done) {
        requestJumpToRow(idx, { docId: doc.id, center: true, focus: true });
        return;
      }
    }
    toast.info(`角色「${spFilter}」已全部翻译完成，可退出专席继续其余台词`);
    return;
  }
  for (let step = 1; step <= n; step++) {
    const idx = (start + direction * step + n) % n;
    if (!doc.paras[idx]?.done) {
      requestJumpToRow(idx, { docId: doc.id, center: true, focus: true });
      return;
    }
  }
  toast.success('当前文档已全部翻译完成！');
}

appCommands.registerMany([
  {
    id: 'mode.translate', title: '切换到翻译工作模式', group: '工作模式', shortcut: 'Ctrl+1',
    keywords: ['translate', 'workspace'], run: () => switchWorkspaceMode('translate'),
  },
  {
    id: 'mode.review', title: '切换到校对工作模式', group: '工作模式', shortcut: 'Ctrl+2',
    keywords: ['review', 'workspace'], run: () => switchWorkspaceMode('review'),
  },
  {
    id: 'mode.deliver', title: '切换到交付工作模式', group: '工作模式', shortcut: 'Ctrl+3',
    keywords: ['deliver', 'workspace'], run: () => switchWorkspaceMode('deliver'),
  },
  // ── 文件与项目 ──
  {
    id: 'file.open',
    title: '打开脚本文件',
    group: '文件',
    shortcut: 'Ctrl+O',
    keywords: ['import', 'open', 'txt', 'ks', '导入'],
    run: () => pickAndOpenScript(),
  },
  {
    id: 'file.openFolder',
    title: '打开项目文件夹',
    group: '文件',
    keywords: ['folder', 'dir', '目录'],
    run: async () => {
      workspace.projectDrawerOpen = true;
      if (await pickProjectFolder()) await loadProjectKanaWhitelist();
    },
  },
  {
    id: 'file.save',
    title: '保存原文件',
    group: '文件',
    shortcut: 'Ctrl+S',
    keywords: ['save', 'write'],
    when: (ctx) => !!ctx.hasDoc,
    run: () => saveActiveDocument(),
  },
  {
    id: 'project.deliveryChecklist',
    modes: ['deliver'],
    title: '打开项目交付清单',
    group: '文件',
    keywords: ['delivery', 'checklist', '交付', '项目'],
    run: openDeliveryChecklist,
  },
  {
    id: 'file.saveAll',
    title: '保存全部已打开文档',
    group: '文件',
    shortcut: 'Ctrl+Shift+S',
    when: (ctx) => !!ctx.anyDirty,
    run: () => saveAllDirtyDocuments(),
  },
  {
    id: 'file.export',
    modes: ['deliver'],
    title: '导出译文副本（原格式 / 双语 / 纯译文 / CSV / Markdown）',
    group: '文件',
    keywords: ['export', 'csv', 'markdown', 'obsidian'],
    when: (ctx) => !!ctx.hasDoc,
    run: () => openExportDialog(),
  },
  {
    id: 'file.encoding',
    title: '文件编码与重新解码（UTF-8 / Shift-JIS / UTF-16）',
    group: '文件',
    keywords: ['encoding', 'sjis', 'utf8', '乱码'],
    when: (ctx) => !!ctx.hasDoc,
    run: () => openEncodingDialog(),
  },
  {
    id: 'file.importRecordPack',
    title: '导入跨设备记录包 (.galweave.json)',
    group: '文件',
    keywords: ['record', 'pack', 'sync', '跨设备'],
    run: () => pickAndImportRecordPack(),
  },
  {
    id: 'file.exportRecordPack',
    title: '导出跨设备记录包',
    group: '文件',
    when: (ctx) => !!ctx.hasDoc,
    run: () => exportActiveRecordPack(),
  },

  // ── 编辑与导航 ──
  {
    id: 'edit.undo',
    title: '撤销',
    group: '编辑',
    shortcut: 'Ctrl+Z',
    when: (ctx) => !!ctx.canUndo,
    run: () => {
      const doc = documentsStore.active;
      if (!doc) return false;
      const ok = documentsStore.undo(doc.id);
      if (ok) {
        for (const rowIdx of doc.lastMutatedRows || []) bumpRowEditVersion(doc.id, rowIdx);
        if (doc.lastMutatedPr) {
          scheduleProofSave(doc);
          notifyProofChanged();
        }
        scheduleDocAutosave(doc);
      }
      return ok;
    },
  },
  {
    id: 'edit.redo',
    title: '重做',
    group: '编辑',
    shortcut: 'Ctrl+Y',
    when: (ctx) => !!ctx.canRedo,
    run: () => {
      const doc = documentsStore.active;
      if (!doc) return false;
      const ok = documentsStore.redo(doc.id);
      if (ok) {
        for (const rowIdx of doc.lastMutatedRows || []) bumpRowEditVersion(doc.id, rowIdx);
        if (doc.lastMutatedPr) {
          scheduleProofSave(doc);
          notifyProofChanged();
        }
        scheduleDocAutosave(doc);
      }
      return ok;
    },
  },
  {
    id: 'nav.nextUntranslated',
    modes: ['translate'],
    title: '跳到下一未翻译行',
    group: '导航',
    shortcut: 'F2',
    keywords: ['next', 'todo', '未翻译'],
    when: (ctx) => !!ctx.hasDoc,
    run: () => jumpUntranslated(1),
  },
  {
    id: 'nav.prevUntranslated',
    title: '跳到上一未翻译行',
    group: '导航',
    shortcut: 'Shift+F2',
    keywords: ['prev', 'todo', '未翻译'],
    when: (ctx) => !!ctx.hasDoc,
    run: () => jumpUntranslated(-1),
  },
  {
    id: 'nav.find',
    title: '本文件查找',
    group: '搜索',
    shortcut: 'Ctrl+F',
    when: (ctx) => !!ctx.hasDoc,
    run: () => {
      workspace.findBarOpen = true;
    },
  },
  {
    id: 'nav.replace',
    title: '本文件查找与替换',
    group: '搜索',
    shortcut: 'Ctrl+H',
    when: (ctx) => !!ctx.hasDoc,
    run: () => {
      workspace.findBarOpen = true;
      workspace.replaceOpen = true;
    },
  },
  {
    id: 'nav.crossSearch',
    modes: ['translate', 'review'],
    title: '跨文件搜索与译法查重',
    group: '搜索',
    shortcut: 'Ctrl+Shift+F',
    keywords: ['search', 'duplicate', '查重', '全局'],
    run: () => openWorkbench('search'),
  },
  {
    id: 'nav.inconsistency',
    modes: ['review'],
    title: '译法不一致查重',
    group: '搜索',
    keywords: ['dup', 'consistency', '不一致'],
    run: () => {
      openWorkbench('dup');
      void runInconsistencyScan();
    },
  },
  {
    id: 'workbench.rawSource',
    modes: ['deliver'],
    title: '查看原始文本 / 未规则化句子',
    group: '工作台',
    keywords: ['raw', 'source', 'unmatched', '原始', '未规则化', '原句'],
    when: (ctx) => !!ctx.hasDoc,
    run: () => openWorkbench('raw'),
  },

  // ── 机器翻译（无机翻构建自动隐藏） ──
  {
    id: 'mt.currentRow',
    title: '机翻当前行',
    group: '机翻',
    shortcut: 'Ctrl+Enter',
    noMtHidden: true,
    when: (ctx) => !!ctx.hasDoc,
    run: () => {
      const doc = documentsStore.active;
      if (!doc) return;
      void translateSingleRow(doc.activeRowIndex, { doc });
    },
  },
  {
    id: 'mt.batch',
    modes: ['translate'],
    title: '批量翻译未翻译行',
    group: '机翻',
    noMtHidden: true,
    when: (ctx) => !!ctx.hasDoc,
    run: () => openWorkbench('mt'),
  },
  {
    id: 'mt.stopBatch',
    title: '停止正在运行的批量机翻',
    group: '机翻',
    noMtHidden: true,
    when: () => !!mtState.batchRunning,
    run: () => stopBatchMt(),
  },
  {
    id: 'mt.settings',
    title: '机器翻译配置',
    group: '机翻',
    noMtHidden: true,
    run: () => {
      workspace.settingsSection = 'mt';
      workspace.settingsOpen = true;
    },
  },

  // ── 校对、术语与词典 ──
  {
    id: 'proof.toggle',
    modes: ['review'],
    title: '开启 / 关闭当前文档校对',
    group: '校对',
    keywords: ['proof', 'review'],
    when: (ctx) => !!ctx.hasDoc,
    run: () => {
      const doc = documentsStore.active;
      if (!doc) return;
      const next = !doc.proofEnabled;
      setProofEnabled(next, doc);
      if (next) {
        workspace.inspectorOpen = true;
        workspace.inspectorTab = 'proof';
      }
      toast.info(next ? '已开启当前文档校对' : '已关闭当前文档校对');
    },
  },
  {
    id: 'proof.approveNext',
    modes: ['review'],
    title: '通过当前行并跳至下一条校对队列',
    group: '校对',
    shortcut: 'Alt+Enter',
    when: (ctx) => !!ctx.hasDoc && !!documentsStore.active?.proofEnabled,
    run: () => approveAndContinue(),
  },
  {
    id: 'edit.togglePin',
    title: '切换当前行书签',
    group: '编辑',
    shortcut: 'Ctrl+Shift+B',
    when: (ctx) => !!ctx.hasDoc,
    run: () => toggleRowPin(documentsStore.activeRowIndex),
  },
  {
    id: 'nav.nextPin',
    title: '跳到下一个行书签',
    group: '导航',
    when: (ctx) => !!ctx.hasDoc,
    run: () => jumpNextPin(),
  },
  {
    id: 'proof.toggleIssue',
    modes: ['review'],
    title: '标记 / 取消当前行为有问题',
    group: '校对',
    shortcut: 'Alt+W',
    when: (ctx) => !!ctx.hasDoc,
    run: () => {
      const doc = documentsStore.active;
      if (!doc) return;
      toggleRowIssue(doc.activeRowIndex, doc);
    },
  },
  {
    id: 'row.insertNextControl', title: '插入下一个缺失控制符', group: '行内编辑', scope: 'row', shortcut: 'Alt+]',
    when: (ctx) => !!ctx.insertNextControl,
    run: (ctx) => ctx.insertNextControl(),
  },
  {
    id: 'row.insertBreak', title: '插入建议断行', group: '行内编辑', scope: 'row', shortcut: 'Alt+B',
    when: (ctx) => !!ctx.insertBreak,
    run: (ctx) => ctx.insertBreak(),
  },
  {
    id: 'row.insertTerm1', title: '插入当前行第 1 个术语', group: '行内编辑', scope: 'row', shortcut: 'Alt+1',
    when: (ctx) => !!ctx.rowMatchedTerms?.[0],
    run: (ctx) => ctx.insertRowTerm(0),
  },
  {
    id: 'row.insertTerm2', title: '插入当前行第 2 个术语', group: '行内编辑', scope: 'row', shortcut: 'Alt+2',
    when: (ctx) => !!ctx.rowMatchedTerms?.[1],
    run: (ctx) => ctx.insertRowTerm(1),
  },
  {
    id: 'row.insertTerm3', title: '插入当前行第 3 个术语', group: '行内编辑', scope: 'row', shortcut: 'Alt+3',
    when: (ctx) => !!ctx.rowMatchedTerms?.[2],
    run: (ctx) => ctx.insertRowTerm(2),
  },
  {
    id: 'row.replaceTerms', title: '替换当前行术语', group: '行内编辑', scope: 'row', shortcut: 'Alt+T',
    when: (ctx) => !!ctx.replaceTerms,
    run: (ctx) => ctx.replaceTerms(),
  },
  {
    id: 'row.annotate', title: '添加行内批注', group: '校对', scope: 'row', shortcut: 'Alt+A', repeatable: true,
    when: (ctx) => !!ctx.annotate,
    run: (ctx) => ctx.annotate(),
  },
  {
    id: 'row.kbCapture', title: '将译文收入译注库', group: '校对', scope: 'row', shortcut: 'Alt+K',
    when: (ctx) => !!ctx.el,
    run: captureEditorLine,
  },
  {
    id: 'row.navUp', title: '从译文跳到上一行', group: '导航', scope: 'row', shortcut: 'Alt+ArrowUp', repeatable: true,
    when: (ctx) => !!ctx.navigate,
    run: (ctx) => ctx.navigate(-1),
  },
  {
    id: 'row.navDown', title: '从译文跳到下一行', group: '导航', scope: 'row', shortcut: 'Alt+ArrowDown', repeatable: true,
    when: (ctx) => !!ctx.navigate,
    run: (ctx) => ctx.navigate(1),
  },
  {
    id: 'name.replaceTerms', title: '替换当前译名术语', group: '行内编辑', scope: 'name', shortcut: 'Alt+T',
    when: (ctx) => !!ctx.replaceTerms,
    run: (ctx) => ctx.replaceTerms(),
  },
  {
    id: 'name.kbCapture', title: '将译名收入译注库', group: '校对', scope: 'name', shortcut: 'Alt+K',
    when: (ctx) => !!ctx.el,
    run: captureEditorLine,
  },
  {
    id: 'name.navUp', title: '从译名跳到上一行', group: '导航', scope: 'name', shortcut: 'Alt+ArrowUp', repeatable: true,
    when: (ctx) => !!ctx.navigate,
    run: (ctx) => ctx.navigate(-1),
  },
  {
    id: 'name.navDown', title: '从译名跳到下一行', group: '导航', scope: 'name', shortcut: 'Alt+ArrowDown', repeatable: true,
    when: (ctx) => !!ctx.navigate,
    run: (ctx) => ctx.navigate(1),
  },
  {
    id: 'annotation.submit', title: '提交当前批注', group: '校对', scope: 'annotation', shortcut: 'Ctrl+Enter',
    repeatable: true,
    when: (ctx) => !!ctx.el?.form,
    run: (ctx) => { if (!ctx.repeat) ctx.el.form.requestSubmit(); },
  },
  {
    id: 'proof.exportReport',
    modes: ['review', 'deliver'],
    title: '导出当前脚本校对意见报告 (Markdown / Obsidian)',
    group: '校对',
    keywords: ['obsidian', 'report', '校对报告'],
    when: (ctx) => !!ctx.hasDoc,
    run: () => void exportProofReport(),
  },
  {
    id: 'dict.open',
    modes: ['translate'],
    title: '查词（优先划词即查浮卡 / 否则打开词典面板）',
    group: '词典',
    shortcut: 'Ctrl+D',
    run: () => {
      let word = '';
      let x = Math.round(window.innerWidth * 0.45);
      let y = 140;
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      if (activeEl && (activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'INPUT') &&
        Number.isInteger(activeEl.selectionStart) && Number.isInteger(activeEl.selectionEnd) &&
        activeEl.selectionEnd > activeEl.selectionStart) {
        word = String(activeEl.value || '').slice(activeEl.selectionStart, activeEl.selectionEnd).trim();
        const rect = activeEl.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
          x = Math.round(rect.left + 12);
          y = Math.round(rect.bottom + 6);
        }
      }
      const sel = typeof window !== 'undefined' ? window.getSelection?.() : null;
      if (!word && sel) {
        word = sel.toString().trim();
        if (sel.rangeCount > 0) {
          const rect = sel.getRangeAt(0).getBoundingClientRect();
          if (rect.width > 0 || rect.height > 0) {
            x = Math.round(rect.left);
            y = Math.round(rect.bottom + 8);
          }
        }
      }
      if (word && word.length <= 32) {
        void lookupByPreference(word, x, y, 'selection');
        return;
      }
      openDictInspector();
    },
  },
  {
    id: 'glossary.open',
    modes: ['translate'],
    title: '打开术语、人名与人设面板',
    group: '术语',
    run: () => {
      workspace.inspectorOpen = true;
      workspace.inspectorTab = 'glossary';
    },
  },
  {
    id: 'glossary.extract',
    title: '从脚本提取说话人与高频片假名候选',
    group: '术语',
    keywords: ['extract', 'katakana', 'speaker', '提取'],
    when: (ctx) => !!ctx.hasDoc,
    run: () => openGlossaryExtractor(),
  },
  {
    id: 'glossary.apply',
    title: '应用术语表与人名表到当前译文',
    group: '术语',
    when: (ctx) => !!ctx.hasDoc,
    run: () => applyGlossaryToActiveDoc(),
  },
  {
    id: 'tm.harvest',
    title: '从当前文档收割翻译记忆',
    group: '术语',
    when: (ctx) => !!ctx.hasDoc,
    run: async () => {
      const added = await harvestTmFromDoc();
      toast.success(added > 0 ? `已收割 ${added} 条翻译记忆` : '翻译记忆已是最新');
    },
  },
  {
    id: 'tm.applyFirst', title: '套用第 1 条翻译记忆候选', group: '翻译记忆', shortcut: 'Alt+1',
    when: (ctx) => !!ctx.tmSuggestions?.[0],
    run: (ctx) => ctx.applyTmSuggestion(ctx.tmSuggestions[0].entry),
  },
  {
    id: 'tm.applySecond', title: '套用第 2 条翻译记忆候选', group: '翻译记忆', shortcut: 'Alt+2',
    when: (ctx) => !!ctx.tmSuggestions?.[1],
    run: (ctx) => ctx.applyTmSuggestion(ctx.tmSuggestions[1].entry),
  },
  {
    id: 'tm.applyThird', title: '套用第 3 条翻译记忆候选', group: '翻译记忆', shortcut: 'Alt+3',
    when: (ctx) => !!ctx.tmSuggestions?.[2],
    run: (ctx) => ctx.applyTmSuggestion(ctx.tmSuggestions[2].entry),
  },
  {
    id: 'text.normalize',
    title: '规范化译文标点（预览后应用）',
    group: '校对',
    when: (ctx) => !!ctx.hasDoc,
    run: () => previewNormalizePlan(),
  },

  // ── 视图与工作台 ──
  {
    id: 'view.projectDrawer',
    title: '展开 / 收起左侧项目抽屉',
    group: '视图',
    shortcut: 'Ctrl+B',
    run: () => toggleProjectDrawer(),
  },
  {
    id: 'view.inspector',
    title: '展开 / 收起右侧语境助手',
    group: '视图',
    shortcut: 'Ctrl+\\',
    run: () => toggleInspector(),
  },
  {
    id: 'view.workbench',
    title: '展开 / 收起底部工作区',
    group: '视图',
    shortcut: 'Ctrl+J',
    run: () => toggleWorkbench(),
  },
  {
    id: 'view.editorLayout',
    title: '切换台本布局（纵排台本 / 双栏对照）',
    group: '视图',
    keywords: ['split', 'manuscript', '双栏', '纵排'],
    run: () => {
      toggleEditorLayout();
      toast.info(workspace.editorLayout === 'split' ? '已切换为双栏对照视图' : '已切换为纵排台本视图');
    },
  },
  {
    id: 'view.zen',
    title: '开启 / 退出禅意专注模式',
    group: '视图',
    shortcut: 'Ctrl+Shift+Z',
    run: () => toggleZenMode(),
  },
  {
    id: 'view.cycleTheme',
    title: '切换主题（夜读 / 昼笺 / 墨影）',
    group: '外观',
    keywords: ['theme', 'dark', 'light', 'bw'],
    run: () => {
      const cur = settingsStore.current.themeMode;
      const next = THEME_ORDER[(THEME_ORDER.indexOf(cur) + 1) % THEME_ORDER.length];
      settingsStore.setImmediate({ themeMode: next });
      toast.info(`已切换至「${THEME_NAMES[next]}」主题`);
    },
  },
  {
    id: 'view.cycleDensity',
    title: '切换阅读密度（紧凑 / 标准 / 宽松）',
    group: '外观',
    run: () => {
      const cur = settingsStore.current.density;
      const next = DENSITY_ORDER[(DENSITY_ORDER.indexOf(cur) + 1) % DENSITY_ORDER.length];
      settingsStore.setImmediate({ density: next });
      toast.info(`阅读密度：${DENSITY_NAMES[next]}`);
    },
  },
  {
    id: 'app.commandPalette',
    title: '打开命令面板',
    group: '工作台',
    shortcuts: ['Ctrl+K', 'Ctrl+Shift+P'],
    allowInModal: false,
    run: () => {
      workspace.paletteOpen = !workspace.paletteOpen;
    },
  },
  {
    id: 'app.settings',
    title: '打开设置中心',
    group: '工作台',
    shortcut: 'Ctrl+,',
    run: () => {
      workspace.settingsOpen = true;
    },
  },
  {
    id: 'doc.history',
    title: '打开版本历史时间线',
    group: '文件',
    keywords: ['history', 'snapshot', '版本', '快照'],
    when: (ctx) => !!ctx.hasDoc,
    run: () => {
      workspace.historyOpen = true;
    },
  },
  {
    id: 'doc.snapshot',
    title: '立即创建当前文档版本快照',
    group: '文件',
    keywords: ['snapshot', 'backup', '打点'],
    when: (ctx) => !!ctx.hasDoc,
    run: () => void captureDocSnapshot(documentsStore.active, 'manual'),
  },
  {
    id: 'doc.clearProgress',
    title: '清除当前文档本地自动保存进度',
    group: '文件',
    keywords: ['clear', 'reset', '清除进度'],
    when: (ctx) => !!ctx.hasDoc,
    run: async () => {
      const doc = documentsStore.active;
      if (!doc) return;
      const ok = await confirmDialog({
        title: `清除「${doc.name}」的本地进度缓存`,
        message: '此操作会删除该脚本对应的本地自动保存进度文件（不会修改原脚本文件，也不会影响已保存的版本历史快照）。确定清除吗？',
        confirmLabel: '确认清除进度',
        cancelLabel: '取消',
        danger: true,
      });
      if (!ok) return;
      try {
        const cleared = await clearDocAutosave(doc);
        if (cleared) toast.success('已清除该文档的本地自动保存进度缓存');
        else toast.error('清除本地进度失败，部分缓存副本未能删除');
      } catch (e) {
        toast.error(e?.message || '清除进度失败');
      }
    },
  },
  {
    id: 'doc.stats',
    title: '打开翻译进度与统计仪表盘',
    group: '工作台',
    keywords: ['stats', 'eta', '统计', '进度'],
    run: () => {
      workspace.statsOpen = true;
    },
  },
  {
    id: 'kb.open',
    title: '打开校对译注库（浏览、检索与复盘）',
    group: '校对',
    keywords: ['kb', 'knowledge', 'note', 'obsidian', '译注', '知识库', '经验'],
    run: () => openKbManager(),
  },
  {
    id: 'kb.capture',
    title: '收入当前行到译注库',
    group: '校对',
    shortcut: 'Alt+K',
    keywords: ['kb', 'capture', 'bookmark', '收藏', '译注', '积累'],
    when: (ctx) => !!ctx.hasDoc,
    run: () => void openKbCaptureFromRow(),
  },
  {
    id: 'format.wizard',
    title: '打开离线格式 3 步多样本标注向导',
    group: '文件',
    keywords: ['format', 'wizard', 'offline', '格式', '解析'],
    run: () => {
      workspace.settingsSection = 'format';
      workspace.settingsOpen = true;
    },
  },
]);

export function currentCommandContext() {
  const doc = documentsStore.active;
  return {
    hasDoc: !!doc,
    anyDirty: documentsStore.anyDirty,
    canUndo: documentsStore.canUndo,
    canRedo: documentsStore.canRedo,
    modalOpen:
      workspace.paletteOpen ||
      workspace.settingsOpen ||
      workspace.historyOpen ||
      workspace.statsOpen ||
      workspace.kbOpen ||
      workspace.kbCaptureOpen ||
      glossaryState.extractOpen ||
      glossaryState.quickAddOpen ||
      isAnySystemDialogOpen(),
  };
}
