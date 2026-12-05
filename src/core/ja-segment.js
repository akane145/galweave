import { deinflect } from './deinflect.js';

const japaneseSegmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('ja', { granularity: 'word' })
  : null;

const HARD_PARTICLE_RE = /^(?:は|が|を|に|へ|と|の|も|や|よ|ね|か|わ|ぞ|ぜ|さ|し|から|まで|より|けど|けれど|のに|ので|ながら|だけ|しか|ばかり|くらい|ほど|って|なら|ん|んだ|んです|なの|だ|です|でしょう)$/u;
const HIRAGANA_ONLY_RE = /^[\p{Script=Hiragana}ー]+$/u;
const KATAKANA_ONLY_RE = /^[\p{Script=Katakana}ー]+$/u;
const KANJI_SINGLE_RE = /^\p{Script=Han}$/u;
const AUX_HIRAGANA_RE = /^(?:られ|ら|れ|させ|さ|せ|なか|ない|なく|なけれ|まし|ます|ませ|た|だ|て|で|ちゃ|じゃ|たい|たく|たかっ|よう|う|ぬ|ず|てる|でる|てい|でい|てお|でお|てし|でし|そう|すぎ|る|っ|い|か|かっ|く|けれ|べ|せ|れ|け|げ|め|ね|び|み|り|ち|し|き|ぎ|ん)+$/u;

function isHardStop(segments, idx) {
  const seg = segments[idx];
  if (!seg || !HARD_PARTICLE_RE.test(seg.segment)) return false;
  // 使役助动词「させ」常被拆成「さ」+「せ」，紧跟「せ」时不应视作终助词「さ」断开
  if (seg.segment === 'さ' && segments[idx + 1]?.segment?.startsWith('せ')) return false;
  return true;
}

function hasDeinflection(word) {
  if (!word || word.length < 2) return false;
  return deinflect(word, { foldKatakana: false, maxCandidates: 12 }).length > 0;
}

function expandConjugatedSpan(segments, hitIndex, offset) {
  const hit = segments[hitIndex];
  if (!hit || !hit.isWordLike || !/[\p{L}\p{N}]/u.test(hit.segment)) return '';
  if (isHardStop(segments, hitIndex)) return hit.segment;

  const hitIsHiragana = HIRAGANA_ONLY_RE.test(hit.segment);
  if (KATAKANA_ONLY_RE.test(hit.segment)) return hit.segment;

  // 确定词干起始下标：仅当命中纯平假名活用尾时向左回溯找词干
  let startIdx = hitIndex;
  if (hitIsHiragana && (AUX_HIRAGANA_RE.test(hit.segment) || hit.segment.startsWith('た') || hit.segment.startsWith('て') || hit.segment.startsWith('で'))) {
    while (startIdx > 0) {
      const prev = segments[startIdx - 1];
      const cur = segments[startIdx];
      if (!prev.isWordLike || prev.index + prev.segment.length !== cur.index) break;
      if (isHardStop(segments, startIdx - 1)) break;
      // 避免把「新幹線 + で」「学校 + で」误并
      if (cur.segment === 'で' && !HIRAGANA_ONLY_RE.test(prev.segment) && !hasDeinflection(prev.segment + cur.segment)) {
        break;
      }
      startIdx -= 1;
      if (!HIRAGANA_ONLY_RE.test(prev.segment)) {
        if (KANJI_SINGLE_RE.test(prev.segment) && startIdx > 0) {
          const prevPrev = segments[startIdx - 1];
          if (prevPrev.isWordLike && prevPrev.index + prevPrev.segment.length === prev.index && KANJI_SINGLE_RE.test(prevPrev.segment)) {
            startIdx -= 1;
          }
        }
        break;
      }
    }
  } else if (KANJI_SINGLE_RE.test(hit.segment) && hitIndex > 0) {
    const prev = segments[hitIndex - 1];
    const next = segments[hitIndex + 1];
    if (prev.isWordLike && prev.index + prev.segment.length === hit.index && KANJI_SINGLE_RE.test(prev.segment)
      && next?.isWordLike && HIRAGANA_ONLY_RE.test(next.segment) && !isHardStop(segments, hitIndex + 1)) {
      startIdx = hitIndex - 1;
    }
  }

  // 从词干起点重新向右吞并复合单汉字前缀与平假名活用尾
  let stemEndIdx = startIdx;
  if (KANJI_SINGLE_RE.test(segments[startIdx].segment) && startIdx + 2 < segments.length) {
    const second = segments[startIdx + 1];
    const third = segments[startIdx + 2];
    if (second.isWordLike && KANJI_SINGLE_RE.test(second.segment)
      && segments[startIdx].index + segments[startIdx].segment.length === second.index
      && third.isWordLike && HIRAGANA_ONLY_RE.test(third.segment) && !isHardStop(segments, startIdx + 2)
      && second.index + second.segment.length === third.index) {
      stemEndIdx = startIdx + 1;
    }
  }

  let running = segments.slice(startIdx, stemEndIdx + 1).map((s) => s.segment).join('');
  let bestEndOffset = segments[stemEndIdx].index + segments[stemEndIdx].segment.length;
  let hasVerbShape = false;

  for (let i = stemEndIdx + 1; i < segments.length && i <= stemEndIdx + 8; i++) {
    const seg = segments[i];
    const prev = segments[i - 1];
    if (!seg.isWordLike || prev.index + prev.segment.length !== seg.index) break;
    if (!HIRAGANA_ONLY_RE.test(seg.segment)) break;
    if (isHardStop(segments, i)) break;

    let extendedFull = false;
    for (let cut = seg.segment.length; cut >= 1; cut--) {
      const piece = seg.segment.slice(0, cut);
      if (HARD_PARTICLE_RE.test(piece)) continue;
      const candidate = running + piece;
      if (hasDeinflection(candidate)) {
        running = candidate;
        bestEndOffset = seg.index + cut;
        hasVerbShape = true;
        extendedFull = cut === seg.segment.length;
        break;
      }
    }
    if (!extendedFull) {
      if (AUX_HIRAGANA_RE.test(seg.segment) && i + 1 < segments.length) {
        running += seg.segment;
        continue;
      }
      break;
    }
  }

  const startOffset = segments[startIdx].index;
  if (hasVerbShape && offset >= startOffset && offset < bestEndOffset) {
    return segments[0].input
      ? segments[0].input.slice(startOffset, bestEndOffset)
      : running;
  }
  return hit.segment;
}

// Offsets are UTF-16 code units, matching browser text node offsets.
export function extractWordAtOffset(text, offset, { segmenter = japaneseSegmenter } = {}) {
  if (typeof text !== 'string' || !Number.isInteger(offset) || offset < 0 || offset >= text.length) return '';
  if (segmenter) {
    const segments = [...segmenter.segment(text)];
    const hitIndex = segments.findIndex((s) => offset >= s.index && offset < s.index + s.segment.length);
    if (hitIndex < 0) return '';
    return expandConjugatedSpan(segments, hitIndex, offset);
  }
  for (const match of text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)) {
    if (offset >= match.index && offset < match.index + match[0].length) return match[0];
  }
  return '';
}
