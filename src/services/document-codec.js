// src/services/document-codec.js — 脚本解析与回写纯逻辑（零 DOM、零 Svelte 依赖，可直跑 node --test）

import { parseFile, buildExport, getParseConf, setParseConf } from '../core/parsers.js';
import { chooseFormatAny, parseFormatAny, formatParas, exportFormat } from '../core/offline-formats.js';
import { BUILTIN_FORMAT_PRESETS, NEAR_FORMAT_COVERAGE, rankFormatCandidates, summarizeFormatMatch } from '../core/format-presets.js';
import { parseJsonScript, serializeJsonScript } from '../core/json-script.js';
import { detectRenpyScript, parseRenpyScript, serializeRenpyScript } from '../core/renpy-script.js';

function codecEntry(detect, parse, serialize, canWriteback) {
  return {
    detect, parse, serialize, canWriteback,
    exportCopy: (doc, meta, opts) => serialize(doc.rawText, doc.paras, meta, { ...opts, exportCopy: true }),
  };
}

export const CODECS = Object.freeze({
  json: codecEntry(
    (text, fileName) => !/\.rpy$/i.test(fileName || '') && /^[\s\uFEFF]*[\[{]/.test(text),
    parseJsonScript, serializeJsonScript,
    (_doc, meta) => meta.mode !== 'monolingual',
  ),
  renpy: {
    ...codecEntry(
      detectRenpyScript, parseRenpyScript, serializeRenpyScript,
      (doc, meta) => !doc.writebackDisabled && !meta.issues?.length,
    ),
    allowLockedBatchCopy: true,
  },
});

export function getCodecMeta(doc) {
  return doc?.codecMeta ?? (doc?.jsonMeta ? { ...doc.jsonMeta, kind: 'json' } : null);
}

export function codecFields(doc) {
  const codecMeta = getCodecMeta(doc);
  return {
    codecMeta,
    jsonMeta: codecMeta?.kind === 'json' ? codecMeta : null,
    tokenProfile: doc?.tokenProfile ?? 'default',
  };
}

export function canExportOriginalCopy(doc, { batch = false } = {}) {
  const meta = getCodecMeta(doc);
  const codec = meta ? CODECS[meta.kind] : null;
  if (!doc || (meta && !codec?.exportCopy)) return false;
  if (!doc.writebackDisabled) return true;
  return !!codec && (!batch || !!codec.allowLockedBatchCopy);
}

export function unsupportedNamedScript(fileName, parsed) {
  return (/\.json$/i.test(fileName || '') && !getCodecMeta(parsed) && !parsed?.offlineRule)
    || (/\.rpy$/i.test(fileName || '') && getCodecMeta(parsed)?.kind !== 'renpy');
}

function nativeResult(parsed) {
  return { ...parsed, ...codecFields(parsed), offlineRule: null, offlineDocument: null, ambiguousCandidates: null };
}

export function parseNativeScript(text, fileName) {
  for (const codec of Object.values(CODECS)) {
    if (!codec.detect(text, fileName)) continue;
    const parsed = codec.parse(text);
    if (parsed) return nativeResult(parsed);
  }
  return null;
}

function withParseConf(parseConf, fn) {
  if (!parseConf) return fn();
  const prev = getParseConf();
  try {
    setParseConf(parseConf);
    return fn();
  } finally {
    setParseConf(prev);
  }
}

function offlineResult(doc, nl) {
  return {
    paras: formatParas(doc),
    nl,
    trailingBlank: false,
    offlineRule: doc.rule,
    offlineDocument: doc,
    ambiguousCandidates: null,
  };
}

function exactMatches(text, rules) {
  return chooseFormatAny(text, rules).filter(doc => doc.records.length > 0);
}

/** Apply sampled recommendations only after validating plausible candidates against the full text. */
export function applyFormatRanking(text, standard, ranking) {
  const candidates = [];
  let near = null;
  for (const candidate of ranking.candidates) {
    if (!candidate.recordCount || candidate.coverage < NEAR_FORMAT_COVERAGE) continue;
    const doc = parseFormatAny(text, candidate.rule);
    const stats = summarizeFormatMatch(doc);
    if (stats.errorCount || stats.coverage < NEAR_FORMAT_COVERAGE) continue;
    candidates.push({ ...candidate, ...stats });
    if (!near && stats.unmatchedCount) near = doc;
  }
  if (!near && !standard.needsFormatGuidance && !candidates.length) return standard;
  return {
    ...(near ? offlineResult(near, standard.nl) : standard),
    formatGuidance: { ...ranking, candidates },
    writebackDisabled: !!near || !!standard.writebackDisabled,
  };
}

/** Full-file matches determine the active format. Sampled ranking is only for recommendations. */
export function parseScriptText(rawText, offlineFormats = [], opts = {}) {
  const text = String(rawText ?? '');
  const nl = text.includes('\r\n') ? '\r\n' : '\n';

  // .rpy is reserved for native translation files, including when an offline rule could match.
  if (/\.rpy$/i.test(opts.fileName || '')) {
    return parseNativeScript(text, opts.fileName)
      || nativeResult({ paras: [], nl, trailingBlank: false, writebackDisabled: true });
  }

  if (opts.selectedOfflineRule) {
    const doc = parseFormatAny(text, opts.selectedOfflineRule);
    if (doc.records.length && !doc.errors.length && !doc.unmatched.length) return offlineResult(doc, nl);
  } else if (!opts.forceStandard) {
    let matches = exactMatches(text, offlineFormats);
    if (!matches.length) {
      const native = parseNativeScript(text, opts.fileName);
      if (native) return native;
      matches = exactMatches(text, BUILTIN_FORMAT_PRESETS);
      if (matches.length === 1) return { ...offlineResult(matches[0], nl), appliedPreset: matches[0].rule.name };
    }
    if (matches.length === 1) return offlineResult(matches[0], nl);
    if (matches.length > 1) {
      return { paras: [], nl, trailingBlank: false, offlineRule: null, offlineDocument: null, ambiguousCandidates: matches };
    }
  }

  let parsed;
  let parseFailed = false;
  try {
    parsed = withParseConf(opts.parseConf, () => parseFile(text));
  } catch {
    parsed = { paras: [], nl, trailingBlank: false };
    parseFailed = true;
  }
  const unknown = parseFailed || !parsed.paras.length || !!parsed.unparsedLineCount || /\.json$/i.test(opts.fileName || '');
  const standard = {
    paras: parsed.paras,
    nl: parsed.nl || nl,
    trailingBlank: !!parsed.trailingBlank,
    offlineRule: null,
    offlineDocument: null,
    ambiguousCandidates: null,
    ...(opts.selectedOfflineRule ? { selectedRuleRejected: true, writebackDisabled: true } : {}),
  };
  if (opts.forceStandard || opts.selectedOfflineRule || !text.trim()) return standard;
  // Mirror scripts have already been parsed by their native lossless parser.
  if (!unknown && parsed.paras.some(row => row.mirror)) return standard;
  if (unknown) {
    standard.needsFormatGuidance = true;
    standard.writebackDisabled = true;
  }
  return opts.deferRanking ? standard : applyFormatRanking(text, standard, rankFormatCandidates(text, offlineFormats));
}

/**
 * 纯函数：按文档所属规则序列化为可写回原文件的文本。
 * 复用 `buildExport` 离线与标准分支，并尊重会话级 `doc.parseConf`。
 */
export function serializeDocument(doc, options = {}) {
  if (!doc) return '';
  const meta = getCodecMeta(doc);
  if (meta) {
    const codec = CODECS[meta.kind];
    if (codec?.exportCopy && options?.exportCopy) return codec.exportCopy(doc, meta, options);
    if (codec?.canWriteback(doc, meta)) return codec.serialize(doc.rawText, doc.paras, meta, options);
    throw new Error('当前台本已锁定原地写回，请导出译文副本。');
  }
  if (doc.writebackDisabled) {
    throw new Error('当前文档格式存在歧义或未完整识别，已禁止直接写回原文件以避免破坏结构。');
  }
  const paras = Array.isArray(doc.paras) ? doc.paras : [];
  const offlineDoc = doc.offlineDocument || paras[0]?.offlineDocument || null;
  if (offlineDoc) {
    if (paras.some((p, i) => p.offlineKey !== offlineDoc.records[i]?.key)) {
      throw new Error('格式档案记录顺序发生变化，已阻止回写');
    }
    return exportFormat(offlineDoc, paras, options);
  }
  if (doc.offlineRule) {
    const reparsed = parseFormatAny(String(doc.rawText ?? ''), doc.offlineRule);
    if (!reparsed || reparsed.errors?.length || reparsed.records.length !== paras.length) {
      throw new Error('离线格式档案重建失败，已阻止回写');
    }
    return exportFormat(reparsed, paras, options);
  }
  return withParseConf(doc.parseConf, () => buildExport(paras, doc.nl || '\n', !!doc.trailingBlank, options));
}
