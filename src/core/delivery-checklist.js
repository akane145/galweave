import { encodingWarning, looksChinese, normalizeEncoding } from './encoding.js';
import { computeDone } from './parsers.js';
import { summarizeParsedParas } from './project-progress.js';
import { normalizePath } from './project-root.js';
import { collectExtendedQA, filterIgnoredQaItems } from './qa.js';
import { canExportOriginalCopy } from '../services/document-codec.js';
import { computeProofStats, STATUS } from '../state/proof-logic.js';

/**
 * Evaluate one indexed script. QA options match the proof panel's extended checks.
 * @param {{paras?: Array, [key: string]: any}} record
 * @param {{glossary?: object, qaOpts?: object, targetEncoding?: string}} [options]
 */
export function evaluateScriptDelivery(record, { qaOpts, targetEncoding } = {}) {
  const paras = record.paras || [];
  const { untranslated } = summarizeParsedParas(paras);
  const firstUntranslatedRow = untranslated
    ? paras.findIndex((row) => !(typeof row?.done === 'boolean' ? row.done : computeDone(row)))
    : -1;
  const qa = collectExtendedQA(paras, { ...qaOpts, tokenProfile: record.tokenProfile ?? qaOpts?.tokenProfile });
  const { active: control } = filterIgnoredQaItems(qa.control, paras);
  const { active: overflow } = filterIgnoredQaItems(qa.overflow, paras);
  const { active: kana } = filterIgnoredQaItems(qa.kana, paras);
  const { issue, openAnnotations } = computeProofStats(paras);
  const unresolvedAnnotations = issue + openAnnotations;
  const firstAnnotationRow = unresolvedAnnotations ? paras.findIndex((row) =>
    row?.pr?.status === STATUS.ISSUE || (Array.isArray(row?.pr?.annotations)
      && row.pr.annotations.some((annotation) => annotation && !annotation.resolved))) : -1;
  const unsavedKind = record.dirty ? 'dirty' : record.hasUnsavedAutosave ? 'autosave' : '';
  const unsaved = !!unsavedKind;
  const encoding = normalizeEncoding(targetEncoding || record.writeEncoding || record.sourceEncoding || 'utf-8');
  const warning = record.sourceLossy ? '原稿解码含替换字符，请确认源编码' : encodingWarning(encoding,
    paras.some((row) => looksChinese(row?.translation) || looksChinese(row?.nameTr)));
  let blockReason = record.parseError ? (record.parseError.message || String(record.parseError)) : '';
  if (!blockReason && !canExportOriginalCopy(record, { batch: true })) {
    blockReason = record.ambiguous ? '命中多份格式档案，请打开脚本选择格式' : '已锁定原格式回写';
  }
  if (!blockReason && !paras.length && !record.codecMeta) blockReason = '未识别到可翻译段落';
  const canExportOriginal = !blockReason;
  const codecIssues = record.codecMeta?.issues || [];
  return {
    ...record,
    untranslated, firstUntranslatedRow,
    controlIssues: control.length, firstControlRow: control[0]?.i ?? -1,
    unresolvedAnnotations, firstAnnotationRow,
    overflowIssues: overflow.length, firstOverflowRow: overflow[0]?.i ?? -1,
    kanaIssues: kana.length, firstKanaRow: kana[0]?.i ?? -1,
    unsaved, unsavedKind, encodingWarning: warning, canExportOriginal, blockReason, codecIssues,
    ready: !untranslated && !control.length && !overflow.length && !kana.length
      && !unresolvedAnnotations && !unsaved && !warning && !codecIssues.length && canExportOriginal,
  };
}

export function summarizeDeliveryChecklist(items) {
  const summary = {
    totalFiles: items.length, readyFiles: 0, blockedFiles: 0, untranslatedRows: 0,
    controlIssues: 0, unresolvedAnnotations: 0, unsavedFiles: 0, encodingWarnings: 0, unopenedCount: 0,
  };
  for (const item of items) {
    if (item.ready) summary.readyFiles++;
    else summary.blockedFiles++;
    summary.untranslatedRows += item.untranslated;
    summary.controlIssues += item.controlIssues;
    summary.unresolvedAnnotations += item.unresolvedAnnotations;
    if (item.unsaved) summary.unsavedFiles++;
    if (item.encodingWarning) summary.encodingWarnings++;
    if (item.isOpen === false) summary.unopenedCount++;
  }
  return summary;
}

export function filterChecklistBySubDir(items, subDir) {
  if (subDir === 'all') return items;
  const dir = normalizePath(subDir).replace(/^\/+/, '');
  return dir ? items.filter((item) => normalizePath(item.relPath).startsWith(`${dir}/`)) : items;
}
