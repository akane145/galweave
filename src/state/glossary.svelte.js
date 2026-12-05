// src/state/glossary.svelte.js — 项目/全局术语表、人名表、角色人设与快捷片段状态

import {
  cloneGloss,
  readGlossaryByNamespace,
  writeGlossaryByNamespace,
  activateGlossary,
  applyNames,
  applyTermsToTranslations,
  setPersona,
} from '../core/glossary.js';
import { loadSnippetsForProject, saveSnippetsForProject, mergeSnippets } from '../core/snippets.js';
import { parseCsv, toGlossary, fromGlossary } from '../core/csv.js';
import { extractGlossaryCandidates } from '../core/glossary-extract.js';
import { parseBatchGlossaryText, replaceTermsInLine } from '../core/glossary-batch.js';
import { isReadonlyNameRow, transValue } from '../core/parsers.js';
import { platform } from '../platform/adapter.js';
import { documentsStore } from './documents.svelte.js';
import { editorState } from './editor.svelte.js';
import { noteDocRowChangedForHistory } from './history.svelte.js';
import { bumpRowEditVersion } from './mt.svelte.js';
import { noteRowInput } from './proof.svelte.js';
import { toast } from './toast.svelte.js';
import { scheduleDocAutosave } from '../services/document-service.js';

let glossaryLoadSeq = 0;
let activeNamespace = { projectDir: null, portableKey: '' };

export const glossaryState = $state({
  data: { names: {}, terms: {}, personas: {} },
  snippets: { global: {}, project: {}, merged: {} },
  scopeLabel: '全局术语表',
  loading: false,
  // 候选提取浮层状态
  extractOpen: false,
  extractCandidates: { speakers: [], terms: [] },
  // 词典一键加术语弹窗状态（刻意留空译名防误填释义）
  quickAddOpen: false,
  quickAddSrc: '',
  quickAddHint: '',
});

function syncToEditor() {
  editorState.names = glossaryState.data.names || {};
  editorState.terms = glossaryState.data.terms || {};
  editorState.snippets = glossaryState.snippets.merged || {};
}

async function persistGlossary(targetNs = activeNamespace, opts = {}) {
  syncToEditor();
  try {
    await writeGlossaryByNamespace(targetNs, glossaryState.data, opts);
    return true;
  } catch (e) {
    toast.warning('术语表落盘失败，已保留在当前会话内存');
    return false;
  }
}

/** 切换文档时自动加载对应项目目录（或记录包隔离空间）的术语表与快捷片段，按请求代次丢弃过期结果 */
export async function loadGlossaryForDoc(doc) {
  const seq = ++glossaryLoadSeq;
  const targetDocId = doc?.id || '';
  glossaryState.loading = true;
  try {
    const ns = await platform.resolveProjectNamespace(doc);
    if (seq !== glossaryLoadSeq) return;
    const targetNs = {
      projectDir: ns.mode === 'record' ? null : (ns.projectDir || null),
      portableKey: ns.mode === 'record' ? ns.portableKey : '',
    };
    const [g, sn] = await Promise.all([
      readGlossaryByNamespace(targetNs),
      loadSnippetsForProject(targetNs.portableKey ? null : targetNs.projectDir).catch(() => null),
    ]);
    // 过期请求：期间已切走或关闭，绝不覆写当前活动文档的术语表
    if (seq !== glossaryLoadSeq) return;
    if (targetDocId && documentsStore.activeId && documentsStore.activeId !== targetDocId) return;

    activeNamespace = targetNs;
    const cloned = cloneGloss(g);
    activateGlossary(cloned, targetNs.projectDir, targetNs.portableKey);
    glossaryState.data = cloned;
    glossaryState.scopeLabel = targetNs.portableKey
      ? '记录包独立术语表'
      : targetNs.projectDir
        ? '项目 glossary.json'
        : '全局术语表';

    if (sn && typeof sn === 'object') {
      const globalObj = sn.global || {};
      const projectObj = sn.project || {};
      glossaryState.snippets = {
        global: globalObj,
        project: projectObj,
        merged: sn.merged || mergeSnippets(globalObj, projectObj),
      };
    }
    syncToEditor();
  } catch (e) {
    if (seq === glossaryLoadSeq) syncToEditor();
  } finally {
    if (seq === glossaryLoadSeq) glossaryState.loading = false;
  }
}

export async function addNameEntry(src, dst) {
  const s = String(src || '').trim();
  const d = String(dst || '').trim();
  if (!s || !d) return false;
  const oldDst = Object.hasOwn(glossaryState.data.names, s) ? String(glossaryState.data.names[s] || '').trim() : '';
  const targetNs = { ...activeNamespace };
  glossaryState.data = {
    ...glossaryState.data,
    names: { ...glossaryState.data.names, [s]: d },
  };
  await persistGlossary(targetNs);
  // 人名表自动应用到当前文档未手改的可写角色名行
  const doc = documentsStore.active;
  if (doc?.paras?.length) {
    const changed = applyNames(doc.paras, glossaryState.data.names);
    if (changed > 0) {
      documentsStore.bumpRevision(doc.id);
      documentsStore.markDirty(doc.id, true);
      documentsStore.notify();
      scheduleDocAutosave(doc);
    }
  }
  return { ok: true, src: s, oldDst, newDst: d, kind: 'name' };
}

export async function removeNameEntry(src) {
  const next = { ...glossaryState.data.names };
  delete next[src];
  glossaryState.data = { ...glossaryState.data, names: next };
  await persistGlossary();
}

export async function addTermEntry(src, dst, opts = {}) {
  const s = String(src || '').trim();
  const d = String(dst || '').trim();
  if (!s || !d) return false;
  const oldDst = Object.hasOwn(glossaryState.data.terms, s) ? String(glossaryState.data.terms[s] || '').trim() : '';
  glossaryState.data = {
    ...glossaryState.data,
    terms: { ...glossaryState.data.terms, [s]: d },
  };
  const persisted = await persistGlossary(activeNamespace, { strict: !!opts.strict });
  return { ok: true, persisted, src: s, oldDst, newDst: d, kind: 'term' };
}

export async function removeTermEntry(src) {
  const next = { ...glossaryState.data.terms };
  delete next[src];
  glossaryState.data = { ...glossaryState.data, terms: next };
  await persistGlossary();
}

export async function savePersonaEntry(speaker, fields) {
  const name = String(speaker || '').trim();
  if (!name) return false;
  const cloned = cloneGloss(glossaryState.data);
  setPersona(cloned, name, fields);
  glossaryState.data = cloned;
  await persistGlossary();
  return true;
}

export async function removePersonaEntry(speaker) {
  const cloned = cloneGloss(glossaryState.data);
  if (cloned.personas) delete cloned.personas[speaker];
  glossaryState.data = cloned;
  await persistGlossary();
}

export async function addSnippetEntry(abbr, text, opts = {}) {
  const k = String(abbr || '').trim();
  const v = String(text || '').trim();
  if (!k || !v) return false;
  const doc = documentsStore.active;
  const ns = platform.namespaceFor(doc);
  const targetIsProject = ns.mode === 'desktop' && !!ns.projectDir;
  const nextGlobal = { ...glossaryState.snippets.global };
  const nextProject = { ...glossaryState.snippets.project };
  if (targetIsProject) nextProject[k] = v;
  else nextGlobal[k] = v;
  glossaryState.snippets = {
    global: nextGlobal,
    project: nextProject,
    merged: mergeSnippets(nextGlobal, nextProject),
  };
  syncToEditor();
  let persisted = true;
  try {
    await saveSnippetsForProject(targetIsProject ? nextProject : nextGlobal, { strict: !!opts.strict });
  } catch (e) {
    persisted = false;
    toast.warning('快捷片段落盘失败，已保留在当前会话内存');
  }
  return { ok: true, persisted };
}

export async function removeSnippetEntry(abbr) {
  const nextGlobal = { ...glossaryState.snippets.global };
  const nextProject = { ...glossaryState.snippets.project };
  delete nextGlobal[abbr];
  delete nextProject[abbr];
  glossaryState.snippets = {
    global: nextGlobal,
    project: nextProject,
    merged: mergeSnippets(nextGlobal, nextProject),
  };
  syncToEditor();
  try {
    const doc = documentsStore.active;
    const ns = platform.namespaceFor(doc);
    await saveSnippetsForProject(ns.mode === 'desktop' && ns.projectDir ? nextProject : nextGlobal);
  } catch (e) { /* 忽略 */ }
}

/** 把当前术语表与人名表应用到当前文档（单次可撤销，跳过只读角色名） */
export function applyGlossaryToActiveDoc() {
  const doc = documentsStore.active;
  if (!doc || !doc.paras.length) return;
  const before = doc.paras.map((p) => ({ tr: p.translation, nameTr: p.nameTr }));
  const allIndices = doc.paras.map((_, i) => i);
  documentsStore.pushUndo(doc.id, allIndices);
  const nameCount = applyNames(doc.paras, glossaryState.data.names || {});
  const termCount = applyTermsToTranslations(doc.paras, glossaryState.data.terms || {});
  if (nameCount + termCount > 0) {
    documentsStore.bumpRevision(doc.id);
    documentsStore.markDirty(doc.id, true);
    documentsStore.notify();
    scheduleDocAutosave(doc);
    toast.success(`已应用术语表：更新人名 ${nameCount} 处、译文词条 ${termCount} 处`);
  } else {
    // 无实际改动则弹出刚压入的空撤销帧
    if (doc.undoStack?.length) doc.undoStack.pop();
    toast.info('当前译文未发现需要替换的术语或未译人名');
  }
  void before;
}

/** 从当前脚本自动提取说话人与高频片假名候选 */
export function openGlossaryExtractor() {
  const doc = documentsStore.active;
  if (!doc || !doc.paras.length) {
    toast.info('请先打开一份脚本再提取候选');
    return;
  }
  glossaryState.extractCandidates = extractGlossaryCandidates(doc.paras, glossaryState.data);
  glossaryState.extractOpen = true;
}

export async function commitExtractedCandidates(selectedSpeakers, selectedTerms) {
  let added = 0;
  const nextNames = { ...glossaryState.data.names };
  const nextTerms = { ...glossaryState.data.terms };

  for (const item of selectedSpeakers || []) {
    const src = String(item.src || '').trim();
    const dst = String(item.dst || '').trim();
    if (src && dst) {
      nextNames[src] = dst;
      added++;
    }
  }
  for (const item of selectedTerms || []) {
    const src = String(item.src || '').trim();
    const dst = String(item.dst || '').trim();
    if (src && dst) {
      nextTerms[src] = dst;
      added++;
    }
  }
  glossaryState.extractOpen = false;
  if (added > 0) {
    glossaryState.data = { ...glossaryState.data, names: nextNames, terms: nextTerms };
    await persistGlossary();
    toast.success(`已批量加入 ${added} 条术语/人名`);
  }
}

export function openQuickAddTerm(src, hint = '') {
  glossaryState.quickAddSrc = String(src || '').trim();
  glossaryState.quickAddHint = String(hint || '').trim();
  glossaryState.quickAddOpen = true;
}

export async function exportGlossaryFile(format = 'json') {
  const content =
    format === 'csv'
      ? fromGlossary(glossaryState.data)
      : JSON.stringify(glossaryState.data, null, 2);
  const name = format === 'csv' ? 'glossary.csv' : 'glossary.json';
  const res = await platform.downloadTextWithDialog(content, name);
  if (!res?.cancelled) toast.success(`已导出 ${name}`);
}

export function currentGlossaryNamespace() {
  return { ...activeNamespace, seq: glossaryLoadSeq };
}

/** 非覆盖式批量新增人名与术语（锁定发起时命名空间，跳过已存在键） */
export async function mergeNewGlossaryEntries({ names = {}, terms = {}, expectedNamespace = null } = {}) {
  if (expectedNamespace) {
    if (
      expectedNamespace.seq !== glossaryLoadSeq ||
      expectedNamespace.projectDir !== activeNamespace.projectDir ||
      expectedNamespace.portableKey !== activeNamespace.portableKey
    ) {
      return { addedNames: 0, addedTerms: 0, skippedExisting: 0, aborted: true };
    }
  }
  const nextNames = { ...glossaryState.data.names };
  const nextTerms = { ...glossaryState.data.terms };
  let addedNames = 0;
  let addedTerms = 0;
  let skippedExisting = 0;

  for (const [rawSrc, rawDst] of Object.entries(names || {})) {
    const s = String(rawSrc || '').trim();
    const d = String(rawDst || '').trim();
    if (!s || !d) continue;
    if (Object.hasOwn(nextNames, s)) {
      if (nextNames[s] !== d) skippedExisting += 1;
      continue;
    }
    Object.defineProperty(nextNames, s, { value: d, enumerable: true, writable: true, configurable: true });
    addedNames += 1;
  }
  for (const [rawSrc, rawDst] of Object.entries(terms || {})) {
    const s = String(rawSrc || '').trim();
    const d = String(rawDst || '').trim();
    if (!s || !d) continue;
    if (Object.hasOwn(nextTerms, s)) {
      if (nextTerms[s] !== d) skippedExisting += 1;
      continue;
    }
    Object.defineProperty(nextTerms, s, { value: d, enumerable: true, writable: true, configurable: true });
    addedTerms += 1;
  }
  if (addedNames + addedTerms > 0) {
    const targetNs = { ...activeNamespace };
    glossaryState.data = { ...glossaryState.data, names: nextNames, terms: nextTerms };
    await persistGlossary(targetNs);
  }
  return { addedNames, addedTerms, skippedExisting, aborted: false };
}

export async function importGlossaryFromPaste(rawText, kind = 'terms') {
  const { entries, skippedLines } = parseBatchGlossaryText(rawText);
  if (glossaryState.loading || !entries.length) {
    toast.info(glossaryState.loading ? '术语表正在加载，请稍后再导入' : '没有可导入的词条');
    return { added: 0, skipped: skippedLines + entries.length };
  }

  const target = kind === 'names' ? 'names' : 'terms';
  const pairs = Object.fromEntries(entries.map(({ src, dst }) => [src, dst]));
  const { addedNames, addedTerms } = await mergeNewGlossaryEntries({ [target]: pairs });
  const added = addedNames + addedTerms;
  const skipped = skippedLines + entries.length - added;
  if (added) toast.success('批量导入：新增 ' + added + ' 条，跳过 ' + skipped + ' 条');
  else toast.info('批量导入：新增 0 条，跳过 ' + skipped + ' 条');
  return { added, skipped };
}

export function replaceGlossaryTermsInActiveRow(rowIndexOverride = null) {
  const doc = documentsStore.active;
  const index = Number.isInteger(rowIndexOverride) ? rowIndexOverride : documentsStore.activeRowIndex;
  const row = doc?.paras[index];
  const unchanged = { count: 0, applied: [], edits: [] };
  if (glossaryState.loading || !row || (row.isName && isReadonlyNameRow(row))) return unchanged;

  const glossary = { ...glossaryState.data.names, ...glossaryState.data.terms };
  const replaced = replaceTermsInLine(row.isName ? row.nameTr : transValue(row), glossary, doc.tokenProfile);
  const { text, count, applied } = replaced;
  if (!count) return unchanged;

  const patch = row.isName
    ? { nameTr: text }
    : { translation: row.brackets ? '「' + text + '」' : text, src: 'human' };
  noteRowInput(doc, index);
  if (!documentsStore.editRow(doc.id, index, patch, { recordUndo: true })) return unchanged;
  bumpRowEditVersion(doc.id, index);
  noteDocRowChangedForHistory(doc, 1);
  scheduleDocAutosave(doc);
  return { count, applied, edits: replaced.edits || [] };
}

export async function importGlossaryFromText(raw, isCsv = false) {
  try {
    const parsed = isCsv ? toGlossary(parseCsv(raw)) : JSON.parse(raw);
    const merged = {
      names: { ...glossaryState.data.names, ...(parsed.names || {}) },
      terms: { ...glossaryState.data.terms, ...(parsed.terms || {}) },
      personas: { ...glossaryState.data.personas, ...(parsed.personas || {}) },
    };
    glossaryState.data = merged;
    await persistGlossary();
    toast.success('已导入并合并术语表');
    return true;
  } catch (e) {
    toast.error(`导入术语表失败：${e?.message || e}`);
    return false;
  }
}
