import { normalizePath } from './project-root.js';

function string(value) {
  return typeof value === 'string' && value.trim() ? value : '';
}

function pathKey(path) {
  const normalized = normalizePath(path);
  return /^(?:[a-z]:\/|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

function docKey(doc) {
  return pathKey(doc.path) || doc.name;
}

function rowIndex(value) {
  return Number.isFinite(value) ? Math.max(0, Math.min(Number.MAX_SAFE_INTEGER - 1, Math.floor(value))) : 0;
}

function normalizeDoc(raw) {
  const path = normalizePath(string(raw?.path));
  const name = string(raw?.name) || path.split('/').pop();
  return path || name ? { path, name, activeRowIndex: rowIndex(raw?.activeRowIndex) } : null;
}

export function normalizeSessionSnapshot(raw) {
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { return null; }
  }
  if (raw?.version !== 1 || !Array.isArray(raw.openDocs)) return null;

  const seen = new Set();
  const openDocs = [];
  for (const entry of raw.openDocs) {
    const doc = normalizeDoc(entry);
    if (!doc || seen.has(docKey(doc))) continue;
    seen.add(docKey(doc));
    openDocs.push(doc);
  }
  const key = string(raw.activeKey);
  const active = openDocs.find((doc) => docKey(doc) === (doc.path ? pathKey(key) : key)) || openDocs[0];
  return {
    version: 1,
    projectRoot: normalizePath(string(raw.projectRoot)),
    openDocs,
    activeKey: active?.path || active?.name || '',
    updatedAt: Number.isFinite(raw.updatedAt) ? Math.max(0, raw.updatedAt) : 0,
  };
}

export function buildSessionSnapshot(projectRoot, docs, activeId) {
  const backed = Array.isArray(docs)
    ? docs.filter((doc) => doc && !doc.recordKey && (string(doc.path) || doc.fileBacked || doc.browserHandle))
    : [];
  const active = backed.find((doc) => doc.id === activeId);
  return normalizeSessionSnapshot({
    version: 1,
    projectRoot,
    openDocs: backed,
    activeKey: active && (active.path || active.name),
    updatedAt: Date.now(),
  });
}

export function findResumeRowForDoc(snapshot, doc) {
  const saved = normalizeSessionSnapshot(snapshot);
  if (!saved || !doc) return -1;
  const path = pathKey(string(doc.path));
  const match = (path && saved.openDocs.find((entry) => pathKey(entry.path) === path))
    || saved.openDocs.find((entry) => entry.name === doc.name);
  return match?.activeRowIndex ?? -1;
}

export function describeResumeTarget(snapshot) {
  const saved = normalizeSessionSnapshot(snapshot);
  const targetDoc = saved?.openDocs.find((doc) => (doc.path || doc.name) === saved.activeKey);
  if (!targetDoc) return null;
  return {
    title: `${targetDoc.name} · 第 ${targetDoc.activeRowIndex + 1} 行`,
    subtitle: saved.openDocs.length > 1 ? `共 ${saved.openDocs.length} 个文件` : '',
    targetDoc,
  };
}

/** Restore in tab order. Side effects are supplied by the caller. */
export async function restoreSessionSnapshot(snapshot, {
  openProject,
  openDocument,
  activateDocument,
  shouldContinue = () => true,
}) {
  const saved = normalizeSessionSnapshot(snapshot);
  if (!saved || !shouldContinue()) return false;
  if (saved.projectRoot && openProject) {
    try { await openProject(saved.projectRoot); } catch { /* 文件可独立于项目打开 */ }
  }

  let selected;
  for (const entry of saved.openDocs) {
    if (!shouldContinue()) return false;
    if (!entry.path) continue;
    let doc;
    try { doc = await openDocument(entry); } catch { continue; }
    if (doc && (!selected || entry.path === saved.activeKey)) selected = { doc, entry };
  }
  if (!selected || !shouldContinue()) return false;
  const { doc, entry } = selected;
  const row = Math.min(entry.activeRowIndex, (doc.paras?.length || 0) - 1);
  activateDocument(doc, row);
  return true;
}
