// src/state/workspace.svelte.js — 方案 A（沉浸台本 · 动态双翼）工作台壳体状态

import {
  DEFAULT_WORKSPACE_LAYOUT,
  DEFAULT_WORKSPACE_MODE,
  IS_NO_MT,
  WORKSPACE_MODES,
  deliveryReturnMode,
  isWorkspaceMode,
  migrateWorkspaceModes,
  restoreWorkspaceLayout,
  saveWorkspaceLayout,
  syncDocumentProof,
  workspaceModeTransition,
} from '../core/workspace-modes.js';
import { documentsStore } from './documents.svelte.js';
import { setProofEnabled, setProofFilter, setProofPanelMode, setProofQueueKind } from './proof.svelte.js';

export const workspace = $state({
  mode: DEFAULT_WORKSPACE_MODE,
  mainView: 'editor',
  ...DEFAULT_WORKSPACE_LAYOUT,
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

let modeLayouts = $state.raw({});
let lastEditingMode = 'translate';
const layoutOptions = { noMt: IS_NO_MT };

export function workspaceModesSnapshot() {
  return { version: 1, last: workspace.mode, layouts: saveWorkspaceLayout(modeLayouts, workspace.mode, workspace) };
}

export function syncWorkspaceDocumentProof(doc, { entering = false } = {}) {
  const { mode } = workspace;
  const defaults = WORKSPACE_MODES[mode];
  const changed = syncDocumentProof(mode, doc, setProofEnabled);
  if (defaults.proofQueue && (entering || changed)) {
    setProofQueueKind(defaults.proofQueue);
    setProofPanelMode('queue');
    if (doc) setProofFilter(defaults.proofFilter);
  }
}

export function restoreWorkspaceModes(saved) {
  const { last, layouts } = migrateWorkspaceModes(saved, workspace);
  modeLayouts = layouts;
  if (last !== 'deliver') lastEditingMode = last;
  Object.assign(workspace, restoreWorkspaceLayout(layouts, last, workspace, layoutOptions));
  workspace.mode = last;
  workspace.mainView = WORKSPACE_MODES[last].mainView;
  syncWorkspaceDocumentProof(documentsStore.getActiveRaw(), { entering: true });
}

export function switchWorkspaceMode(nextMode) {
  if (!isWorkspaceMode(nextMode)) return;
  if (workspace.mode !== 'deliver') lastEditingMode = workspace.mode;
  if (nextMode !== 'deliver') lastEditingMode = nextMode;
  if (workspace.mode === nextMode) {
    workspace.mainView = WORKSPACE_MODES[nextMode].mainView;
    return;
  }
  const { layouts, layout, mainView } = workspaceModeTransition(workspace, modeLayouts, nextMode, layoutOptions);
  modeLayouts = layouts;
  Object.assign(workspace, layout, { mode: nextMode, mainView });
  syncWorkspaceDocumentProof(documentsStore.getActiveRaw(), { entering: true });
}

export function openDeliveryChecklist() {
  switchWorkspaceMode('deliver');
}

export function closeDeliveryChecklist({ restoreMode = false } = {}) {
  if (restoreMode && workspace.mode === 'deliver') {
    switchWorkspaceMode(deliveryReturnMode(lastEditingMode));
    return;
  }
  workspace.mainView = 'editor';
}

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
