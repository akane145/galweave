import { tick } from 'svelte';
import { evaluateScriptDelivery, filterChecklistBySubDir } from '../core/delivery-checklist.js';
import { scanProjectScripts, findOpenProjectDocument, projectEntryKey } from '../services/project-indexer.js';
import { batchExportChecklistItems, openProjectTreeEntry, openScriptPath } from '../services/document-service.js';
import { documentsStore } from './documents.svelte.js';
import { requestJumpToRow, setSpeakerFilter } from './editor.svelte.js';
import { getActiveProjectRoot, loadProjectOfflineRules, projectState } from './project.svelte.js';
import { getEffectiveKanaWhitelist, loadProjectKanaWhitelist, proofState, setProofFilter, setProofIssueCategory, setProofPanelMode, setProofQueueKind } from './proof.svelte.js';
import { settingsStore } from './settings.svelte.js';
import { toast } from './toast.svelte.js';
import { closeDeliveryChecklist, switchWorkspaceMode, workspace } from './workspace.svelte.js';

export const deliveryState = $state({
  scanning: false,
  scanDone: 0,
  scanTotal: 0,
  subDir: '',
  filter: 'all',
  items: [],
  lastScannedAt: 0,
  exporting: false,
  exportFormat: 'original',
  lastExportReport: null,
});

let scanScope = $state.raw(null);
let closedVersion = $state(0);
documentsStore.onClose(() => { closedVersion++; });

function projectEntries() {
  return getActiveProjectRoot() || projectState.browserDirHandle ? projectState.entries : undefined;
}

export function deliveryChecklistNeedsScan() {
  return !scanScope || scanScope.entries !== projectEntries()
    || (scanScope.entries != null && scanScope.closedVersion !== closedVersion);
}

function qaOptions() {
  const { checkControls, widthLimit, byteLimit, byteEncoding } = settingsStore.current;
  return { checkControls, widthLimit, byteLimit, byteEncoding, kanaWhitelist: getEffectiveKanaWhitelist() };
}

export async function refreshDeliveryChecklist() {
  const entries = projectEntries();
  const scope = { entries, closedVersion };
  if (scanScope?.entries !== entries) {
    deliveryState.subDir = '';
    deliveryState.items = [];
    deliveryState.lastScannedAt = 0;
    deliveryState.lastExportReport = null;
  }
  scanScope = scope;
  deliveryState.scanning = true;
  deliveryState.scanDone = 0;
  deliveryState.scanTotal = 0;
  const isCancelled = () => scanScope !== scope || projectEntries() !== entries
    || (entries != null && scope.closedVersion !== closedVersion);
  try {
    const [offlineRules] = await Promise.all([loadProjectOfflineRules(), loadProjectKanaWhitelist()]);
    if (isCancelled()) return;
    const records = await scanProjectScripts({
      entries,
      folderPath: getActiveProjectRoot(),
      openDocs: documentsStore.list,
      offlineRules,
      maxFiles: Infinity,
      includeProof: true,
      includeProgressOverlay: true,
      isCancelled,
      onProgress({ done, total }) {
        deliveryState.scanDone = done;
        deliveryState.scanTotal = total;
      },
    });
    if (isCancelled()) return;
    const qaOpts = qaOptions();
    deliveryState.items = records.map((record) => evaluateScriptDelivery(record, { qaOpts }));
    deliveryState.lastScannedAt = Date.now();
  } catch (error) {
    if (!isCancelled()) toast.error(`扫描交付清单失败：${error?.message || error}`);
  } finally {
    if (scanScope === scope) deliveryState.scanning = false;
  }
}

function evaluateOpenDoc(doc, qaOpts, record) {
  return evaluateScriptDelivery({
    ...record,
    key: record?.key || projectEntryKey(doc),
    relPath: record?.relPath || doc.relPath || doc.name,
    name: doc.name,
    path: doc.path,
    handle: doc.browserHandle,
    tabKey: doc.id,
    isOpen: true,
    paras: doc.paras,
    dirty: doc.dirty,
    hasUnsavedAutosave: false,
    writeEncoding: doc.writeEncoding,
    sourceLossy: doc.sourceLossy,
    writebackDisabled: doc.writebackDisabled,
    codecMeta: doc.codecMeta,
    tokenProfile: doc.tokenProfile,
    parseError: null,
    ambiguous: false,
  }, { qaOpts });
}

const indexedItems = $derived.by(() => {
  const qaOpts = qaOptions();
  return deliveryState.items.map((item) => item.isOpen ? item : evaluateScriptDelivery(item, { qaOpts }));
});

const liveItems = $derived.by(() => {
  void documentsStore.contentVersion;
  void proofState.version;
  const docs = documentsStore.list;
  const qaOpts = qaOptions();
  const entries = projectEntries();
  if (!entries) return docs.map((doc) => evaluateOpenDoc(doc, qaOpts));
  if (scanScope?.entries !== entries) return [];
  const byKey = new Map(docs.map((doc) => [projectEntryKey(doc), doc]));
  return indexedItems.map((item) => {
    const doc = byKey.get(item.key) || (item.entry && findOpenProjectDocument(item.entry, docs));
    if (doc) return evaluateOpenDoc(doc, qaOpts, item);
    return item.isOpen ? { ...item, isOpen: false, tabKey: null } : item;
  });
});

export function getDeliveryDirectoryItems() {
  return filterChecklistBySubDir(liveItems, deliveryState.subDir);
}

export function getFilteredDeliveryItems() {
  const items = getDeliveryDirectoryItems();
  if (deliveryState.filter === 'all') return items;
  return items.filter((item) => item.ready === (deliveryState.filter === 'ready'));
}

export async function jumpToChecklistIssue(item, kind) {
  const row = {
    untranslated: item.firstUntranslatedRow,
    control: item.firstControlRow,
    annotation: item.firstAnnotationRow,
    overflow: item.firstOverflowRow,
    kana: item.firstKanaRow,
  }[kind];
  if (!(row >= 0)) return;
  closeDeliveryChecklist();
  let doc = item.tabKey && documentsStore.getById(item.tabKey);
  if (doc) documentsStore.activate(doc.id);
  else if (item.entry) doc = await openProjectTreeEntry(item.entry);
  else if (item.path) doc = await openScriptPath(item.path);
  await tick();
  if (!doc || documentsStore.activeId !== doc.id || workspace.mainView !== 'editor') return;
  if (settingsStore.current.deliveryAutoModeLanding) {
    switchWorkspaceMode(kind === 'untranslated' ? 'translate' : 'review');
  }
  setSpeakerFilter('');
  setProofFilter('all');
  if (kind !== 'untranslated') {
    workspace.inspectorOpen = true;
    workspace.inspectorTab = 'proof';
    if (kind === 'annotation') {
      setProofIssueCategory('all');
      setProofQueueKind('issues');
      setProofPanelMode('queue');
    } else {
      setProofIssueCategory(kind);
      setProofPanelMode('issues');
    }
  }
  requestJumpToRow(row, { docId: doc.id });
}

export async function runChecklistExport(format = deliveryState.exportFormat) {
  if (deliveryState.scanning || deliveryState.exporting) return;
  const records = getFilteredDeliveryItems();
  if (!records.length) return;
  const entries = projectEntries();
  deliveryState.exporting = true;
  deliveryState.lastExportReport = null;
  try {
    const report = await batchExportChecklistItems(records, { format });
    if (entries === projectEntries()) deliveryState.lastExportReport = report;
  } catch (error) {
    toast.error(`批量导出失败：${error?.message || error}`);
  } finally {
    deliveryState.exporting = false;
  }
}
