// src/services/document-codec.js — 脚本解析与回写纯逻辑（零 DOM、零 Svelte 依赖，可直跑 node --test）

import { parseFile, buildExport, getParseConf, setParseConf } from '../core/parsers.js';
import { chooseFormatAny, parseFormatAny, formatParas, exportFormat } from '../core/offline-formats.js';
import { parseJsonScript, serializeJsonScript } from '../core/json-script.js';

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

/**
 * 纯函数：解析脚本文本。
 * - 若传入 `opts.selectedOfflineRule`，按用户选定档案解析；
 * - 否则尝试 `chooseFormatAny`（返回匹配文档数组）：
 *   - 0 命中：回退标准 `parsers.parseFile`；
 *   - 1 命中（唯一无错）：采用离线档案；
 *   - >=2 命中（多档案歧义）：返回 `ambiguousCandidates` 供上层弹选择框，绝不静默降级破坏原文结构。
 */
export function parseScriptText(rawText, offlineFormats = [], opts = {}) {
  const text = String(rawText ?? '');
  const nl = text.includes('\r\n') ? '\r\n' : '\n';

  if (opts?.selectedOfflineRule) {
    const doc = parseFormatAny(text, opts.selectedOfflineRule);
    if (doc && !doc.errors?.length && !doc.unmatched?.length) {
      return {
        paras: formatParas(doc),
        nl,
        trailingBlank: false,
        offlineRule: doc.rule || opts.selectedOfflineRule,
        offlineDocument: doc,
        ambiguousCandidates: null,
      };
    }
  }

  if (Array.isArray(offlineFormats) && offlineFormats.length > 0 && !opts?.forceStandard) {
    try {
      const candidates = chooseFormatAny(text, offlineFormats)
        .filter((d) => d && !d.errors?.length && !d.unmatched?.length && Array.isArray(d.records) && d.records.length > 0);
      if (candidates.length === 1) {
        const doc = candidates[0];
        return {
          paras: formatParas(doc),
          nl,
          trailingBlank: false,
          offlineRule: doc.rule || null,
          offlineDocument: doc,
          ambiguousCandidates: null,
        };
      }
      if (candidates.length > 1) {
        return {
          paras: [],
          nl,
          trailingBlank: false,
          offlineRule: null,
          offlineDocument: null,
          ambiguousCandidates: candidates,
        };
      }
    } catch (e) {
      // 格式配置本身异常时不崩溃，继续走标准解析
    }
  }

  if (!opts?.forceStandard && !opts?.selectedOfflineRule) {
    const jsonParsed = parseJsonScript(text);
    if (jsonParsed) {
      return {
        ...jsonParsed,
        offlineRule: null,
        offlineDocument: null,
        ambiguousCandidates: null,
      };
    }
  }

  const parsed = withParseConf(opts?.parseConf, () => parseFile(text));
  return {
    paras: parsed.paras,
    nl: parsed.nl || nl,
    trailingBlank: !!parsed.trailingBlank,
    offlineRule: null,
    offlineDocument: null,
    ambiguousCandidates: null,
  };
}

/**
 * 纯函数：按文档所属规则序列化为可写回原文件的文本。
 * 复用 `buildExport` 离线与标准分支，并尊重会话级 `doc.parseConf`。
 */
export function serializeDocument(doc, options) {
  if (!doc) return '';
  if (doc.jsonMeta) {
    return serializeJsonScript(doc.rawText, doc.paras, doc.jsonMeta, options);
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
