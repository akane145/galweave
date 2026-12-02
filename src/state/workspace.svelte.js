// src/state/workspace.svelte.js — 方案 A（沉浸台本 · 动态双翼）工作台壳体状态

export const workspace = $state({
  // 左侧项目抽屉（默认收起，释放 220+ px 阅读宽度）
  projectDrawerOpen: false,
  // 右侧扁平 4 视图语境助手：'context' | 'dict' | 'glossary' | 'proof'
  inspectorOpen: true,
  inspectorTab: 'context',
  inspectorWidth: 340,
  // 底部非阻塞工作区：'search' | 'dup' | 'replace' | 'mt' | 'normalize' | 'raw'
  workbenchOpen: false,
  workbenchTab: 'search',
  workbenchHeight: 240,
  // 中央台本布局模式：'manuscript'（纵排台本） | 'split'（宽屏双栏对照）
  editorLayout: 'manuscript',
  // 舞台顶部滑出条
  findBarOpen: false,
  replaceOpen: false,
  // 禅意专注模式（收起所有侧翼与底栏）
  zenMode: false,
  // 全局浮层
  paletteOpen: false,
  settingsOpen: false,
  settingsSection: 'appearance',
  historyOpen: false,
  statsOpen: false,
  kbOpen: false,
  kbCaptureOpen: false,
});

export function toggleProjectDrawer() {
  workspace.projectDrawerOpen = !workspace.projectDrawerOpen;
}

export function toggleInspector(tab) {
  if (tab && workspace.inspectorOpen && workspace.inspectorTab === tab) {
    workspace.inspectorOpen = false;
    return;
  }
  if (tab) workspace.inspectorTab = tab;
  workspace.inspectorOpen = true;
}

export function openWorkbench(tab) {
  if (tab) workspace.workbenchTab = tab;
  workspace.workbenchOpen = true;
}

export function toggleWorkbench(tab) {
  if (tab && workspace.workbenchOpen && workspace.workbenchTab === tab) {
    workspace.workbenchOpen = false;
    return;
  }
  if (tab) workspace.workbenchTab = tab;
  workspace.workbenchOpen = !workspace.workbenchOpen;
}

export function toggleEditorLayout() {
  workspace.editorLayout = workspace.editorLayout === 'manuscript' ? 'split' : 'manuscript';
}

export function toggleZenMode() {
  workspace.zenMode = !workspace.zenMode;
}
