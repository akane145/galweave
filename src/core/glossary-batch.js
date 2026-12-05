import { parseCsv } from './csv.js';
import { maskProtectedTokens, restoreProtectedTokens } from './universal-parser.js';

const sourceHeaders = ['原文', '日文', '原名', 'src', 'source'];
const targetHeaders = ['译文', '中文', '译名', 'dst', 'target'];
const csvPair = /^\s*("(?:[^"]|"")*"|[^",]*)\s*,\s*("(?:[^"]|"")*"|[^",]*)\s*$/;

function unquote(field) {
  const trimmed = field.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replaceAll('""', '"').trim();
  }
  return trimmed;
}

function splitPair(line) {
  if (line.includes('\t')) return line.split('\t', 2).map(unquote);

  const separators = [...line.matchAll(/"(?:[^"]|"")*"|(->|→|=)/g)].filter((match) => match[1]);
  const separator = separators.find((match) => match[1] !== '=') ?? separators[0];
  if (separator) {
    return [line.slice(0, separator.index), line.slice(separator.index + separator[0].length)].map(unquote);
  }
  const csv = csvPair.exec(line);
  if (!csv) return [];
  // Trim padding around quoted CSV fields before handing them to the shared parser.
  return parseCsv(csv.slice(1).map((field) => field.trim()).join(','))[0]?.map((field) => field.trim()) ?? [];
}

function normalizeHeader(value) {
  return value.replace(/[\s"']/g, '').toLowerCase();
}

/** Keep the first occurrence of a source. Count skipped physical lines, excluding a final line terminator. */
export function parseBatchGlossaryText(rawText) {
  const entries = [];
  const seen = new Set();
  let skippedLines = 0;
  if (!rawText) return { entries, skippedLines };

  const lines = String(rawText).replace(/^\uFEFF/, '').replace(/\r?\n$/, '').split(/\r?\n/);
  for (const line of lines) {
    const [src, dst] = /^\s*(?:#|\/\/|$)/.test(line) ? [] : splitPair(line);
    if (!src || !dst || seen.has(src)
      || (sourceHeaders.includes(normalizeHeader(src)) && targetHeaders.includes(normalizeHeader(dst)))) {
      skippedLines++;
      continue;
    }
    seen.add(src);
    entries.push({ src, dst });
  }
  return { entries, skippedLines };
}

export function mapSelectionAfterEdits(start, end, edits = []) {
  const mapPos = (pos) => {
    let next = Number.isFinite(pos) ? pos : 0;
    for (const edit of edits) {
      if (!edit) continue;
      const delta = edit.len - (edit.to - edit.from);
      if (pos >= edit.to) {
        next += delta;
      } else if (pos > edit.from) {
        next = edit.from + (next - pos) + edit.len;
      }
    }
    return Math.max(0, next);
  };
  const s = mapPos(start);
  const e = mapPos(end);
  return { start: s, end: Math.max(s, e) };
}

export function replaceTermsInLine(text, termsMap, profile) {
  const unchanged = { text, count: 0, applied: [] };
  const terms = Object.entries(termsMap ?? {})
    .filter(([src, dst]) => src.trim() && typeof dst === 'string' && dst.trim())
    .sort(([a], [b]) => b.length - a.length);
  if (!text || !terms.length) return unchanged;

  const mask = maskProtectedTokens(text, profile);
  const applied = new Map();
  const edits = [];
  let count = 0;

  function replaceSegment(segment, origOffset) {
    if (!segment) return segment;
    const occupied = new Uint8Array(segment.length);
    const matches = [];
    for (const [src, dst] of terms) {
      let from = segment.indexOf(src);
      while (from !== -1) {
        const to = from + src.length;
        if (occupied.subarray(from, to).includes(1)) {
          from = segment.indexOf(src, from + 1);
        } else {
          occupied.fill(1, from, to);
          if (src !== dst) matches.push({ from, to, src, dst });
          from = segment.indexOf(src, to);
        }
      }
    }

    let cursor = 0;
    let result = '';
    for (const { from, to, src, dst } of matches.sort((a, b) => a.from - b.from)) {
      result += segment.slice(cursor, from) + dst;
      cursor = to;
      applied.set(src, { src, dst });
      edits.push({ from: origOffset + from, to: origOffset + to, len: dst.length });
      count++;
    }
    return result + segment.slice(cursor);
  }

  // Replace only between tokens so even a term matching the placeholder cannot touch it.
  let cursor = 0;
  let origCursor = 0;
  let next = '';
  for (const token of mask.tokens) {
    const start = mask.text.indexOf(token.placeholder, cursor);
    const seg = mask.text.slice(cursor, start);
    next += replaceSegment(seg, origCursor) + token.placeholder;
    cursor = start + token.placeholder.length;
    origCursor = token.sourceEnd;
  }
  next += replaceSegment(mask.text.slice(cursor), origCursor);
  if (!count) return unchanged;

  const restored = restoreProtectedTokens(next, mask);
  if (!restored.ok) return unchanged;
  const out = { text: restored.text, count, applied: [...applied.values()] };
  Object.defineProperty(out, 'edits', { value: edits, enumerable: false });
  return out;
}
