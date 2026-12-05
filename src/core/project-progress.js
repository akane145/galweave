import { isRecordPackJson } from './json-script.js';
import { parseNativeScript, unsupportedNamedScript } from '../services/document-codec.js';
import { computeDone, parseFile } from './parsers.js';

export const SCRIPT_PROGRESS_EXT_RE = /\.(txt|ks|scn|scr|dat|json|rpy)$/i;

function percentOf(done, total) {
  return total ? Math.round((done / total) * 100) : 0;
}

/** 统计口径与编辑器会话列表及 StatsDialog 保持一致（使用 computeDone / p.done） */
export function summarizeParsedParas(paras) {
  const list = Array.isArray(paras) ? paras : [];
  let total = 0;
  let done = 0;
  for (const p of list) {
    total++;
    if (!p) continue;
    if (typeof p.done === 'boolean' ? p.done : computeDone(p)) done++;
  }
  const untranslated = total - done;
  return { total, done, untranslated, percent: percentOf(done, total) };
}

export function parseScriptProgress(rawText, fileName, opts = {}) {
  if (typeof rawText !== 'string' || !rawText.trim() || rawText.includes('\0')) return null;
  try {
    if (isRecordPackJson(rawText)) return null;
    if (typeof opts?.parse === 'function') {
      const parsed = opts.parse(rawText, fileName);
      if (!parsed || (Array.isArray(parsed.ambiguousCandidates) && parsed.ambiguousCandidates.length > 1)) {
        return null;
      }
      if (unsupportedNamedScript(fileName, parsed)) return null;
      return parsed.paras?.length ? summarizeParsedParas(parsed.paras) : null;
    }
    const parsed = parseNativeScript(rawText, fileName) || (unsupportedNamedScript(fileName) ? null : parseFile(rawText));
    return parsed?.paras.length ? summarizeParsedParas(parsed.paras) : null;
  } catch {
    return null;
  }
}

export function aggregateProjectProgress(progressMap) {
  let files = 0;
  let total = 0;
  let done = 0;
  let untranslated = 0;
  for (const entry of Object.values(progressMap || {})) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (![entry.total, entry.done, entry.untranslated].every((n) => Number.isInteger(n) && n >= 0)) continue;
    if (entry.done + entry.untranslated !== entry.total) continue;
    files++;
    total += entry.total;
    done += entry.done;
    untranslated += entry.untranslated;
  }
  return { files, total, done, untranslated, percent: percentOf(done, total) };
}
