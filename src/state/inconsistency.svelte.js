import {
  normalizeDecisionStore,
  recordKeepDecision,
  removeKeepDecision,
} from '../core/inconsistency-decisions.js';
import { platform } from '../platform/adapter.js';
import { documentsStore } from './documents.svelte.js';
import { getActiveProjectRoot, projectState } from './project.svelte.js';
import { toast } from './toast.svelte.js';

export const inconsistencyState = $state({
  store: normalizeDecisionStore(null),
  deferredOrigs: [],
  filter: 'active',
  speakerFilter: 'all',
  showKept: false,
  loadedKey: '',
});

const sessionDeferrals = Object.create(null);
let pendingStorage = Promise.resolve();

export function getInconsistencyProjectRoot() {
  if (!platform.isDesktop()) return '';
  return getActiveProjectRoot()
    || platform.namespaceFor(documentsStore.getById(documentsStore.activeId)).projectDir
    || '';
}

function decisionScope() {
  const root = getInconsistencyProjectRoot();
  if (root) {
    const path = `${root.replace(/[\\/]+$/, '')}/.galweave/inconsistency-decisions.json`;
    return { key: `file:${path}`, path };
  }
  return { key: `inconsistency-decisions:${projectState.browserProjectId || 'global'}` };
}

export function getInconsistencyScopeKey() {
  return decisionScope().key;
}

function queueStorage(task) {
  const result = pendingStorage.then(task);
  pendingStorage = result.catch(() => {});
  return result;
}

async function loadScope(scope) {
  if (scope.key !== getInconsistencyScopeKey()) return false;
  if (scope.key === inconsistencyState.loadedKey) return true;
  let raw;
  if (scope.path) {
    const meta = await platform.fileMeta(scope.path);
    if (meta?.exists !== false) raw = JSON.parse(await platform.readTextFile(scope.path));
  } else {
    raw = await platform.kvGet(scope.key);
  }
  if (scope.key !== getInconsistencyScopeKey()) return false;
  inconsistencyState.store = normalizeDecisionStore(raw);
  inconsistencyState.deferredOrigs = sessionDeferrals[scope.key] || [];
  inconsistencyState.loadedKey = scope.key;
  return true;
}

export function loadInconsistencyDecisions() {
  const scope = decisionScope();
  return queueStorage(() => loadScope(scope)).catch((error) => {
    toast.error(`读取译法保留记录失败：${error?.message || error}`);
    return false;
  });
}

function clearDeferral(origKey) {
  const origs = inconsistencyState.deferredOrigs.filter((orig) => orig !== origKey);
  sessionDeferrals[inconsistencyState.loadedKey] = origs;
  inconsistencyState.deferredOrigs = origs;
}

function saveDecision(origKey, update) {
  const scope = decisionScope();
  return queueStorage(async () => {
    if (!await loadScope(scope)) return false;
    const next = update(inconsistencyState.store);
    if (scope.path) {
      await platform.writeTextFile(scope.path, JSON.stringify(next, null, 2), { noBackup: true });
    } else if (await platform.kvPut(scope.key, next) === false) {
      throw new Error('浏览器存储写入失败');
    }
    if (scope.key === inconsistencyState.loadedKey) {
      inconsistencyState.store = next;
      clearDeferral(origKey);
    }
    return true;
  }).catch((error) => {
    toast.error(`保存译法保留记录失败：${error?.message || error}`);
    return false;
  });
}

export function keepInconsistencyGroup(group, note) {
  return saveDecision(group.orig, (store) => recordKeepDecision(store, group, { note }));
}

export function deferInconsistencyGroup(group) {
  if (inconsistencyState.loadedKey !== getInconsistencyScopeKey()) return;
  if (inconsistencyState.deferredOrigs.includes(group.orig)) return;
  const origs = [...inconsistencyState.deferredOrigs, group.orig];
  sessionDeferrals[inconsistencyState.loadedKey] = origs;
  inconsistencyState.deferredOrigs = origs;
}

export function restoreInconsistencyGroup(origKey) {
  if (inconsistencyState.loadedKey !== getInconsistencyScopeKey()) return;
  if (!Object.hasOwn(inconsistencyState.store.kept, origKey)) {
    clearDeferral(origKey);
    return;
  }
  return saveDecision(origKey, (store) => removeKeepDecision(store, origKey));
}

export function setInconsistencyFilter(filter) {
  if (['active', 'recheck', 'kept', 'all'].includes(filter)) inconsistencyState.filter = filter;
}

export function setInconsistencySpeakerFilter(filter) {
  if (['all', 'same-speaker', 'cross-speaker'].includes(filter)) inconsistencyState.speakerFilter = filter;
}
