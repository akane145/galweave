import { tokenizeInline } from './universal-parser.js';

// width.js — 显示宽度测算（全角等效宽度）—— 纯逻辑，不依赖 DOM。
//
// 为什么需要它：字节计（bytes.js）回答"这行占多少字节"，但**不能回答"这一行放不放得下"**。
// 同一个 120 字节，换成 60 个半角数字、40 个汉字、或 30 个汉字加几个标点，
// 在游戏对话框里的观感完全不同。引擎按**字形宽度**排版，不按字节。
//
// 口径选择：**全角等效宽度**，不是像素。
//   全角（汉字/假名/全角标点）= 1，半角（ASCII/半角片假名）= 0.5。
//   单位就是"几个全角字位"，与字体无关。
//   ⚠️ 刻意**不做像素测算**：本项目允许用户换字体（fonts.js / fontloader.js），
//   像素宽度随字体变化，既不可测也不稳定；而"能放几个全角字"是引擎侧的事实。
//
// 不硬编码任何具体引擎的规格（master 已定不做引擎预设）：上限一律用户可配。

/* ---------------- 字符宽度 ---------------- */

/** 零宽：组合符号、零宽连接符、变体选择符、控制字符 —— 不占字位 */
function isZeroWidth(c){
  return (c >= 0x0300 && c <= 0x036F)      // 组合附加符号
    || (c >= 0x200B && c <= 0x200F)        // ZWSP / ZWNJ / ZWJ / LRM / RLM
    || (c >= 0x2028 && c <= 0x202E)        // 行/段分隔符、双向控制
    || (c >= 0x2060 && c <= 0x2064)        // word joiner 等
    || (c >= 0xFE00 && c <= 0xFE0F)        // 变体选择符
    || c === 0xFEFF                        // BOM / 零宽不换行空格
    || (c >= 0xE0100 && c <= 0xE01EF)      // 变体选择符补充
    || c < 0x20                            // C0 控制字符
    || (c >= 0x7F && c <= 0x9F);           // DEL 与 C1 控制字符
}

/** 全角（占 1 个字位） */
function isFullWidth(c){
  return (c >= 0x1100 && c <= 0x115F)      // 谚文初声
    || (c >= 0x2E80 && c <= 0x303E)        // CJK 部首 / 康熙部首 / CJK 符号
    || (c >= 0x3041 && c <= 0x33FF)        // 平假名 / 片假名 / 注音 / 谚文兼容 / CJK 兼容
    || (c >= 0x3400 && c <= 0x4DBF)        // CJK 扩展 A
    || (c >= 0x4E00 && c <= 0x9FFF)        // CJK 统一表意
    || (c >= 0xA000 && c <= 0xA4CF)        // 彝文
    || (c >= 0xAC00 && c <= 0xD7A3)        // 谚文音节
    || (c >= 0xF900 && c <= 0xFAFF)        // CJK 兼容表意
    || (c >= 0xFE10 && c <= 0xFE19)        // 竖排形式
    || (c >= 0xFE30 && c <= 0xFE6F)        // CJK 兼容形式 / 小写变体
    || (c >= 0xFF01 && c <= 0xFF60)        // 全角 ASCII 与全角标点（，。！？：；「」等）
    || (c >= 0xFFE0 && c <= 0xFFE6)        // 全角货币/符号
    || (c >= 0x1F300 && c <= 0x1F64F)      // 绘文字
    || (c >= 0x1F900 && c <= 0x1F9FF)
    || (c >= 0x20000 && c <= 0x3FFFD);     // CJK 扩展 B 及以后
}

/**
 * 单字符占几个全角字位：0（零宽）/ 0.5（半角）/ 1（全角）。
 *
 * 半角片假名（ｱｲｳ，U+FF61–U+FF9F）与半角谚文（U+FFA0–U+FFDC）按 0.5 ——
 * 它们在引擎里确实只占半个字位，这也是翻译时常见的"用半角省空间"手段。
 */
export function charWidth(ch){
  const s = typeof ch === 'string' ? ch : String(ch == null ? '' : ch);
  if (!s) return 0;
  const c = s.codePointAt(0);
  if (isZeroWidth(c)) return 0;
  if (isFullWidth(c)) return 1;
  return 0.5;
}

/**
 * 先 tokenize 再按显式换行分段（独立换行 token 及普通文本中的真实 \r?\n）。
 * 受保护的非换行控制符（如 `%fName[n]More;`、`[np]`、`%p10;`）作为原子零宽单元保留，绝不被拆断。
 * @returns {Array<{units:Array<{text:string, width:number, start:number, end:number, protected:boolean}>, width:number}>}
 */
function splitVisualParagraphs(str, profile){
  const s = typeof str === 'string' ? str : String(str == null ? '' : str);
  if (!s) return [];
  const paragraphs = [{ units: [], width: 0 }];
  let cur = paragraphs[0];
  for (const tok of tokenizeInline(s, profile)){
    if (tok.protected){
      if (tok.role === 'line-break'){
        cur = { units: [], width: 0 };
        paragraphs.push(cur);
      } else {
        cur.units.push({ text: tok.value, width: 0, start: tok.start, end: tok.end, protected: true });
      }
      continue;
    }
    const raw = tok.value;
    let pos = 0;
    while (pos < raw.length){
      if (raw[pos] === '\r' && raw[pos + 1] === '\n'){
        cur = { units: [], width: 0 };
        paragraphs.push(cur);
        pos += 2;
        continue;
      }
      if (raw[pos] === '\n' || raw[pos] === '\r'){
        cur = { units: [], width: 0 };
        paragraphs.push(cur);
        pos += 1;
        continue;
      }
      const cp = raw.codePointAt(pos);
      const ch = String.fromCodePoint(cp);
      const cw = charWidth(ch);
      const absStart = tok.start + pos;
      const absEnd = absStart + ch.length;
      cur.units.push({ text: ch, width: cw, start: absStart, end: absEnd, protected: false });
      cur.width += cw;
      pos += ch.length;
    }
  }
  return paragraphs;
}

/**
 * 文本的显示宽度（全角等效字位数）。
 *
 * 与折行预览、断点建议共用同一套 tokenize + 显式换行分段口径：
 * 受保护控制符不计宽度，存在显式换行时取最长单行宽度。
 * @returns {number} 可为小数（例如 "AB" → 1.0）
 */
export function visualWidth(str, profile){
  const s = typeof str === 'string' ? str : String(str == null ? '' : str);
  if (!s) return 0;
  let maxW = 0;
  for (const para of splitVisualParagraphs(s, profile)){
    if (para.width > maxW) maxW = para.width;
  }
  return maxW;
}

/** 宽度显示：整数不留小数点，小数保留一位（28 / 28.5） */
export function formatWidth(w){
  const n = Number(w);
  if (!Number.isFinite(n)) return '0';
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/* ---------------- 阈值 ---------------- */

/** 上限可选范围：10（短对话框）– 200（宽一行）。 */
export const WIDTH_LIMIT_MIN = 10;
export const WIDTH_LIMIT_MAX = 200;
/**
 * 默认上限：30 个全角字位。
 *
 * 不硬编码引擎规格（master 已定不做引擎预设），这是**中性起点**：
 * 常见 galgame 对话框一行大致 25–40 个全角字，用户按自己的目标调整即可。
 * 与 byteLimit 同一套模式：0 = 未配置 = 指示器隐藏，不误报。
 */
export const WIDTH_LIMIT_DEFAULT = 30;

/** 归一化宽度上限。非数字/非正数 → 0（语义"未配置"）；合法值钳到范围内取整。 */
export function normalizeWidthLimit(v){
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(WIDTH_LIMIT_MAX, Math.max(WIDTH_LIMIT_MIN, Math.round(n)));
}

/**
 * 四段阈值。与 bytes.usageLevel 同构，保证两个指示器**同一套视觉语言**
 * （ok/mid/near/over 四态，CSS 侧共用 data-level 配色）。
 */
export function widthLevel(width, limit){
  if (!(limit > 0)) return 'ok';
  const r = width / limit;
  if (r > 1) return 'over';
  if (r >= 0.9) return 'near';
  if (r >= 0.7) return 'mid';
  return 'ok';
}

/** 指示器 title 文案：超出时给出差量，用户不用自己做减法 */
export function formatWidthTitle(width, limit){
  const over = width - limit;
  const w = formatWidth(width);
  return over > 0
    ? `${w} / ${limit} 全角字位 · 超出 ${formatWidth(over)} 个字位`
    : `${w} / ${limit} 全角字位`;
}

/* ---------------- 折行建议 ---------------- */

/**
 * 适合在其**之后**断行的标点（中文/日文习惯：标点跟着上一句走，不留行首）。
 * 破折号与省略号同理 —— 它们的后半截不该被推到下一行开头。
 */
const BREAK_AFTER = new Set('、。，．！？!?,;:：；）」』】》〉〕］｝·―—…‥〜～'.split(''));

/** 适合在其**之前**断行的字符（开括号类，它们不该挂在行尾）。 */
const BREAK_BEFORE = new Set('（(「『【《〈〔［｛'.split(''));

/**
 * 给一段超宽文本找**折行锚点**：在 limit 个字位处断开，返回 [前段, 后段]。
 * 未超宽返回 null（调用方据此不提示）。
 *
 * 断点优先取标点之后（保持语义完整）；若标点位置离上限太远（不足 60%），
 * 退回"正好超出的那个字之前" —— 宁可切在词中间，也不要为了找标点把前半行留得过短。
 *
 * @returns {{before:string, after:string, at:number}|null} at 为 UTF-16 下标
 */
export function suggestBreak(text, limit, profile){
  const s = typeof text === 'string' ? text : String(text == null ? '' : text);
  if (!s || !(limit > 0)) return null;
  const paragraphs = splitVisualParagraphs(s, profile);
  const overPara = paragraphs.find((p) => p.width > limit);
  if (!overPara) return null;

  const units = overPara.units;
  let w = 0;
  let cutIdx = -1;
  let punctIdx = -1;
  let punctWidth = 0;
  for (let u = 0; u < units.length; u++){
    const unit = units[u];
    if (!unit.protected && w + unit.width > limit){
      cutIdx = u;
      break;
    }
    w += unit.width;
    if (!unit.protected && BREAK_AFTER.has(unit.text)){
      punctIdx = u + 1;
      punctWidth = w;
    }
  }
  if (cutIdx < 0) cutIdx = units.length;

  // 标点断点要"够靠后"才采用（按实际已累计宽度占比 >= 60%）
  let idx = cutIdx;
  if (punctIdx > 0 && punctIdx <= cutIdx && punctWidth >= limit * 0.6) idx = punctIdx;

  // 避头尾（禁則処理）微调：仅在普通文本单元边界移动，绝不切入受保护控制符内部
  let guard = 0;
  while (idx > 1 && !units[idx - 1].protected && BREAK_BEFORE.has(units[idx - 1].text) && guard++ < 8){
    idx -= 1;
  }
  const beforePunctIdx = idx;
  guard = 0;
  while (idx < units.length && !units[idx].protected && BREAK_AFTER.has(units[idx].text) && guard++ < 8){
    idx += 1;
  }
  // 若右移越过标点导致前段超出字位上限，则回退至移动前断点（确保 visualWidth(before) <= limit）
  if (idx > beforePunctIdx){
    let checkW = 0;
    for (let u = 0; u < idx; u += 1) checkW += units[u].width;
    if (checkW > limit) idx = beforePunctIdx;
  }

  if (idx <= 0 || idx >= units.length) return null;
  const at = units[idx].start;
  if (at <= 0 || at >= s.length) return null;
  return { before: s.slice(0, at), after: s.slice(at), at };
}

/* ---------------- 折行预览 ---------------- */

/**
 * 按显式换行与全角等效宽度上限模拟游戏对话框折行。
 *
 * - 与 `visualWidth` / `suggestBreak` 共用 `splitVisualParagraphs`：
 *   先 tokenizeInline，再按独立换行 token（`<r>`、`[r]`、`[n]`、`\\n`、`\\\\n`）与普通文本真实换行分段；
 * - 受保护控制符（如 `%fName[n]More;`、`[np]`、`%p10;`）不计宽度且绝不被拆断。
 *
 * @param {string} text
 * @param {number} limit
 * @returns {Array<{text:string, width:number, over:boolean}>}
 */
export function wrapTextByWidth(text, limit, profile){
  const s = typeof text === 'string' ? text : String(text == null ? '' : text);
  if (!s) return [];
  const max = Number(limit);
  const hasLimit = Number.isFinite(max) && max > 0;
  const paragraphs = splitVisualParagraphs(s, profile);
  const lines = [];

  for (const para of paragraphs){
    if (!para.units.length){
      lines.push({ text: '', width: 0, over: false });
      continue;
    }
    let curText = '';
    let curWidth = 0;
    for (const unit of para.units){
      if (unit.protected){
        curText += unit.text;
        continue;
      }
      if (hasLimit && curWidth > 0 && curWidth + unit.width > max){
        lines.push({ text: curText, width: curWidth, over: curWidth > max });
        curText = '';
        curWidth = 0;
      }
      curText += unit.text;
      curWidth += unit.width;
    }
    lines.push({ text: curText, width: curWidth, over: hasLimit && curWidth > max });
  }
  return lines;
}
