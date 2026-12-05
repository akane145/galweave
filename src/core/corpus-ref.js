import { isRecordPackJson } from './json-script.js';
import { isPlaceholderTrans, transValue } from './parsers.js';
import { normalizeSource, similarity } from './tm.js';
import { canonicalizeDocument, parseDocument } from './universal-parser.js';
import { parseScriptText, unsupportedNamedScript } from '../services/document-codec.js';

export const CORPUS_MAX_ENTRIES = 8000;

function parseCorpusScript(rawText, sourceName) {
  const parsed = parseScriptText(rawText, [], { fileName: sourceName });
  if (unsupportedNamedScript(sourceName, { codecMeta: parsed.codecMeta })) return [];
  if (parsed.codecMeta) return parsed.paras;

  // Recognize marked pairs from other projects, including scripts with no blank separators.
  const document = parseDocument(rawText);
  if (document.stats.paired && document.format.framing.targetMark) {
    const canonical = canonicalizeDocument(document);
    if (canonical.ok) {
      return parseScriptText(canonical.text, [], {
        forceStandard: true,
        parseConf: { open: '☆', close: '★', regex: '' },
      }).paras;
    }
  }
  return parsed.paras;
}

export function extractCorpusEntries(rawText, sourceName) {
  if (!rawText || isRecordPackJson(rawText)) return [];
  const seen = new Set();
  const entries = [];
  for (const para of parseCorpusScript(rawText, sourceName)) {
    const src = (para.content || para.name || '').trim();
    const dst = transValue(para).trim();
    if (para.readOnly || !src || !dst || src === dst || isPlaceholderTrans(para)) continue;
    const key = JSON.stringify([src, dst]);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ src, dst, speaker: para.name || '', sourceName });
  }
  return entries;
}

/** Keep existing entries first and retain provenance for identical pairs in different sources. */
export function mergeCorpusEntries(existing, incoming, maxEntries = CORPUS_MAX_ENTRIES) {
  const entries = [];
  const seen = new Set();
  let added = 0;
  let skipped = 0;
  let truncated = 0;
  function append(entry, isIncoming) {
    const key = JSON.stringify([entry.src, entry.dst, entry.sourceName]);
    if (seen.has(key)) {
      if (isIncoming) skipped++;
      return;
    }
    seen.add(key);
    if (entries.length >= maxEntries) {
      truncated++;
      return;
    }
    entries.push(entry);
    if (isIncoming) added++;
  }
  for (const entry of existing) append(entry, false);
  for (const entry of incoming) append(entry, true);
  return { entries, added, skipped, truncated };
}

export function summarizeCorpusSources(entries) {
  const counts = new Map();
  for (const { sourceName } of entries) {
    counts.set(sourceName, (counts.get(sourceName) ?? 0) + 1);
  }
  return [...counts].map(([sourceName, count]) => ({ sourceName, count }));
}

export function searchCorpus(entries, query, { limit = 20 } = {}) {
  const raw = String(query ?? '').trim();
  if (!raw || limit <= 0) return [];
  const normalized = normalizeSource(raw);
  const matches = [];
  for (const entry of entries) {
    const source = normalizeSource(entry.src);
    if (entry.src.trim() === raw || (normalized && source === normalized)) {
      matches.push({ ...entry, matchType: 'exact', score: 1 });
    } else if (entry.src.includes(raw) || (normalized && source.includes(normalized))) {
      matches.push({ ...entry, matchType: 'substring', score: 0.95 });
    } else if (entry.dst.includes(raw) || (normalized && normalizeSource(entry.dst).includes(normalized))) {
      matches.push({ ...entry, matchType: 'substring', score: 0.85 });
    } else {
      const score = similarity(entry.src, raw);
      if (score >= 0.25) matches.push({ ...entry, matchType: 'similar', score });
    }
  }
  return matches.sort((a, b) => b.score - a.score).slice(0, limit);
}
