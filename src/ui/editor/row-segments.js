// src/ui/editor/row-segments.js — 原文行无损内联分段（纯逻辑，零 DOM 依赖，可 node --test 单测）
//
// 把单行原文同时按：
//   1. 搜索命中范围（mark，最高优先级）
//   2. 受保护的引擎控制符（token，来自 universal-parser.tokenizeInline，可点击插入译文）
//   3. 术语表词条命中（term，来自 parsers.scanTerms，可点击插入约定译名）
// 切分为互不重叠、字符 100% 无损覆盖的渲染片段数组。

import { tokenizeInline } from '../../core/universal-parser.js';
import { scanTerms } from '../../core/parsers.js';

/** 格式化控制符的芯片显示标签（保留可辨识性但视觉克制） */
export function formatTokenLabel(raw) {
  if (raw === '\\n') return '↵';
  return raw;
}

/**
 * 构建单行原文的内联渲染片段列表。
 *
 * @param {number} rowIndex 行号（用于筛选属于本行的搜索 matches）
 * @param {string} content 原文正文
 * @param {Array<{i:number, col:string, from:number, to:number}>} [matches] 搜索命中列表
 * @param {Record<string, string>} [terms] 术语表词条映射
 * @returns {Array<{type:'text'|'token'|'term'|'mark', text:string, role?:string, label?:string, dst?:string}>}
 */
export function buildRowSegments(rowIndex, content, matches = [], terms = {}, profile) {
  const src = String(content ?? '');
  if (!src) return [];

  const spans = [];

  const marks = [];
  if (Array.isArray(matches) && matches.length) {
    for (const m of matches) {
      if (m && m.i === rowIndex && m.col === 'orig' && m.to > m.from) {
        marks.push({
          from: Math.max(0, m.from),
          to: Math.min(src.length, m.to),
        });
      }
    }
  }

  // 1) 引擎控制符（来自 tokenizeInline）：始终原子保留，优先级最高（3），搜索命中叠加到 matched 标记上
  const tokenSpans = [];
  const tokens = tokenizeInline(src, profile);
  let cursor = 0;
  for (const tok of tokens) {
    const val = String(tok?.value ?? '');
    const start = cursor;
    const end = start + val.length;
    cursor = end;
    if (tok?.protected && end > start) {
      const matched = marks.some((m) => m.from < end && m.to > start);
      const span = {
        from: start,
        to: end,
        type: 'token',
        role: tok.role || 'control',
        label: formatTokenLabel(val),
        matched,
        priority: 3,
      };
      tokenSpans.push(span);
      spans.push(span);
    }
  }

  // 2) 搜索命中（原文列）：避让原子控制符后保留剩余区间，优先级 2（高于普通术语）
  for (const m of marks) {
    let pieces = [{ from: m.from, to: m.to }];
    for (const tk of tokenSpans) {
      const nextPieces = [];
      for (const p of pieces) {
        if (p.to <= tk.from || p.from >= tk.to) {
          nextPieces.push(p);
        } else {
          if (p.from < tk.from) nextPieces.push({ from: p.from, to: tk.from });
          if (p.to > tk.to) nextPieces.push({ from: tk.to, to: p.to });
        }
      }
      pieces = nextPieces;
    }
    for (const p of pieces) {
      if (p.to > p.from) {
        spans.push({ from: p.from, to: p.to, type: 'mark', priority: 2 });
      }
    }
  }

  // 3) 术语表命中，优先级 1
  if (terms && typeof terms === 'object' && Object.keys(terms).length > 0) {
    for (const hit of scanTerms(src, terms)) {
      if (hit && hit.to > hit.from) {
        spans.push({
          from: hit.from,
          to: hit.to,
          type: 'term',
          dst: hit.dst || '',
          priority: 1,
        });
      }
    }
  }

  if (!spans.length) {
    return [{ type: 'text', text: src }];
  }

  // 按优先级降序、起点升序、长度降序挑选互不重叠区间
  spans.sort((a, b) => b.priority - a.priority || a.from - b.from || (b.to - b.from) - (a.to - a.from));
  const accepted = [];
  for (const s of spans) {
    if (s.to <= s.from) continue;
    let overlaps = false;
    for (const a of accepted) {
      if (s.from < a.to && s.to > a.from) {
        overlaps = true;
        break;
      }
    }
    if (!overlaps) accepted.push(s);
  }
  accepted.sort((a, b) => a.from - b.from);

  const out = [];
  let pos = 0;
  let lastTermTone = -1;
  for (const s of accepted) {
    if (s.from > pos) {
      out.push({ type: 'text', text: src.slice(pos, s.from) });
      lastTermTone = -1;
    }
    const text = src.slice(s.from, s.to);
    if (s.type === 'token') {
      out.push({ type: 'token', text, role: s.role, label: s.label, ...(s.matched ? { matched: true } : {}) });
      lastTermTone = -1;
    } else if (s.type === 'term') {
      const tone = lastTermTone >= 0 ? (lastTermTone + 1) % 3 : 0;
      lastTermTone = tone;
      out.push({ type: 'term', text, dst: s.dst, tone });
    } else {
      out.push({ type: 'mark', text });
      lastTermTone = -1;
    }
    pos = s.to;
  }
  if (pos < src.length) {
    out.push({ type: 'text', text: src.slice(pos) });
  }
  return out;
}

/**
 * 按文档中出现的全部说话人（原文名与译名）计算统一的人名列宽度（px）。
 * 纯逻辑，零 DOM 依赖，确保长角色名尽可能完整展开且全篇对话与旁白左边界对齐。
 */
export function computeSpeakerColWidth(paras, { minPx = 108, maxPx = 260, charPx = 15, padPx = 18 } = {}) {
  if (!Array.isArray(paras) || !paras.length) return minPx;
  let maxUnits = 0;
  for (const p of paras) {
    if (!p || p.isName) continue;
    for (const raw of [p.name, p.nameTr]) {
      const s = typeof raw === 'string' ? raw.trim() : '';
      if (!s) continue;
      let units = 0;
      for (const ch of s) {
        const code = ch.codePointAt(0) || 0;
        const narrow = code <= 0x007f || (code >= 0xff61 && code <= 0xff9f);
        units += narrow ? 0.62 : 1.02;
      }
      if (units > maxUnits) maxUnits = units;
    }
  }
  if (maxUnits <= 0) return minPx;
  const px = Math.ceil(maxUnits * charPx) + padPx;
  return Math.max(minPx, Math.min(maxPx, px));
}

const QUICK_LOOKUP_PUNCT_ONLY_RE = /^[\s「」『』（）()【】《》、。！？…・.,!?:;"'~～\-—]+$/;

/**
 * 清洗划词选区：1-24 字、单行、非纯标点才触发即查浮卡，否则返回空串。
 */
export function extractQuickLookupWord(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s.length > 24 || /[\r\n]/.test(s)) return '';
  if (QUICK_LOOKUP_PUNCT_ONLY_RE.test(s)) return '';
  return s;
}

/**
 * 限制查词悬浮窗宽高与坐标在视口安全边距内（纯函数，可单测）。
 */
export function clampFloatingRect(rect, viewport, limits = {}) {
  const vw = Math.max(0, Number(viewport?.width) || 0);
  const vh = Math.max(0, Number(viewport?.height) || 0);
  const edge = Number.isFinite(limits.edge) ? limits.edge : 8;
  const minW = Number.isFinite(limits.minW) ? limits.minW : 280;
  const minH = Number.isFinite(limits.minH) ? limits.minH : 200;
  const maxW = Math.max(0, vw - 2 * edge);
  const maxH = Math.max(0, vh - 2 * edge);
  const w = maxW < minW ? maxW : Math.max(minW, Math.min(Number(rect?.w) || minW, maxW));
  const h = maxH < minH ? maxH : Math.max(minH, Math.min(Number(rect?.h) || minH, maxH));
  const x = Math.max(edge, Math.min(Number(rect?.x) || edge, Math.max(edge, vw - w - edge)));
  const y = Math.max(edge, Math.min(Number(rect?.y) || edge, Math.max(edge, vh - h - edge)));
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}
