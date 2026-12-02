// src/core/raw-source.js — 原文件未规则化原始文本与当前行/未识别行映射（纯逻辑，零 DOM 依赖）

/** 把原始脚本文本拆成 1-based 物理行数组（含每行在原文本中的起止字符偏移） */
export function splitRawLinesWithOffsets(rawText) {
  const text = String(rawText ?? '');
  if (!text) return [];
  const lines = [];
  let start = 0;
  let lineNo = 1;
  while (start <= text.length) {
    const nl = text.indexOf('\n', start);
    if (nl < 0) {
      if (start < text.length || lines.length === 0) {
        const raw = text.slice(start).replace(/\r$/, '');
        lines.push({ line: lineNo, start, end: text.length, text: raw });
      }
      break;
    }
    const raw = text.slice(start, nl).replace(/\r$/, '');
    lines.push({ line: lineNo, start, end: nl + 1, text: raw });
    start = nl + 1;
    lineNo += 1;
    if (start === text.length) break;
  }
  return lines;
}

function offsetToLineRange(lines, startOffset, endOffset) {
  if (!lines.length) return { startLine: 1, endLine: 1 };
  const s = Math.max(0, startOffset);
  const e = Math.max(s, endOffset > s ? endOffset - 1 : s);
  let startLine = lines[0].line;
  let endLine = lines[lines.length - 1].line;
  for (const ln of lines) {
    if (s >= ln.start && s < ln.end) startLine = ln.line;
    if (e >= ln.start && e < ln.end) {
      endLine = ln.line;
      break;
    }
  }
  return { startLine, endLine: Math.max(startLine, endLine) };
}

/**
 * 为任意已打开文档构建原始未规则化视图：
 * - `lines`: 全部物理行（带 kind: 'source'|'target'|'comment'|'ignored'|'unmatched'|'blank'|'raw' 与对应 rowIndex）
 * - `rowMap`: rowIndex -> { rowIndex, startLine, endLine, sourceRaw, targetRaw, rawBlock }
 * - `unmatchedLines`: 未被当前格式规则识别/未规则化的非空原始行列表
 */
export function buildRawDocumentView(doc) {
  if (!doc) {
    return { lines: [], rowMap: [], unmatchedLines: [], ignoredLines: [], totalLines: 0, mode: 'none' };
  }
  const paras = Array.isArray(doc.paras) ? doc.paras : [];
  const offlineDoc = doc.offlineDocument || paras[0]?.offlineDocument || null;
  const rawText = typeof doc.rawText === 'string' && doc.rawText.length > 0
    ? doc.rawText
    : (typeof offlineDoc?.text === 'string' ? offlineDoc.text : '');

  // 无 rawText（如内置演示台本）时，按 paras 退化展示每行 orig
  if (!rawText) {
    const lines = [];
    const rowMap = [];
    paras.forEach((p, idx) => {
      const text = String(p?.orig || p?.content || '');
      const lineNo = idx + 1;
      lines.push({ line: lineNo, start: 0, end: text.length, text, kind: 'source', rowIndex: idx });
      rowMap[idx] = {
        rowIndex: idx,
        startLine: lineNo,
        endLine: lineNo,
        sourceRaw: text,
        targetRaw: String(p?.translation || ''),
        rawBlock: text,
      };
    });
    return { lines, rowMap, unmatchedLines: [], ignoredLines: [], totalLines: lines.length, mode: 'fallback' };
  }

  const baseLines = splitRawLinesWithOffsets(rawText);
  const lines = baseLines.map((ln) => ({
    ...ln,
    kind: ln.text.trim() === '' ? 'blank' : 'unmatched',
    rowIndex: null,
  }));
  const rowMap = new Array(paras.length).fill(null);

  if (offlineDoc && Array.isArray(offlineDoc.records)) {
    const ignorePrefixes = Array.isArray(offlineDoc.rule?.ignore) ? offlineDoc.rule.ignore : [];
    const unmatchedSet = new Set((offlineDoc.unmatched || []).map((u) => u?.line).filter(Number.isInteger));

    offlineDoc.records.forEach((rec, idx) => {
      if (!rec?.source || !rec?.target) return;
      const srcRange = offsetToLineRange(baseLines, rec.source.start, rec.source.end);
      const tgtRange = offsetToLineRange(baseLines, rec.target.start, rec.target.end);
      for (let ln = srcRange.startLine; ln <= srcRange.endLine; ln += 1) {
        const entry = lines[ln - 1];
        if (entry) {
          entry.kind = 'source';
          entry.rowIndex = idx;
        }
      }
      for (let ln = tgtRange.startLine; ln <= tgtRange.endLine; ln += 1) {
        const entry = lines[ln - 1];
        if (entry) {
          entry.kind = 'target';
          entry.rowIndex = idx;
        }
      }
      const sourceRaw = rawText.slice(rec.source.start, rec.source.end);
      const targetRaw = rawText.slice(rec.target.start, rec.target.end);
      const minStart = Math.min(rec.source.start, rec.target.start);
      const maxEnd = Math.max(rec.source.end, rec.target.end);
      const startLine = Math.min(srcRange.startLine, tgtRange.startLine);
      const endLine = Math.max(srcRange.endLine, tgtRange.endLine);
      rowMap[idx] = {
        rowIndex: idx,
        startLine,
        endLine,
        sourceRaw,
        targetRaw,
        rawBlock: rawText.slice(minStart, maxEnd),
      };
    });

    for (const entry of lines) {
      if (entry.rowIndex !== null || entry.kind === 'blank') continue;
      if (unmatchedSet.has(entry.line)) {
        entry.kind = 'unmatched';
      } else if (ignorePrefixes.some((p) => entry.text.trimStart().startsWith(p))) {
        entry.kind = 'ignored';
      } else {
        entry.kind = 'unmatched';
      }
    }

    const unmatchedLines = lines.filter((l) => l.kind === 'unmatched');
    const ignoredLines = lines.filter((l) => l.kind === 'ignored');
    return { lines, rowMap, unmatchedLines, ignoredLines, totalLines: lines.length, mode: 'offline' };
  }

  // 标准 / 镜像格式：按顺序将每个段落的 comments + orig + 同块后续译文行映射到物理行号
  let cursor = 0;
  for (let i = 0; i < paras.length; i += 1) {
    const p = paras[i];
    if (!p) continue;
    const origLineText = String(p.orig || '');
    const comments = Array.isArray(p.comments) ? p.comments : [];

    // 定位 orig 在物理行中的位置（自 cursor 起顺序匹配，保证重复行不串位）
    let origPos = -1;
    for (let k = cursor; k < lines.length; k += 1) {
      if (lines[k].text === origLineText) {
        origPos = k;
        break;
      }
    }
    if (origPos < 0) {
      rowMap[i] = {
        rowIndex: i,
        startLine: 0,
        endLine: 0,
        sourceRaw: origLineText,
        targetRaw: String(p.translation || ''),
        rawBlock: [...comments, origLineText].filter(Boolean).join('\n'),
      };
      continue;
    }

    // 向上回溯紧邻的注释行
    let blockStart = origPos;
    if (comments.length) {
      let cIdx = comments.length - 1;
      for (let k = origPos - 1; k >= cursor && cIdx >= 0; k -= 1) {
        if (lines[k].text === comments[cIdx]) {
          lines[k].kind = 'comment';
          lines[k].rowIndex = i;
          blockStart = k;
          cIdx -= 1;
        } else if (lines[k].kind === 'blank') {
          break;
        }
      }
    }

    lines[origPos].kind = 'source';
    lines[origPos].rowIndex = i;
    let blockEnd = origPos;
    let targetRaw = '';

    // 同段落块内紧跟的译文行（直到空行或下一段 orig）
    const nextOrig = paras[i + 1]?.orig || '';
    const nextComments = paras[i + 1]?.comments || [];
    const nextFirst = nextComments[0] || nextOrig;
    const nextIdx = origPos + 1;
    if (
      nextIdx < lines.length &&
      lines[nextIdx].kind !== 'blank' &&
      lines[nextIdx].text !== nextFirst
    ) {
      lines[nextIdx].kind = 'target';
      lines[nextIdx].rowIndex = i;
      blockEnd = nextIdx;
      targetRaw = lines[nextIdx].text;
    }

    const blockLines = [];
    for (let k = blockStart; k <= blockEnd; k += 1) blockLines.push(lines[k].text);
    rowMap[i] = {
      rowIndex: i,
      startLine: lines[blockStart].line,
      endLine: lines[blockEnd].line,
      sourceRaw: origLineText,
      targetRaw,
      rawBlock: blockLines.join('\n'),
    };
    cursor = blockEnd + 1;
  }

  const unmatchedLines = lines.filter((l) => l.kind === 'unmatched');
  const ignoredLines = lines.filter((l) => l.kind === 'comment' || l.kind === 'ignored');
  return { lines, rowMap, unmatchedLines, ignoredLines, totalLines: lines.length, mode: 'standard' };
}

/** 按视图模式与搜索关键字筛选原始物理行 */
export function filterRawLines(lines, { mode = 'all', query = '', includeIgnored = false } = {}) {
  const list = Array.isArray(lines) ? lines : [];
  const q = String(query || '').trim().toLowerCase();
  return list.filter((ln) => {
    if (mode === 'unmatched') {
      const okKind = ln.kind === 'unmatched' || (includeIgnored && (ln.kind === 'ignored' || ln.kind === 'comment'));
      if (!okKind) return false;
    }
    if (q && !ln.text.toLowerCase().includes(q) && !String(ln.line).includes(q)) {
      return false;
    }
    return true;
  });
}

/** 查找距离某个原始物理行最近的已映射译稿行（方便从未识别行快速跳回编辑舞台附近） */
export function nearestMappedRow(lines, lineNumber) {
  if (!Array.isArray(lines) || !lines.length) return -1;
  const idx = Math.max(0, Math.min(lines.length - 1, lineNumber - 1));
  if (Number.isInteger(lines[idx]?.rowIndex)) return lines[idx].rowIndex;
  for (let d = 1; d < lines.length; d += 1) {
    if (idx - d >= 0 && Number.isInteger(lines[idx - d]?.rowIndex)) return lines[idx - d].rowIndex;
    if (idx + d < lines.length && Number.isInteger(lines[idx + d]?.rowIndex)) return lines[idx + d].rowIndex;
  }
  return -1;
}
