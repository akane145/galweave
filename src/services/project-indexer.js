import { effectiveSourceEncoding, normalizeEncoding } from '../core/encoding.js';
import { isRecordPackJson } from '../core/json-script.js';
import { mergeSavedState } from '../core/parsers.js';
import { summarizeParsedParas } from '../core/project-progress.js';
import { normalizePath, relativeProjectPath } from '../core/project-root.js';
import { platform } from '../platform/adapter.js';
import { applyProofData } from '../state/proof-logic.js';
import { codecFields, parseScriptText, unsupportedNamedScript } from './document-codec.js';

export const PROJECT_SCRIPT_EXT_RE = /\.(txt|ks|scn|scr|dat|json|rpy)$/i;
export const PROJECT_SIDECAR_RE = /\.(?:progress|proof|galweave)\.json$/i;

function entryRelPath(entry, folderPath) {
  return normalizePath(entry.relPath) || (entry.path && folderPath
    ? relativeProjectPath(entry.path, folderPath)
    : entry.name || relativeProjectPath(entry.path));
}

export function listProjectScriptEntries(entries = [], { subDir = '', maxFiles = 200, folderPath } = {}) {
  const prefix = normalizePath(subDir).replace(/^\/+/, '');
  return entries.filter((entry) => {
    if (entry?.kind !== 'file') return false;
    const relPath = entryRelPath(entry, folderPath);
    return PROJECT_SCRIPT_EXT_RE.test(relPath) && !PROJECT_SIDECAR_RE.test(relPath)
      && (!prefix || relPath.startsWith(`${prefix}/`));
  }).slice(0, Math.max(0, maxFiles));
}

export function projectEntryKey(entry) {
  if (entry.recordKey) return platform.namespaceFor(entry).stateKey;
  if (entry.path) {
    const path = normalizePath(entry.path);
    return /^(?:[A-Za-z]:\/|\/\/)/.test(path) ? path.toLowerCase() : path;
  }
  const relPath = normalizePath(entry.relPath || entry.name);
  return entry.projectId ? `browser-dir:${entry.projectId}/${relPath}` : entry.key || relPath;
}

export function findOpenProjectDocument(entry, openDocs) {
  const key = projectEntryKey(entry);
  if (!key) return undefined;
  return openDocs.find((doc) => !doc.recordKey && Boolean(doc.path) === Boolean(entry.path)
    && (projectEntryKey(doc) === key
      || (!doc.key?.startsWith('browser-dir:') && entry.handle && doc.browserHandle === entry.handle)));
}

function makeRecord(entry, doc, folderPath, activeId) {
  const source = doc || entry;
  const relPath = entryRelPath(entry || doc, folderPath);
  const browserProject = !source.path && source.key?.startsWith('browser-dir:')
    ? source.key.slice('browser-dir:'.length).split('/')[0]
    : '';
  return {
    entry,
    key: projectEntryKey(entry || doc),
    name: source.name || relPath.split('/').pop(),
    relPath,
    path: normalizePath(source.path) || null,
    handle: doc?.browserHandle || entry?.handle || null,
    projectId: entry?.projectId || browserProject,
    tabKey: doc?.id || null,
    isOpen: !!doc,
    isCurrent: !!doc && (activeId == null ? !!doc.isCurrent : doc.id === activeId),
    dirty: !!doc?.dirty,
    hasUnsavedAutosave: false,
    writebackDisabled: !!doc?.writebackDisabled,
    sourceEncoding: doc?.sourceEncoding || 'utf-8',
    writeEncoding: doc?.writeEncoding || 'utf-8',
    sourceLossy: !!doc?.sourceLossy,
    ...codecFields(doc),
    offlineRule: doc?.offlineRule || null,
    ambiguous: false,
    paras: [],
    stats: null,
    parseError: null,
  };
}

async function scanEntry(record, { offlineRules, includeProgressOverlay, includeProof, cancelled }) {
  try {
    const source = record.path ? { path: record.path } : await record.handle.getFile();
    if (cancelled()) return null;
    const { content, encoding, bom, lossy } = await platform.readFile(source);
    if (cancelled() || !content?.trim() || content.includes('\0') || isRecordPackJson(content)) return null;
    record.sourceEncoding = normalizeEncoding(encoding || 'utf-8');
    record.writeEncoding = effectiveSourceEncoding(record.sourceEncoding, bom);
    record.sourceLossy = !!lossy;

    const parsed = parseScriptText(content, offlineRules, { fileName: record.relPath });
    record.ambiguous = !!parsed.ambiguousCandidates?.length;
    record.writebackDisabled = record.ambiguous || !!parsed.writebackDisabled;
    if (record.ambiguous) return record;
    if (unsupportedNamedScript(record.relPath, parsed)) return null;
    Object.assign(record, codecFields(parsed));
    record.offlineRule = parsed.offlineRule || null;
    record.paras = parsed.paras;

    // Use the same browser namespace as opening this directory entry in the editor.
    const key = record.path || record.key;
    const [progress, proof] = await Promise.all([
      includeProgressOverlay ? platform.readProgressReadOnly(key) : null,
      includeProof ? platform.readProofReadOnly(key) : null,
    ]);
    if (cancelled()) return null;
    if (progress) {
      const diskParas = record.paras;
      record.paras = mergeSavedState(diskParas, progress.data.paras);
      record.hasUnsavedAutosave = record.paras.some((row, index) =>
        (row.translation || '') !== (diskParas[index].translation || '')
        || (row.nameTr || '') !== (diskParas[index].nameTr || ''));
    }
    if (proof) applyProofData(record.paras, proof);
    record.stats = summarizeParsedParas(record.paras);
  } catch (error) {
    record.parseError = error?.message || String(error);
    record.writebackDisabled = true;
  }
  return record;
}

/**
 * Open documents supply live state without sidecar reads. Progress runs once per processed
 * candidate, including skipped files. Cancellation returns the completed records.
 */
export async function scanProjectScripts({
  entries, openDocs = [], folderPath = null, offlineRules = [], subDir = '', maxFiles = 200,
  includeProof = true, includeProgressOverlay = true, includeUnlistedOpenDocs = entries == null,
  activeId, signal, isCancelled, onProgress,
} = {}) {
  const candidates = listProjectScriptEntries(entries ?? [], { subDir, maxFiles, folderPath });
  const cancelled = () => signal?.aborted || isCancelled?.();
  let files = candidates.map((entry) => ({ entry, doc: findOpenProjectDocument(entry, openDocs) }));
  if (includeUnlistedOpenDocs && !normalizePath(subDir)) {
    const entriesByDoc = new Map(files.filter(({ doc }) => doc).map(({ entry, doc }) => [doc, entry]));
    files = [
      ...openDocs.map((doc) => ({ entry: entriesByDoc.get(doc) || null, doc })),
      ...files.filter(({ doc }) => !doc),
    ];
  }
  const records = [];
  for (let i = 0; i < files.length && !cancelled(); i++) {
    const { entry, doc } = files[i];
    const record = makeRecord(entry, doc, folderPath, activeId);
    if (doc) {
      record.paras = doc.paras || [];
      record.stats = summarizeParsedParas(record.paras);
    }
    const result = doc ? record : await scanEntry(record, { offlineRules, includeProgressOverlay, includeProof, cancelled });
    if (cancelled()) break;
    if (result) records.push(result);
    onProgress?.({ done: i + 1, total: files.length, record: result });
    if ((i + 1) % 6 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return records;
}
