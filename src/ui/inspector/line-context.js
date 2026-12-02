// src/ui/inspector/line-context.js — 当前行智能语境流聚合器（纯逻辑，零 DOM 依赖，可 node --test 单测）
//
// 一次计算当前激活行所需全部上下文：
//   1. 说话人人设（按 p.name 查 glossary.personas）
//   2. 翻译记忆候选列表（按 Alt+1 / Alt+2 / Alt+3 顺序：精确角色/通用变体优先，其次 bigram Dice 相似命中并附 srcdiff）
//   3. 原文命中的术语表词条（去重，供一键插入）
//   4. 行级 QA 与完成度诊断

import { scanTerms } from '../../core/parsers.js';
import { personaText, sanitizePersona } from '../../core/glossary.js';
import { variantsOf, findSimilar, entrySourceLabel, isConfirmed, normalizeSource } from '../../core/tm.js';
import { diffSourcePair } from '../../core/srcdiff.js';
import { analyzeRowQA, termEntries } from '../../core/qa.js';

/**
 * 构建当前行的完整语境视图数据。
 *
 * @param {{
 *   para: object|null,
 *   glossary?: { names?: object, terms?: object, personas?: object },
 *   tm?: { version:number, entries:Array },
 *   checkControls?: boolean,
 *   maxTm?: number
 * }} input
 */
export function buildLineContext(input = {}) {
  const p = input.para || null;
  if (!p) {
    return {
      speaker: '',
      speakerTr: '',
      persona: null,
      personaSummary: '',
      tmSuggestions: [],
      termHits: [],
      qaIssues: [],
    };
  }

  const gloss = input.glossary || { names: {}, terms: {}, personas: {} };
  const speaker = String(p.name || '').trim();
  const speakerTr = String(p.nameTr || gloss.names?.[speaker] || speaker).trim();

  // 1) 说话人人设
  const rawPersona = speaker ? gloss.personas?.[speaker] || null : null;
  const persona = sanitizePersona(rawPersona);
  const personaSummary = persona ? personaText(persona) : '';

  // 2) 翻译记忆候选（精确多角色变体优先，其次高相似命中；精确匹配不重复展示两份相同原句）
  const tmSuggestions = [];
  const maxTm = Number.isInteger(input.maxTm) && input.maxTm > 0 ? input.maxTm : 6;
  const src = String(p.content || '');

  if (input.tm && src.trim() && !p.isName) {
    const seen = new Set();
    const exactVariants = variantsOf(input.tm, src);
    // 当前说话人优先，其次已确认，其次最近使用
    exactVariants.sort((a, b) => {
      const aMatch = speaker && a.name === speaker ? 1 : 0;
      const bMatch = speaker && b.name === speaker ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
      const aConf = isConfirmed(a) ? 1 : 0;
      const bConf = isConfirmed(b) ? 1 : 0;
      if (aConf !== bConf) return bConf - aConf;
      return (b.at || 0) - (a.at || 0);
    });

    for (const entry of exactVariants) {
      if (tmSuggestions.length >= maxTm) break;
      const dedupeKey = `${entry.dst}\u0001${entry.name || ''}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      tmSuggestions.push({
        kind: 'exact',
        score: 1,
        entry,
        confirmed: isConfirmed(entry),
        sourceLabel: entrySourceLabel(entry),
        diff: null, // 精确命中无需原句对照
      });
    }

    if (tmSuggestions.length < maxTm) {
      const normSrc = normalizeSource(src);
      const sims = findSimilar(input.tm, src, { limit: maxTm + 4 });
      for (const hit of sims) {
        if (tmSuggestions.length >= maxTm) break;
        const entry = hit.entry || hit;
        if (!entry || normalizeSource(entry.src) === normSrc) continue;
        const dedupeKey = `${entry.dst}\u0001${entry.name || ''}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        const diff = diffSourcePair(src, entry.src);
        tmSuggestions.push({
          kind: 'similar',
          score: Number.isFinite(hit.score) ? hit.score : 0.75,
          entry,
          confirmed: isConfirmed(entry),
          sourceLabel: entrySourceLabel(entry),
          diff: diff.changed ? diff : null,
        });
      }
    }
  }

  // 3) 原文命中的术语（按源词去重）
  const termHits = [];
  if (!p.isName && gloss.terms && Object.keys(gloss.terms).length > 0) {
    const seenTerm = new Set();
    for (const h of scanTerms(src, gloss.terms)) {
      const termSrc = src.slice(h.from, h.to);
      if (!termSrc || seenTerm.has(termSrc)) continue;
      seenTerm.add(termSrc);
      termHits.push({ src: termSrc, dst: h.dst || '' });
    }
  }

  // 4) 行级 QA
  const entries = termEntries(gloss);
  const qaIssues =
    !p.isName && (entries.length > 0 || input.checkControls)
      ? analyzeRowQA(p, entries, { checkControls: !!input.checkControls }) || []
      : [];

  return {
    speaker,
    speakerTr,
    persona,
    personaSummary,
    tmSuggestions,
    termHits,
    qaIssues,
  };
}
