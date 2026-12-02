import {
  CORPUS_MAX_ENTRIES, extractCorpusEntries, mergeCorpusEntries, searchCorpus, summarizeCorpusSources,
} from '../core/corpus-ref.js';
import { toast } from './toast.svelte.js';

export const CORPUS_STORAGE_KEY = 'galweave_v6_ref_corpus_v1';
const CORPUS_MAX_BYTES = 3_500_000;

/** 仅裁剪本次新增尾部条目，绝不删减升级前或此前已存在的旧语料 */
function fitNewEntriesToByteBudget(existing, mergedEntries, maxBytes = CORPUS_MAX_BYTES) {
  const existingCount = Array.isArray(existing) ? existing.length : 0;
  let json = JSON.stringify(mergedEntries);
  if (json.length * 2 <= maxBytes) return { entries: mergedEntries, json, byteTrimmed: 0 };
  if (mergedEntries.length <= existingCount) {
    return { entries: mergedEntries, json, byteTrimmed: 0 };
  }
  let lo = existingCount;
  let hi = mergedEntries.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const sliceJson = JSON.stringify(mergedEntries.slice(0, mid));
    if (sliceJson.length * 2 <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  const kept = mergedEntries.slice(0, lo);
  json = JSON.stringify(kept);
  return { entries: kept, json, byteTrimmed: mergedEntries.length - kept.length };
}

export const corpusState = $state({
  loaded: false,
  entries: [],
  sources: [],
  query: '',
  results: [],
  importing: false,
});

function setCorpusEntries(entries) {
  corpusState.entries = entries;
  corpusState.sources = summarizeCorpusSources(entries);
  corpusState.results = searchCorpus(entries, corpusState.query);
}

export function loadCorpus() {
  if (corpusState.loaded) return;
  try {
    const raw = localStorage.getItem(CORPUS_STORAGE_KEY);
    if (raw) {
      const stored = JSON.parse(raw);
      if (!Array.isArray(stored)) throw new Error('历史语料格式无效');
      setCorpusEntries(stored.slice(0, CORPUS_MAX_ENTRIES).filter((entry) =>
        typeof entry?.src === 'string' && typeof entry.dst === 'string'
        && typeof entry.speaker === 'string' && typeof entry.sourceName === 'string'));
    }
    corpusState.loaded = true;
  } catch {
    toast.error('无法读取本地历史语料');
  }
}

function saveCorpus(entries, existingBase = entries) {
  let fitted = entries;
  let byteTrimmed = 0;
  try {
    if (entries.length) {
      const sized = fitNewEntriesToByteBudget(existingBase, entries);
      fitted = sized.entries;
      byteTrimmed = sized.byteTrimmed;
      localStorage.setItem(CORPUS_STORAGE_KEY, sized.json);
    } else {
      localStorage.removeItem(CORPUS_STORAGE_KEY);
    }
  } catch {
    toast.error('历史语料保存失败，请检查浏览器本地存储空间');
    return { ok: false, byteTrimmed: 0 };
  }
  corpusState.loaded = true;
  setCorpusEntries(fitted);
  return { ok: true, byteTrimmed };
}

export function importCorpusTexts(files) {
  loadCorpus();
  if (!corpusState.loaded) return null;
  corpusState.importing = true;
  try {
    const existing = corpusState.entries;
    const imported = files.map(({ name, content }) => extractCorpusEntries(content, name));
    const summary = mergeCorpusEntries(existing, imported.flat());
    let byteTrimmed = 0;
    if (summary.added) {
      const sized = fitNewEntriesToByteBudget(existing, summary.entries);
      byteTrimmed = sized.byteTrimmed;
      if (sized.entries.length > existing.length) {
        const saved = saveCorpus(sized.entries, existing);
        if (!saved.ok) return null;
      }
    }
    const effectiveAdded = Math.max(0, summary.added - byteTrimmed);
    return {
      ...summary,
      added: effectiveAdded,
      truncated: summary.truncated + byteTrimmed,
      emptyFiles: imported.filter((entries) => !entries.length).length,
    };
  } finally {
    corpusState.importing = false;
  }
}

export function removeCorpusSource(sourceName) {
  loadCorpus();
  if (!corpusState.loaded) return false;
  const entries = corpusState.entries.filter((entry) => entry.sourceName !== sourceName);
  return entries.length < corpusState.entries.length && saveCorpus(entries).ok;
}

export function clearCorpus() {
  return saveCorpus([]).ok;
}

export function runCorpusSearch(query) {
  loadCorpus();
  corpusState.query = String(query ?? '');
  corpusState.results = searchCorpus(corpusState.entries, corpusState.query);
  return corpusState.results;
}
