// glossary-extract.js — 从脚本段落自动提取说话人与高频片假名候选（纯逻辑，无 DOM 依赖）

const KATAKANA_RE = /[\u30A1-\u30F6\u30FC\u30FB]{2,}/g;
const PURE_PUNCT_KATA_RE = /^[\u30FC\u30FB]+$/;

function hasOwn(obj, key){
  return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
}

function compactSample(text, maxLen = 60){
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.length > maxLen ? s.slice(0, maxLen) + '…' : s;
}

/**
 * 从当前脚本段落提取待加入术语表的说话人与高频片假名候选。
 * @param {Array} paras
 * @param {{names?:Record<string,string>, terms?:Record<string,string>}} [existingGlossary]
 * @param {{minCount?:number, maxTerms?:number}} [opts]
 * @returns {{speakers:Array<{src:string, count:number, sample:string}>, terms:Array<{src:string, count:number, sample:string}>}}
 */
export function extractGlossaryCandidates(paras, existingGlossary = { names: {}, terms: {} }, opts = {}){
  if (!Array.isArray(paras) || paras.length === 0){
    return { speakers: [], terms: [] };
  }
  const existingNames = (existingGlossary && existingGlossary.names && typeof existingGlossary.names === 'object')
    ? existingGlossary.names
    : {};
  const existingTerms = (existingGlossary && existingGlossary.terms && typeof existingGlossary.terms === 'object')
    ? existingGlossary.terms
    : {};

  const rawMin = opts && opts.minCount !== undefined ? Number(opts.minCount) : 3;
  const minCount = Number.isFinite(rawMin) && rawMin >= 1 ? Math.floor(rawMin) : 3;
  const rawMax = opts && opts.maxTerms !== undefined ? Number(opts.maxTerms) : 80;
  const maxTerms = Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : 80;

  const speakerMap = new Map();
  const termMap = new Map();

  for (const p of paras){
    if (!p) continue;
    const content = String(p.content ?? '');

    // 1) 说话人：非空 p.name 以及 p.isName 行的 p.content（同一行不重复计次）
    const rawSpeaker = p.isName
      ? String(p.name || content).trim()
      : String(p.name || '').trim();
    if (rawSpeaker && !hasOwn(existingNames, rawSpeaker)){
      let entry = speakerMap.get(rawSpeaker);
      const lineSample = compactSample(p.isName ? '' : (content || p.orig || ''));
      if (!entry){
        entry = { src: rawSpeaker, count: 0, sample: lineSample || compactSample(content || rawSpeaker) };
        speakerMap.set(rawSpeaker, entry);
      } else if (!p.isName && lineSample && entry.sample === compactSample(rawSpeaker)){
        entry.sample = lineSample;
      }
      entry.count++;
    }

    // 2) 高频片假名：仅扫描非 isName 行的 p.content
    if (p.isName || !content) continue;
    const hits = content.match(KATAKANA_RE);
    if (!hits) continue;
    const lineSample = compactSample(content);
    for (const word of hits){
      if (PURE_PUNCT_KATA_RE.test(word)) continue;
      if (hasOwn(existingNames, word) || hasOwn(existingTerms, word)) continue;
      let entry = termMap.get(word);
      if (!entry){
        entry = { src: word, count: 0, sample: lineSample };
        termMap.set(word, entry);
      }
      entry.count++;
    }
  }

  const speakers = Array.from(speakerMap.values()).sort(
    (a, b) => b.count - a.count || a.src.localeCompare(b.src, 'ja')
  );

  const terms = Array.from(termMap.values())
    .filter(item => item.count >= minCount)
    .sort((a, b) => b.count - a.count || b.src.length - a.src.length || a.src.localeCompare(b.src, 'ja'))
    .slice(0, maxTerms);

  return { speakers, terms };
}

const PRONOUN_PATTERNS = [
  { label: '俺', re: /(?:^|[^\u4E00-\u9FFF])(俺)(?=[^\u4E00-\u9FFF]|$)/g },
  { label: '僕', re: /(?:^|[^\u4E00-\u9FFF])(僕)(?=[^\u4E00-\u9FFF]|$)/g },
  { label: '私', re: /(?:^|[^\u4E00-\u9FFF])(私)(?=[^\u4E00-\u9FFF]|$)/g },
  { label: 'わたし', re: /わたし/g },
  { label: 'あたし', re: /あたし/g },
  { label: 'わたくし', re: /わたくし/g },
  { label: 'オレ', re: /オレ/g },
  { label: 'ボク', re: /ボク/g },
  { label: 'ウチ', re: /ウチ/g },
];
const POLITE_END_RE = /(?:です|ます|ました|ません|でしょう|ございます)[。！？!?…」』\s]*$/;

/**
 * 离线零 API 提取各角色的第一人称自称习惯与句末敬体/常体分布（只读线索，防 私立/私服 复合词误判）。
 * @param {Array} paras
 * @returns {Record<string, { total:number, topPronoun:string, pronounCount:number, register:string, politeRatio:number, sample:string }>}
 */
export function extractSpeakerHabits(paras){
  const list = Array.isArray(paras) ? paras : [];
  const stats = new Map();
  for (const p of list){
    if (!p || p.isName) continue;
    const sp = String(p.name || '').trim();
    const content = String(p.content || '').trim();
    if (!sp || !content) continue;
    let rec = stats.get(sp);
    if (!rec){
      rec = { total: 0, polite: 0, pronouns: new Map(), sample: '' };
      stats.set(sp, rec);
    }
    rec.total += 1;
    if (POLITE_END_RE.test(content)) rec.polite += 1;
    for (const pat of PRONOUN_PATTERNS){
      pat.re.lastIndex = 0;
      const hits = content.match(pat.re);
      if (hits && hits.length){
        rec.pronouns.set(pat.label, (rec.pronouns.get(pat.label) || 0) + hits.length);
        if (!rec.sample) rec.sample = compactSample(content, 48);
      }
    }
  }
  const out = {};
  for (const [sp, rec] of stats){
    const sortedPronouns = [...rec.pronouns.entries()].sort((a, b) => b[1] - a[1]);
    const topPronoun = sortedPronouns[0]?.[0] || '';
    const pronounCount = sortedPronouns[0]?.[1] || 0;
    const politeRatio = rec.total ? Math.round((rec.polite / rec.total) * 100) : 0;
    const register = politeRatio >= 60 ? '偏敬体' : politeRatio <= 20 ? '偏常体' : '敬常混合';
    out[sp] = {
      total: rec.total,
      topPronoun,
      pronounCount,
      register,
      politeRatio,
      sample: rec.sample,
    };
  }
  return out;
}
