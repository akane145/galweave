import { computeDone } from './parsers.js';

const HEADER = /^(?:\*([^|\s]+)(?:\s*\|\s*(.+))?|\/\/\s*={3,}\s*(.+?)\s*={3,}|#(?:scene|chapter)(?:(?:\s*[:：]\s*|\s+|(?=[\d_-]))(.+))?|■\s*(.+)|【(第[0-9０-９一二三四五六七八九十百千]+[章幕話回节節].*)】)$/iu;
const ID_PREFIX = /^(.+?)[_.:-]\d+[a-z]?$/iu;

function headerTitle(line, custom) {
  const match = custom?.exec(line);
  if (match) return (match.groups?.title || match[1] || match[0]).trim();
  const builtIn = HEADER.exec(line);
  return (builtIn?.[2] || builtIn?.slice(1).find(Boolean) || builtIn?.[0] || '').trim();
}

function metadataTitle(row, custom) {
  let title = '';
  for (const field of [row.comments, row.before]) {
    for (const entry of Array.isArray(field) ? field : [field]) {
      if (typeof entry !== 'string') continue;
      for (const line of entry.split(/\r\n|\n|\r/)) {
        title = headerTitle(line.trim(), custom) || title;
      }
    }
  }
  return title;
}

/** Scene bounds are inclusive zero-based paragraph indices. */
export function extractSceneOutline(paras, { rawText = '', customPattern = '' } = {}) {
  if (!paras?.length) return [];
  let custom;
  try {
    if (customPattern) custom = new RegExp(customPattern, 'u');
  } catch { /* Invalid custom expressions leave built-in markers enabled. */ }

  const rawLines = rawText ? rawText.split(/\r\n|\n|\r/).map((line) => line.trim()) : [];
  const positions = new Map();
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (!line) continue;
    const matches = positions.get(line);
    if (matches) matches.lines.push(i);
    else positions.set(line, { lines: [i], next: 0 });
  }

  const offlineRecords = paras[0]?.offlineDocument?.records;
  const outline = [];
  let lastLine = -1;
  let lastPrefix = '';
  let pendingTitle = '';
  let scene;
  for (let i = 0; i < paras.length; i++) {
    const row = paras[i] || {};
    const offlineRecord = offlineRecords?.[i];
    const offlineLine = offlineRecord?.key === row.offlineKey ? offlineRecord?.source?.line : undefined;
    let physical = row.lineIndex ?? ((row.sourceLine ?? row.line ?? offlineLine) - 1);
    if (!Number.isInteger(physical) || physical <= lastLine || physical >= rawLines.length) {
      const original = typeof row.orig === 'string' ? row.orig.trim() : '';
      const matches = positions.get(original);
      if (matches) {
        while (matches.lines[matches.next] <= lastLine) matches.next++;
      }
      physical = matches?.lines[matches.next];
    }

    let rawTitle = '';
    if (physical !== undefined) {
      for (let j = lastLine + 1; j < physical; j++) {
        pendingTitle = headerTitle(rawLines[j], custom) || pendingTitle;
      }
      lastLine = physical;
      // Fallback parsers can expose a marker as its own paragraph.
      const marker = headerTitle(rawLines[physical], custom);
      if (marker) pendingTitle = marker;
      else {
        rawTitle = pendingTitle;
        pendingTitle = '';
      }
    }
    const prefix = ID_PREFIX.exec(row.id || '')?.[1] || '';
    const title = rawTitle || ((row.comments || row.before) && metadataTitle(row, custom))
      || (prefix && prefix !== lastPrefix ? prefix : '');
    if (prefix) lastPrefix = prefix;

    if (title) {
      scene = { id: 'scene-' + i, title, startRow: i, endRow: i, totalRows: 0, doneRows: 0, percent: 0 };
      outline.push(scene);
    }
    if (scene) {
      scene.endRow = i;
      scene.totalRows++;
      const done = typeof row.done === 'boolean'
        ? row.done
        : (row.isName || typeof row.translation === 'string') && computeDone(row);
      if (done) scene.doneRows++;
    }
  }
  for (const node of outline) node.percent = Math.round(100 * node.doneRows / node.totalRows);
  return outline;
}

export function activeSceneForRow(outline, rowIndex) {
  if (!Number.isInteger(rowIndex)) return null;
  let low = 0;
  let high = outline.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    const scene = outline[middle];
    if (rowIndex < scene.startRow) high = middle - 1;
    else if (rowIndex > scene.endRow) low = middle + 1;
    else return scene;
  }
  return null;
}
