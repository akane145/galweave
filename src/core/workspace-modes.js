export const DEFAULT_WORKSPACE_MODE = 'translate';
export const IS_NO_MT = typeof __GALWEAVE_NO_MT__ !== 'undefined' && __GALWEAVE_NO_MT__;

export const DEFAULT_WORKSPACE_LAYOUT = {
  projectDrawerOpen: false,
  inspectorOpen: true,
  inspectorTab: 'context',
  inspectorWidth: 340,
  workbenchOpen: false,
  workbenchTab: 'search',
  workbenchHeight: 240,
  editorLayout: 'manuscript',
};

export const WORKSPACE_MODES = {
  translate: {
    label: '翻译',
    mainView: 'editor',
    proofEnabled: false,
    layout: { inspectorOpen: true, inspectorTab: 'context', workbenchOpen: false },
    inspector: ['context', 'dict', 'glossary'],
    workbench: ['search', 'corpus', ...(IS_NO_MT ? [] : ['mt'])],
  },
  review: {
    label: '校对',
    mainView: 'editor',
    proofEnabled: true,
    proofFilter: 'pending',
    proofQueue: 'pending',
    layout: { inspectorOpen: true, inspectorTab: 'proof', workbenchOpen: false, workbenchTab: 'replace' },
    inspector: ['proof', 'context'],
    workbench: ['replace', 'dup', 'search'],
  },
  deliver: {
    label: '交付',
    mainView: 'delivery',
    layout: { projectDrawerOpen: true, inspectorOpen: false, workbenchTab: 'replace' },
    inspector: ['proof', 'context'],
    workbench: ['replace', 'raw'],
  },
};

const modeIds = Object.keys(WORKSPACE_MODES);
const inspectorTabs = new Set(modeIds.flatMap((mode) => WORKSPACE_MODES[mode].inspector));
const workbenchTabs = new Set([...modeIds.flatMap((mode) => WORKSPACE_MODES[mode].workbench), 'normalize']);

export function isWorkspaceMode(mode) {
  return modeIds.includes(mode);
}

function readLayout(layout) {
  const valid = {};
  for (const [key, fallback] of Object.entries(DEFAULT_WORKSPACE_LAYOUT)) {
    const value = layout?.[key];
    if (typeof value === typeof fallback && (typeof value !== 'number' || (Number.isFinite(value) && value > 0))) {
      valid[key] = value;
    }
  }
  if (!inspectorTabs.has(valid.inspectorTab)) delete valid.inspectorTab;
  if (!workbenchTabs.has(valid.workbenchTab)) delete valid.workbenchTab;
  if (!['manuscript', 'split'].includes(valid.editorLayout)) delete valid.editorLayout;
  return valid;
}

export function saveWorkspaceLayout(layouts, mode, workspace) {
  return { ...layouts, [mode]: readLayout(workspace) };
}

export function restoreWorkspaceLayout(layouts, mode, current = {}, { noMt = false } = {}) {
  const preset = WORKSPACE_MODES[mode];
  const layout = {
    ...DEFAULT_WORKSPACE_LAYOUT,
    projectDrawerOpen: current.projectDrawerOpen ?? DEFAULT_WORKSPACE_LAYOUT.projectDrawerOpen,
    ...preset.layout,
    ...readLayout(layouts[mode]),
  };
  if (noMt && layout.workbenchTab === 'mt') layout.workbenchTab = preset.workbench[0];
  return layout;
}

export function migrateWorkspaceModes(saved, current) {
  if (saved?.version !== 1) {
    return {
      version: 1, last: DEFAULT_WORKSPACE_MODE,
      layouts: saveWorkspaceLayout({}, DEFAULT_WORKSPACE_MODE, current),
    };
  }
  const layouts = {};
  for (const mode of modeIds) {
    if (saved.layouts?.[mode]) layouts[mode] = readLayout(saved.layouts[mode]);
  }
  return { version: 1, last: isWorkspaceMode(saved.last) ? saved.last : DEFAULT_WORKSPACE_MODE, layouts };
}

export function workspaceModeTransition(current, layouts, nextMode, options) {
  const nextLayouts = saveWorkspaceLayout(layouts, current.mode, current);
  return {
    layouts: nextLayouts,
    layout: restoreWorkspaceLayout(nextLayouts, nextMode, current, options),
    mainView: WORKSPACE_MODES[nextMode].mainView,
  };
}

export function deliveryReturnMode(lastEditingMode) {
  return lastEditingMode === 'review' ? 'review' : 'translate';
}

export function workspaceTabModes(panel, id) {
  return modeIds.filter((mode) => WORKSPACE_MODES[mode][panel].includes(id));
}

export function partitionWorkspaceTabs(tabs, panel, mode, activeId, { noMt = false } = {}) {
  const order = WORKSPACE_MODES[mode][panel];
  const primary = [];
  const overflow = [];
  let activeOverflow;
  for (const tab of tabs) {
    if (noMt && tab.id === 'mt') continue;
    if (tab.modes.includes(mode)) primary.push(tab);
    else if (tab.id === activeId) activeOverflow = tab;
    else overflow.push(tab);
  }
  primary.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  if (activeOverflow) primary.push(activeOverflow);
  return { primary, overflow };
}

export function syncDocumentProof(mode, doc, setEnabled) {
  const enabled = WORKSPACE_MODES[mode].proofEnabled;
  if (!doc || enabled === undefined || !!doc.proofEnabled === enabled) return false;
  setEnabled(enabled, doc);
  return true;
}
