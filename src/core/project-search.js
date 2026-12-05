// project-search.js — 项目级跨文件全局搜索 & 译法不一致查重（纯逻辑，无 DOM 依赖）

import { stripBrackets, transValue } from './parsers.js';

const DEFAULT_MAX_RESULTS = 300;
const DEFAULT_MAX_GROUPS = 200;

function hasMatch(hay, needle, matchCase){
  if (!hay) return false;
  const h = matchCase ? String(hay) : String(hay).toLowerCase();
  return h.includes(needle);
}

function normalizePhrase(text){
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return '';
  return stripBrackets(trimmed).trim();
}

function normalizePositiveInt(value, fallback){
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function speakerOf(p){
  return String(p.nameTr || p.name || '').trim();
}

function contextOf(p){
  const orig = String(p.content ?? p.orig ?? '').replace(/\s+/g, ' ').trim();
  const speaker = speakerOf(p);
  const preview = speaker ? `${speaker}：${orig}` : orig;
  return preview.length > 72 ? `${preview.slice(0, 72)}…` : preview;
}

/**
 * 跨文档全局搜索。
 * @param {Array<{name:string, path?:string|null, handle?:any, tabKey?:string|null, isCurrent?:boolean, paras:Array}>} docs
 * @param {string} query
 * @param {{scope?:'all'|'orig'|'trans'|'name', matchCase?:boolean, maxResults?:number}} [opts]
 * @returns {{total:number, truncated:boolean, groups:Array<{name:string, path:string|null, handle:any, tabKey?:string|null, isCurrent?:boolean, matches:Array}>}}
 */
export function searchProjectDocs(docs, query, opts = {}){
  if (typeof query !== 'string' || query.length === 0 || !Array.isArray(docs) || docs.length === 0){
    return { total: 0, truncated: false, groups: [] };
  }
  const rawScope = opts && opts.scope ? String(opts.scope) : 'all';
  const scope = (rawScope === 'orig' || rawScope === 'trans' || rawScope === 'name') ? rawScope : 'all';
  const matchCase = !!(opts && opts.matchCase);
  const maxResults = normalizePositiveInt(opts && opts.maxResults, DEFAULT_MAX_RESULTS);
  const needle = matchCase ? query : query.toLowerCase();

  const checkOrig = scope === 'all' || scope === 'orig';
  const checkTrans = scope === 'all' || scope === 'trans';
  const checkName = scope === 'all' || scope === 'name';

  const groups = [];
  let total = 0;
  let truncated = false;

  for (const doc of docs){
    if (!doc || !Array.isArray(doc.paras) || doc.paras.length === 0) continue;
    const matches = [];
    for (let rowIndex = 0; rowIndex < doc.paras.length; rowIndex++){
      const p = doc.paras[rowIndex];
      if (!p) continue;
      const orig = String(p.content ?? p.orig ?? '');
      const trans = String(p.translation ?? '');
      const name = String(p.name ?? '');
      const nameTr = String(p.nameTr ?? '');

      const matchedFields = [];
      if (checkOrig && hasMatch(orig, needle, matchCase)) matchedFields.push('orig');
      if (checkTrans && hasMatch(trans, needle, matchCase)) matchedFields.push('trans');
      if (checkName && (hasMatch(name, needle, matchCase) || hasMatch(nameTr, needle, matchCase))){
        matchedFields.push('name');
      }
      if (!matchedFields.length) continue;

      if (total >= maxResults){
        truncated = true;
        break;
      }

      matches.push({
        rowIndex,
        id: p.id !== undefined && p.id !== null ? String(p.id) : String(rowIndex),
        orig,
        trans,
        name,
        nameTr,
        matchedFields,
      });
      total++;
    }
    if (matches.length){
      groups.push({
        name: String(doc.name || ''),
        path: doc.path ?? null,
        handle: doc.handle ?? null,
        tabKey: doc.tabKey ?? null,
        isCurrent: !!doc.isCurrent,
        matches,
      });
    }
    if (truncated) break;
  }

  return { total, truncated, groups };
}

/**
 * 扫描多文档中“同一原文对应多种不同译法”的不一致条目。
 * 跳过 isName 与未翻译（!p.done 或 transValue 为空）段落。
 * @param {Array<{name:string, path?:string|null, handle?:any, tabKey?:string|null, isCurrent?:boolean, paras:Array}>} docs
 * @param {{maxGroups?:number}} [opts]
 * @returns {Array<{orig:string, totalCount:number, variants:Array<{trans:string, count:number, refs:Array}>}>}
 */
export function findProjectInconsistencies(docs, opts = {}){
  if (!Array.isArray(docs) || docs.length === 0) return [];
  const maxGroups = normalizePositiveInt(opts && opts.maxGroups, DEFAULT_MAX_GROUPS);
  const byOrig = new Map();

  for (const doc of docs){
    if (!doc || !Array.isArray(doc.paras)) continue;
    const docName = String(doc.name || '');
    const docPath = doc.path ?? null;
    const docHandle = doc.handle ?? null;
    const docTabKey = doc.tabKey ?? null;
    const docIsCurrent = !!doc.isCurrent;
    const relPath = String(doc.relPath || doc.name || '');
    const occurrences = new Map();
    const nextPreviews = [];
    let nextOrig = '';
    for (let i = doc.paras.length - 1; i >= 0; i--){
      const p = doc.paras[i];
      if (!p || p.isName) continue;
      nextPreviews[i] = nextOrig;
      nextOrig = contextOf(p);
    }

    let previous = '';
    for (let rowIndex = 0; rowIndex < doc.paras.length; rowIndex++){
      const p = doc.paras[rowIndex];
      if (!p || p.isName) continue;
      const prevOrig = previous;
      previous = contextOf(p);
      const origKey = normalizePhrase(p.content ?? p.orig ?? '');
      if (!origKey) continue;
      const occ = occurrences.get(origKey) ?? 0;
      occurrences.set(origKey, occ + 1);
      if (!p.done) continue;
      const trans = String(p.translation ?? '');
      const rawTv = transValue({
        brackets: !!p.brackets,
        translation: trans,
      });
      if (!rawTv || !rawTv.trim()) continue;

      const transKey = normalizePhrase(rawTv);
      if (!transKey) continue;

      let entry = byOrig.get(origKey);
      if (!entry){
        entry = { orig: origKey, totalCount: 0, variantsMap: new Map(), speakerVariants: new Map(), hasSameSpeakerConflict: false };
        byOrig.set(origKey, entry);
      }
      entry.totalCount++;
      const speaker = speakerOf(p);
      if (entry.speakerVariants.has(speaker) && entry.speakerVariants.get(speaker) !== transKey){
        entry.hasSameSpeakerConflict = true;
      }
      entry.speakerVariants.set(speaker, transKey);

      let variant = entry.variantsMap.get(transKey);
      if (!variant){
        variant = { trans: transKey, count: 0, refs: [] };
        entry.variantsMap.set(transKey, variant);
      }
      variant.count++;
      const ref = {
        name: docName,
        path: docPath,
        handle: docHandle,
        tabKey: docTabKey,
        isCurrent: docIsCurrent,
        rowIndex,
        id: p.id !== undefined && p.id !== null ? String(p.id) : String(rowIndex),
      };
      const rowId = String(p.offlineKey || p.id || '');
      const metadata = {
        relPath,
        rowKey: rowId ? `${rowId}:${occ}` : '',
        occ,
        speaker,
        rawSpeaker: String(p.name || '').trim(),
        prevOrig,
        nextOrig: nextPreviews[rowIndex],
        projectId: doc.projectId || '',
        structureRevision: doc.structureRevision,
        trans,
      };
      // Callers without a project path retain the legacy enumerable reference shape.
      if (doc.relPath === undefined){
        for (const [key, value] of Object.entries(metadata)){
          Object.defineProperty(ref, key, { value });
        }
      } else {
        Object.assign(ref, metadata);
      }
      variant.refs.push(ref);
    }
  }

  const out = [];
  for (const entry of byOrig.values()){
    if (entry.variantsMap.size < 2) continue;
    const variants = Array.from(entry.variantsMap.values()).sort(
      (a, b) => b.count - a.count || a.trans.localeCompare(b.trans, 'zh-CN')
    );
    out.push({
      orig: entry.orig,
      totalCount: entry.totalCount,
      hasSameSpeakerConflict: entry.hasSameSpeakerConflict,
      speakerCount: entry.speakerVariants.size,
      conflictKind: entry.hasSameSpeakerConflict ? 'same-speaker' : 'cross-speaker',
      variants,
    });
  }

  out.sort(
    (a, b) =>
      Number(b.hasSameSpeakerConflict) - Number(a.hasSameSpeakerConflict) ||
      b.totalCount - a.totalCount ||
      b.variants.length - a.variants.length ||
      a.orig.localeCompare(b.orig, 'ja')
  );

  return out.slice(0, maxGroups);
}
