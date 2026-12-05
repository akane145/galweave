import { buildExportText, normalizeExportFormat, suggestExportName } from './exporter.js';
import { canExportOriginalCopy, getCodecMeta, serializeDocument } from '../services/document-codec.js';
import { buildExport } from './parsers.js';
import { summarizeParsedParas } from './project-progress.js';

export function safeBatchFileName(name, format, usedNames) {
  const basename = String(name ?? '').split(/[\\/]/).pop().replace(/[<>:"|?*]/g, '_').replace(/[. ]+$/, '');
  const proposed = suggestExportName(basename, format);
  const taken = new Set(Array.from(usedNames, (used) => used.toLowerCase()));
  const candidate = uniqueBatchPath(proposed, taken);
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function uniqueBatchPath(proposed, taken) {
  const dot = proposed.lastIndexOf('.');
  const hasExtension = dot > proposed.lastIndexOf('/') + 1;
  const stem = hasExtension ? proposed.slice(0, dot) : proposed;
  const ext = hasExtension ? proposed.slice(dot) : '';
  let candidate = proposed;
  for (let suffix = 2; taken.has(candidate.toLowerCase()); suffix++) {
    candidate = `${stem}_${suffix}${ext}`;
  }
  return candidate;
}

function serializeOriginalScript(doc) {
  if (getCodecMeta(doc)) return serializeDocument(doc, { exportCopy: true });
  const paras = doc.paras || [];
  return paras.length ? buildExport(paras, doc.nl || '\n', !!doc.trailingBlank, { exportCopy: true }) : '';
}

export function safeBatchRelativePath(relPath, format, usedPaths) {
  const parts = String(relPath ?? '').replace(/^[A-Za-z]:/, '').split(/[\\/]+/)
    .map((segment) => segment.replace(/[<>:"|?*\p{Cc}]/gu, '_').trim().replace(/[. ]+$/, ''))
    .filter(Boolean)
    .map((segment) => /^(?:con|conin\$|conout\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(segment)
      ? `_${segment}` : segment);
  const basename = parts.pop();
  const prefix = parts.length ? `${parts.join('/')}/` : '';
  const result = uniqueBatchPath(prefix + suggestExportName(basename, format), usedPaths);
  usedPaths.add(result.toLowerCase());
  return result;
}

export function buildBatchExportPlan(docs, {
  format = 'bilingual', serializeOriginal = serializeOriginalScript, preserveHierarchy = false,
} = {}) {
  format = normalizeExportFormat(format);
  const usedNames = new Set();
  const items = docs.map((doc) => {
    let text = '';
    let skipReason = '';
    if (format !== 'original') {
      text = buildExportText(format, doc.paras, { filename: doc.name });
    } else if (!canExportOriginalCopy(doc, { batch: true })) {
      skipReason = '该文档已锁定原格式回写';
    } else {
      try {
        text = serializeOriginal(doc) || '';
        if (!text.trim()) skipReason = '原格式导出内容为空';
      } catch (error) {
        skipReason = error?.message || '无法生成原格式交付物';
      }
    }
    const outRelPath = preserveHierarchy && doc.relPath
      ? safeBatchRelativePath(doc.relPath || doc.name, format, usedNames) : '';
    return {
      docId: doc.id,
      name: doc.name,
      outName: outRelPath || safeBatchFileName(doc.name, format, usedNames),
      ...(outRelPath ? { outRelPath } : {}),
      text: skipReason ? '' : text,
      skipped: !!skipReason,
      skipReason,
      stats: summarizeParsedParas(doc.paras),
    };
  });
  const exportable = items.filter((item) => !item.skipped).length;
  return { format, items, summary: { total: items.length, exportable, skipped: items.length - exportable } };
}

export function buildCombinedExportText(items, { format = 'bilingual', nl = '\n' } = {}) {
  const exportable = items.filter((item) => !item.skipped);
  if (format === 'csv') {
    const parts = [];
    for (const { text } of exportable) {
      if (!text?.trim()) continue;
      const headerEnd = text.indexOf('\n');
      if (!parts.length) {
        parts.push(headerEnd === -1 ? text : text.slice(0, headerEnd).replace(/\r$/, ''));
      }
      if (headerEnd === -1) continue;
      const data = text.slice(headerEnd + 1).replace(/\r?\n$/, '');
      if (data) parts.push(data);
    }
    return parts.length ? parts.join(nl) + nl : '';
  }

  return exportable.map(({ name, text }, index) => {
    const section = `===== ${name} =====${nl}${text}`;
    if (index === exportable.length - 1) return section;
    return section + (section.endsWith('\n') ? nl : nl + nl);
  }).join('');
}
