// src/state/proof-kb.svelte.js — 译注库（校对积累知识库）响应式状态与双端持久化协调层
//
// 职责：
//   1. 桌面端调用独立 SQLite (proof-kb.db)，浏览器端调用独立 IndexedDB (galweave_proof_kb_v1)，绝不静默吞错；
//   2. 合并并发加载并记录加载期间到达的跨标签页通知，拒绝旧快照覆盖新状态；损坏记录明确告警并阻止不完整整库备份；
//   3. 统一行内/右键/改动/MT对比/划词 5 大极速收录入口，本地落盘与可选 Obsidian 导出解耦；
//   4. 支持 Obsidian `校对案例/*.md` 显式三方对比导回（单事务条件提交、保留本地专属字段）、批量归档与作用域锁定式转化术语/片段。

import {
  KB_TYPES,
  buildCaptureDraft,
  buildKbIndex,
  classifyObsidianImport,
  cleanStringList,
  computeSyncDigest,
  diffObsidianSyncFields,
  generateKbId,
  isValidUuid,
  mergeObsidianFieldsIntoLocal,
  normalizeKbEntry,
  nowIsoString,
  parseObsidianCaseMarkdown,
  resolveUniqueChangeRowIndex,
  serializeKbEntryToObsidianMd,
  validateKbDraft,
} from '../core/proof-kb.js';
import {
  idbBatchSaveConditionalKbEntries,
  idbBatchUpsertKbEntries,
  idbDeleteKbEntry,
  idbGetKbMeta,
  idbListKbEntries,
  idbSaveKbEntry,
  idbSetKbMeta,
} from '../core/proof-kb-idb.js';
import { openCaseFile, saveCaseFile } from '../core/obsidian-files.js';
import * as fsx from '../core/fs.js';
import { platform } from '../platform/adapter.js';
import { documentsStore } from './documents.svelte.js';
import { workspace } from './workspace.svelte.js';
import { toast } from './toast.svelte.js';
import { confirmDialog } from './dialogs.svelte.js';
import {
  getChangesForDoc,
  getRowMtBaselineText,
  pickObsidianVault,
  proofState,
  settleRowInput,
} from './proof.svelte.js';
import {
  addSnippetEntry,
  addTermEntry,
  currentGlossaryNamespace,
  glossaryState,
} from './glossary.svelte.js';

const IS_NO_MT = typeof __GALWEAVE_NO_MT__ !== 'undefined' && __GALWEAVE_NO_MT__;
const META_RECENT_PROJECTS = 'recent_projects_v1';
const META_PROJECT_BY_DIR = 'project_by_dir_v1';
const CHANNEL_NAME = 'galweave-proof-kb-sync';

let tauriInvokePromise = null;
async function invokeTauri(cmd, args) {
  if (!tauriInvokePromise) {
    tauriInvokePromise = import('@tauri-apps/api/core').then((m) => m.invoke);
  }
  const invoke = await tauriInvokePromise;
  return invoke(cmd, args);
}

let inFlightLoad = null;
let loadSeq = 0;
let pendingReload = false;

let syncChannel = null;
if (typeof BroadcastChannel !== 'undefined') {
  try {
    syncChannel = new BroadcastChannel(CHANNEL_NAME);
    syncChannel.onmessage = (ev) => {
      if (ev?.data?.type === 'kb-changed') {
        if (inFlightLoad) {
          pendingReload = true;
        } else if (proofKbState.loaded) {
          void reloadProofKb();
        }
      }
    };
  } catch { /* 忽略不支持 BroadcastChannel 的环境 */ }
}

function broadcastKbChanged() {
  try {
    syncChannel?.postMessage({ type: 'kb-changed', at: Date.now() });
  } catch { /* 忽略 */ }
}

export const proofKbState = $state({
  loaded: false,
  loading: false,
  saving: false,
  incompleteSnapshot: false,
  corruptCount: 0,
  entries: [],
  index: buildKbIndex([]),
  version: 0,
  dbPath: '',
  recentProjects: [],
  projectByDir: {},
  captureDraft: null,
  captureMode: 'create',
  captureExpectedRev: null,
  dialogInitialQuery: '',
  dialogSelectedId: '',
});

function setEntries(list) {
  const normalized = (Array.isArray(list) ? list : [])
    .map((item) => normalizeKbEntry(item))
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  proofKbState.entries = normalized;
  proofKbState.index = buildKbIndex(normalized);
  proofKbState.version += 1;
}

async function readMetaJson(key, fallback) {
  try {
    if (platform.isDesktop()) {
      const raw = await invokeTauri('proof_kb_meta_get', { key });
      return raw ? JSON.parse(raw) : fallback;
    }
    const val = await idbGetKbMeta(key);
    return val !== undefined ? val : fallback;
  } catch {
    return fallback;
  }
}

async function writeMetaJson(key, value) {
  try {
    if (platform.isDesktop()) {
      await invokeTauri('proof_kb_meta_set', { key, value: JSON.stringify(value) });
    } else {
      await idbSetKbMeta(key, value);
    }
  } catch { /* 元数据写失败不阻断主保存 */ }
}

function docDirKey(doc) {
  if (!doc) return '';
  const ns = platform.namespaceFor(doc);
  return ns.projectDir || ns.stateKey || doc.name || '';
}

async function rememberProjectName(project, doc = null) {
  const name = String(project || '').trim();
  if (!name) return;
  const nextRecent = [name, ...proofKbState.recentProjects.filter((x) => x !== name)].slice(0, 16);
  proofKbState.recentProjects = nextRecent;
  await writeMetaJson(META_RECENT_PROJECTS, nextRecent);
  const dk = docDirKey(doc);
  if (dk) {
    const nextMap = { ...proofKbState.projectByDir, [dk]: name };
    proofKbState.projectByDir = nextMap;
    await writeMetaJson(META_PROJECT_BY_DIR, nextMap);
  }
}

function isValidStoredKbRecord(obj) {
  return Boolean(
    obj
    && typeof obj === 'object'
    && !Array.isArray(obj)
    && isValidUuid(obj.id)
    && KB_TYPES.includes(obj.type)
    && Number.isInteger(obj.revision)
    && obj.revision >= 1,
  );
}

export function reloadProofKb() {
  if (inFlightLoad) {
    pendingReload = true;
    return inFlightLoad;
  }
  const mySeq = ++loadSeq;
  proofKbState.loading = true;
  inFlightLoad = (async () => {
    try {
      let parsed = [];
      let corrupt = 0;
      if (platform.isDesktop()) {
        const res = await invokeTauri('proof_kb_list', {});
        if (mySeq !== loadSeq) {
          pendingReload = true;
          return false;
        }
        proofKbState.dbPath = res?.dbPath || '';
        for (const raw of res?.entries || []) {
          try {
            const obj = JSON.parse(raw);
            if (isValidStoredKbRecord(obj)) parsed.push(obj);
            else corrupt += 1;
          } catch {
            corrupt += 1;
          }
        }
      } else {
        const list = await idbListKbEntries();
        if (mySeq !== loadSeq) {
          pendingReload = true;
          return false;
        }
        proofKbState.dbPath = '浏览器本地 IndexedDB';
        for (const item of list || []) {
          if (isValidStoredKbRecord(item)) parsed.push(item);
          else corrupt += 1;
        }
      }
      const [recent, byDir] = await Promise.all([
        readMetaJson(META_RECENT_PROJECTS, []),
        readMetaJson(META_PROJECT_BY_DIR, {}),
      ]);
      if (mySeq !== loadSeq) {
        pendingReload = true;
        return false;
      }
      proofKbState.corruptCount = corrupt;
      proofKbState.incompleteSnapshot = corrupt > 0;
      setEntries(parsed);
      proofKbState.recentProjects = Array.isArray(recent) ? recent : [];
      proofKbState.projectByDir = byDir && typeof byDir === 'object' ? byDir : {};
      proofKbState.loaded = true;
      if (corrupt > 0) {
        toast.warning(`译注库中有 ${corrupt} 条记录解析损坏，已暂停整库导出以防覆盖完整备份`);
      }
      return true;
    } catch (e) {
      if (mySeq === loadSeq) {
        proofKbState.incompleteSnapshot = true;
        toast.error(e?.message || '读取译注库失败');
      }
      return false;
    } finally {
      proofKbState.loading = false;
      inFlightLoad = null;
      if (pendingReload) {
        pendingReload = false;
        void reloadProofKb();
      }
    }
  })();
  return inFlightLoad;
}

export async function loadProofKb() {
  if (proofKbState.loaded && !inFlightLoad) return true;
  return reloadProofKb();
}

/** 从当前行、改动记录、MT 对比或划词弹窗打开极速收录框（调用瞬间冻结快照） */
export async function openKbCaptureFromRow(opts = {}) {
  if (!proofKbState.loaded) void loadProofKb();
  const doc = opts.doc !== undefined ? opts.doc : documentsStore.active;
  const rowIndex = Number.isInteger(opts.rowIndex)
    ? opts.rowIndex
    : (doc ? doc.activeRowIndex : -1);

  if (doc && rowIndex >= 0) {
    if (opts.expectedOrig && doc.paras?.[rowIndex]?.orig !== opts.expectedOrig) {
      toast.warning('目标段落已发生变化，请重新触发收录');
      return null;
    }
    settleRowInput(doc, rowIndex);
  }

  const dk = docDirKey(doc);
  const rememberedProject = (dk && proofKbState.projectByDir[dk])
    || proofKbState.recentProjects[0]
    || (doc?.name ? String(doc.name).replace(/\.[^.]+$/, '') : '');

  const allowMt = !IS_NO_MT;
  let mtText = '';
  if (allowMt && doc && rowIndex >= 0) {
    const verifiedBaseline = getRowMtBaselineText(rowIndex, doc);
    if (opts.forceMtSource && !verifiedBaseline) {
      toast.warning('该行机翻基线与当前段落不一致，请刷新校对面板后重试');
      return null;
    }
    mtText = verifiedBaseline;
  }
  const changes = doc ? getChangesForDoc(doc.id) : [];

  const draft = buildCaptureDraft({
    doc,
    rowIndex,
    fieldOverride: opts.fieldOverride || '',
    change: opts.change || null,
    changes,
    mtBaselineText: mtText,
    forceMtSource: !!opts.forceMtSource,
    allowMtBaseline: allowMt,
    selectedText: opts.selectedText || '',
    defaultProject: rememberedProject,
    preferredType: opts.preferredType || '',
    dictMeaning: opts.dictMeaning || '',
  });

  proofKbState.captureMode = 'create';
  proofKbState.captureExpectedRev = null;
  proofKbState.captureDraft = draft;
  workspace.kbCaptureOpen = true;
  return draft;
}

export function openKbCaptureManual(preferredType = 'pattern') {
  if (!proofKbState.loaded) void loadProofKb();
  const doc = documentsStore.active;
  const dk = docDirKey(doc);
  const rememberedProject = (dk && proofKbState.projectByDir[dk]) || proofKbState.recentProjects[0] || '';
  proofKbState.captureMode = 'create';
  proofKbState.captureExpectedRev = null;
  proofKbState.captureDraft = buildCaptureDraft({
    doc: null,
    rowIndex: -1,
    defaultProject: rememberedProject,
    preferredType,
  });
  workspace.kbCaptureOpen = true;
}

export function closeKbCapture() {
  if (proofKbState.saving) return;
  workspace.kbCaptureOpen = false;
  proofKbState.captureDraft = null;
  proofKbState.captureExpectedRev = null;
}

export function openKbManager(opts = {}) {
  if (!proofKbState.loaded) void loadProofKb();
  if (typeof opts.query === 'string') proofKbState.dialogInitialQuery = opts.query;
  if (typeof opts.selectId === 'string') proofKbState.dialogSelectedId = opts.selectId;
  workspace.kbOpen = true;
}

export function closeKbManager() {
  workspace.kbOpen = false;
}

async function persistEntry(entry, expectedRevision) {
  if (platform.isDesktop()) {
    const savedRaw = await invokeTauri('proof_kb_save', {
      entryJson: JSON.stringify(entry),
      expectedRevision: expectedRevision === null || expectedRevision === undefined ? null : expectedRevision,
    });
    return normalizeKbEntry(JSON.parse(savedRaw));
  }
  const saved = await idbSaveKbEntry(entry, expectedRevision);
  return normalizeKbEntry(saved);
}

/** 独立导出一条译注为 Obsidian `galnote: 1` Markdown（本地落盘与外部导出解耦，绝不覆盖外部手改） */
export async function exportKbEntryToObsidian(entry, opts = {}) {
  const norm = normalizeKbEntry(entry);
  const md = serializeKbEntryToObsidianMd(norm);
  // 浏览器端 File System Access 缺乏内核级原子排他创建，默认使用安全下载交付
  const forceDownload = !!opts.downloadOnly || !platform.isDesktop();
  if (forceDownload) {
    fsx.downloadText(md, `${norm.id}.md`);
    toast.success('已下载 Obsidian 经验卡 Markdown');
    return { downloaded: true, digest: computeSyncDigest(norm) };
  }
  let vault = String(opts.vault || proofState.obsidianVault || '').trim();
  if (!vault) {
    vault = await pickObsidianVault();
    if (!vault) return null;
  }
  const res = await saveCaseFile(vault, norm, md);
  if (res?.created === false) {
    toast.info('Obsidian 库中已存在同 ID 笔记（单向防覆盖保护，原文件保持不变）');
    return { ...res, digest: '' };
  }
  const digest = computeSyncDigest(norm);
  try {
    const withDigest = { ...norm, obsidianDigest: digest, obsidianPath: res?.path || '', updatedAt: norm.updatedAt };
    const updated = await persistEntry(withDigest, norm.revision);
    loadSeq += 1;
    setEntries(proofKbState.entries.map((e) => (e.id === updated.id ? updated : e)));
    broadcastKbChanged();
  } catch (err) {
    toast.warning(`笔记已导出，但同步基线登记失败（${err?.message || '并发变更'}），已刷新列表`);
    void reloadProofKb();
  }
  toast.success('已导出到 Obsidian 校对案例库');
  if (opts.openAfter) {
    try { await openCaseFile(vault, norm, res); } catch (e) { toast.warning(e?.message || '无法打开 Obsidian'); }
  }
  return { ...res, digest };
}

/** 保存极速收录草稿或新建/编辑条目；先落本地库，再按需尝试导出 Obsidian */
export async function saveKbDraft(draft, opts = {}) {
  const check = validateKbDraft(draft);
  if (!check.ok) {
    toast.warning(check.error);
    return null;
  }
  const expectedRevision = opts.expectedRevision !== undefined
    ? opts.expectedRevision
    : proofKbState.captureExpectedRev;

  const isEdit = expectedRevision !== null && expectedRevision !== undefined;
  const now = nowIsoString();
  const payload = normalizeKbEntry({
    ...check.entry,
    id: isEdit ? check.entry.id : (check.entry.id || generateKbId()),
    updatedAt: now,
    createdAt: isEdit ? check.entry.createdAt : now,
  });

  proofKbState.saving = true;
  let saved = null;
  try {
    saved = await persistEntry(payload, expectedRevision);
    loadSeq += 1;
    const others = proofKbState.entries.filter((e) => e.id !== saved.id);
    setEntries([saved, ...others]);
    broadcastKbChanged();
    await rememberProjectName(saved.project, opts.doc || documentsStore.active);
    toast.success(isEdit ? '已更新译注条目' : '已收入译注库');
  } catch (e) {
    const msg = String(e?.message || e);
    if (msg.includes('KB_CONFLICT')) {
      toast.warning('该译注已被其他窗口修改，已自动刷新最新列表，请确认后再保存');
      void reloadProofKb();
    } else {
      toast.error(msg || '保存译注失败');
    }
    return null;
  } finally {
    proofKbState.saving = false;
  }

  if (opts.syncObsidian) {
    try {
      await exportKbEntryToObsidian(saved, {
        downloadOnly: !!opts.downloadOnly,
        openAfter: !!opts.openObsidian,
      });
    } catch (e) {
      toast.warning(`本地译注已保存，但导出 Obsidian 失败：${e?.message || e}`);
    }
  }
  return saved;
}

export async function updateKbEntry(entry) {
  return saveKbDraft(entry, { expectedRevision: entry.revision });
}

export async function toggleKbMastered(entry) {
  if (!entry) return null;
  const nextStatus = entry.status === 'mastered' ? 'pending' : 'mastered';
  return updateKbEntry({ ...entry, status: nextStatus });
}

export async function deleteKbEntry(entry) {
  if (!entry?.id) return false;
  try {
    let deleted = false;
    if (platform.isDesktop()) {
      deleted = await invokeTauri('proof_kb_delete', { id: entry.id, expectedRevision: entry.revision });
    } else {
      deleted = await idbDeleteKbEntry(entry.id, entry.revision);
    }
    if (deleted) {
      loadSeq += 1;
      setEntries(proofKbState.entries.filter((e) => e.id !== entry.id));
      broadcastKbChanged();
      toast.success('已删除该条译注');
    }
    return deleted;
  } catch (e) {
    const msg = String(e?.message || e);
    if (msg.includes('KB_CONFLICT')) {
      toast.warning('该译注已被其他窗口修改，已刷新列表，请确认后再删');
      void reloadProofKb();
    } else {
      toast.error(msg || '删除译注失败');
    }
    return false;
  }
}

/** Phase 2：批量将勾选的校对修改记录一次性归档进译注库（单事务 + 拒绝歧义同原句归属） */
export async function batchArchiveChangesToKb(doc, changes = [], opts = {}) {
  if (!doc || !Array.isArray(changes) || !changes.length) return null;
  if (!proofKbState.loaded) await loadProofKb();

  const dk = docDirKey(doc);
  const project = String(opts.project || (dk && proofKbState.projectByDir[dk]) || doc.name.replace(/\.[^.]+$/, '')).trim();
  const tags = cleanStringList(opts.tags || [], { maxItems: 20, maxLen: 40 });
  const toSave = [];
  let ambiguousSkipped = 0;
  for (const ch of changes) {
    const rowIdx = resolveUniqueChangeRowIndex(ch, doc.paras);
    if (rowIdx < 0) {
      ambiguousSkipped += 1;
      continue;
    }
    const draft = buildCaptureDraft({
      doc,
      rowIndex: rowIdx,
      change: ch,
      allowMtBaseline: !IS_NO_MT,
      defaultProject: project,
    });
    if (tags.length) draft.tags = cleanStringList([...draft.tags, ...tags]);
    const valid = validateKbDraft(draft);
    if (valid.ok) toSave.push(valid.entry);
  }
  if (!toSave.length) {
    toast.info(ambiguousSkipped ? `所选 ${ambiguousSkipped} 条改动无法唯一对齐段落，已跳过归档` : '所选修改记录中没有可归档的有效条目');
    return null;
  }

  try {
    const summary = platform.isDesktop()
      ? await invokeTauri('proof_kb_batch_upsert', { entriesJson: toSave.map((e) => JSON.stringify(e)), skipExisting: false })
      : await idbBatchUpsertKbEntries(toSave, { skipExisting: false });
    await reloadProofKb();
    broadcastKbChanged();
    await rememberProjectName(project, doc);
    const extra = ambiguousSkipped ? `（另有 ${ambiguousSkipped} 条因原文重复无法唯一定位已跳过）` : '';
    toast.success(`已批量归档 ${summary.inserted + summary.updated} 条译注${extra}`);
    return summary;
  } catch (e) {
    toast.error(e?.message || '批量归档译注失败');
    return null;
  }
}

/** 导出整库 JSON 备份（快照不完整时拒绝覆盖用户备份，且取消保存不误报成功） */
export async function exportKbBackupJson() {
  const loadedOk = await loadProofKb();
  if (!loadedOk || !proofKbState.loaded || proofKbState.incompleteSnapshot) {
    toast.error('当前译注库尚未完整加载或含损坏记录，已拒绝生成整库备份，请先刷新排查');
    return false;
  }
  const payload = {
    type: 'galweave-proof-kb-backup',
    version: 1,
    exportedAt: nowIsoString(),
    count: proofKbState.entries.length,
    entries: proofKbState.entries,
  };
  const dateTag = nowIsoString().slice(0, 10);
  try {
    const res = await platform.downloadTextWithDialog(JSON.stringify(payload, null, 2), `galweave-proof-kb-${dateTag}.json`);
    if (res?.cancelled) return false;
    toast.success(`已导出译注库备份（共 ${proofKbState.entries.length} 条）`);
    return true;
  } catch (e) {
    toast.error(e?.message || '导出译注库备份失败');
    return false;
  }
}

/** 导入整库 JSON 备份（默认只补缺失项，绝不静默覆盖本地已有更新） */
export async function importKbBackupJson(rawText) {
  if (!proofKbState.loaded) await loadProofKb();
  let parsed;
  try {
    parsed = JSON.parse(String(rawText || ''));
  } catch {
    toast.error('无法解析 JSON 备份文件');
    return null;
  }
  const rawList = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.entries) ? parsed.entries : null);
  if (!rawList) {
    toast.error('不是有效的译注库备份文件');
    return null;
  }
  const normalized = [];
  let invalidCount = 0;
  for (const item of rawList) {
    const check = validateKbDraft(item);
    if (check.ok) normalized.push(check.entry);
    else invalidCount += 1;
  }
  if (!normalized.length) {
    toast.info('备份文件中没有有效译注条目');
    return null;
  }
  try {
    const summary = platform.isDesktop()
      ? await invokeTauri('proof_kb_batch_upsert', { entriesJson: normalized.map((e) => JSON.stringify(e)), skipExisting: true })
      : await idbBatchUpsertKbEntries(normalized, { skipExisting: true });
    await reloadProofKb();
    broadcastKbChanged();
    const skippedTotal = summary.skipped + invalidCount;
    toast.success(`备份导入完成：新增 ${summary.inserted} 条${skippedTotal ? `，跳过已有/无效 ${skippedTotal} 条（保留本地最新）` : ''}`);
    return summary;
  } catch (e) {
    toast.error(e?.message || '导入译注库备份失败');
    return null;
  }
}

/** Phase 2：扫描 Obsidian `校对案例/*.md` 并生成去重后的三方对比预览清单 */
export async function scanObsidianCasesForImport(filesOrVault = null) {
  if (!proofKbState.loaded) await loadProofKb();
  let rawFiles = [];
  let scanSkipped = 0;
  let scanTruncated = false;

  let scannedVault = '';
  if (Array.isArray(filesOrVault)) {
    rawFiles = filesOrVault;
  } else if (platform.isDesktop()) {
    let vault = String(filesOrVault || proofState.obsidianVault || '').trim();
    if (!vault) {
      vault = await pickObsidianVault();
      if (!vault) return null;
    }
    scannedVault = vault;
    const scanRes = await invokeTauri('proof_kb_read_obsidian_cases', { vaultPath: vault });
    rawFiles = Array.isArray(scanRes?.files) ? scanRes.files : [];
    scanSkipped = Number(scanRes?.skipped) || 0;
    scanTruncated = !!scanRes?.truncated;
  } else {
    return null;
  }

  const byId = proofKbState.index.byId;
  const seenIds = Object.create(null);
  const items = [];
  let ignored = scanSkipped;
  let duplicateFiles = 0;
  for (const f of rawFiles) {
    const ext = parseObsidianCaseMarkdown(f.content, f.filename);
    if (!ext) {
      ignored += 1;
      continue;
    }
    if (seenIds[ext.id]) {
      duplicateFiles += 1;
      ignored += 1;
      continue;
    }
    seenIds[ext.id] = true;
    const local = byId.get(ext.id) || null;
    const diff = classifyObsidianImport(local, ext);
    if (diff.state === 'identical' || diff.state === 'local_only') {
      ignored += 1;
      continue;
    }
    items.push({
      id: ext.id,
      filename: f.filename || `${ext.id}.md`,
      sourcePath: f.path || '',
      vaultPath: scannedVault,
      externalDigest: diff.externalDigest,
      state: diff.state,
      local,
      external: ext,
      diffs: diffObsidianSyncFields(local, ext),
      decision: diff.state === 'new' || diff.state === 'external_only' ? 'use_external' : 'keep_local',
    });
  }
  return { items, ignored, duplicateFiles, truncated: scanTruncated, totalFiles: rawFiles.length };
}

/** 提交用户确认后的 Obsidian 三方导回决策（单事务条件提交，合并同步字段并保留本地专属字段） */
export async function commitObsidianImportDecisions(items = []) {
  const batch = [];
  let externalChanged = 0;
  // 桌面端复核外部笔记是否变更：复用受限安全扫描器，同时核对 UUID 与规范化摘要
  let freshByFilename = null;
  const desktopVault = platform.isDesktop() ? (items.find((x) => x?.vaultPath)?.vaultPath || '') : '';
  if (desktopVault) {
    try {
      const scanRes = await invokeTauri('proof_kb_read_obsidian_cases', { vaultPath: desktopVault });
      freshByFilename = Object.create(null);
      for (const f of Array.isArray(scanRes?.files) ? scanRes.files : []) {
        freshByFilename[f.filename] = f.content;
      }
    } catch {
      toast.error('提交前复核 Obsidian 目录失败，已中止导回');
      return { ok: false, applied: 0, conflicts: 0 };
    }
  }
  for (const item of items) {
    if (!item || item.decision === 'keep_local') continue;
    if (freshByFilename && item.filename && item.externalDigest) {
      const freshRaw = freshByFilename[item.filename];
      const freshExt = freshRaw ? parseObsidianCaseMarkdown(freshRaw, item.filename) : null;
      if (!freshExt || freshExt.id !== item.id || computeSyncDigest(freshExt) !== item.externalDigest) {
        externalChanged += 1;
        continue;
      }
    }
    if (item.decision === 'save_copy') {
      const copy = normalizeKbEntry({
        ...item.external,
        id: generateKbId(),
        revision: 1,
        obsidianDigest: '',
        updatedAt: nowIsoString(),
      });
      batch.push({ entry: copy, expectedRevision: null });
    } else if (item.decision === 'use_external') {
      const merged = mergeObsidianFieldsIntoLocal(item.local, item.external);
      merged.id = item.id;
      merged.updatedAt = nowIsoString();
      batch.push({ entry: merged, expectedRevision: item.local ? item.local.revision : null });
    }
  }
  if (!batch.length) {
    if (externalChanged) toast.warning(`所选 ${externalChanged} 份外部笔记在预览后已变动，请重新扫描确认`);
    else toast.info('未选择需要导回的条目');
    return { ok: false, applied: 0, conflicts: externalChanged };
  }
  try {
    const summary = platform.isDesktop()
      ? await invokeTauri('proof_kb_batch_save_conditional', {
        items: batch.map(({ entry, expectedRevision }) => ({
          entryJson: JSON.stringify(entry),
          expectedRevision: expectedRevision === null || expectedRevision === undefined ? null : expectedRevision,
        })),
      })
      : await idbBatchSaveConditionalKbEntries(batch);
    await reloadProofKb();
    broadcastKbChanged();
    const applied = summary.inserted + summary.updated;
    const conflicts = summary.skipped + externalChanged;
    if (conflicts) toast.warning(`已导回 ${applied} 条，${conflicts} 条因本地或外部并发变更已跳过`);
    else toast.success(`已从 Obsidian 导回 ${applied} 条译注`);
    return { ok: true, applied, conflicts };
  } catch (e) {
    toast.error(e?.message || '提交 Obsidian 导回失败');
    return { ok: false, applied: 0, conflicts: 0 };
  }
}

/** Phase 2：作用域锁定 + 落盘结果校验式转化为项目术语或快捷片段 */
export async function promoteKbEntryToGlossary(entry, kind = 'term') {
  if (!entry) return false;
  const src = String((entry.triggers && entry.triggers[0]) || entry.original || '').trim();
  const dst = String(entry.after || '').trim();
  if (!src || !dst) {
    toast.warning('该条目缺少可用的原文/触发词或采用译文，无法转化');
    return false;
  }
  const nsSnap = currentGlossaryNamespace();
  const scopeLabelSnap = glossaryState.scopeLabel;
  const targetLabel = kind === 'snippet' ? '快捷片段' : '项目术语';
  const readOld = () => {
    const map = kind === 'snippet' ? (glossaryState.snippets?.merged || {}) : (glossaryState.data?.terms || {});
    return Object.hasOwn(map, src) ? String(map[src] || '') : '';
  };
  const oldVal = readOld();
  const message = oldVal
    ? `当前「${scopeLabelSnap}」的${targetLabel}中已存在「${src} → ${oldVal}」。\n\n确定覆盖为「${src} → ${dst}」吗？`
    : `将以下映射加入「${scopeLabelSnap}」的${targetLabel}：\n\n「${src}」 → 「${dst}」`;

  const ok = await confirmDialog({
    title: `转为${targetLabel}`,
    message,
    confirmLabel: oldVal ? '确认覆盖' : '确认加入',
    cancelLabel: '取消',
    danger: !!oldVal,
  });
  if (!ok) return false;

  // 确认后复核目标作用域与旧值是否发生变化
  const curNs = currentGlossaryNamespace();
  const sameNs = curNs.projectDir === nsSnap.projectDir && curNs.portableKey === nsSnap.portableKey;
  if (!sameNs || readOld() !== oldVal) {
    toast.warning('确认期间当前项目或目标词条已发生变化，已中止写入，请重新操作');
    return false;
  }

  if (kind === 'snippet') {
    const res = await addSnippetEntry(src, dst, { strict: true });
    if (res?.ok && res.persisted) toast.success(`已加入快捷片段：「${src}」→「${dst}」`);
    return !!(res?.ok && res.persisted);
  }
  const res = await addTermEntry(src, dst, { strict: true });
  if (res?.ok && res.persisted) toast.success(`已加入项目术语：「${src}」→「${dst}」`);
  return !!(res?.ok && res.persisted);
}
