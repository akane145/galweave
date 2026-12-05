import { controlMisses } from './qa.js';
import { splitPhysicalLines } from './universal-parser.js';

const HEADER_START = /^translate[ \t]+(\w+)[ \t]+(\w+):/;
const HEADER = /^translate[ \t]+(\w+)[ \t]+(\w+):[ \t]*(?:#.*)?$/;
const DIALOGUE = /^((?:[a-z_]\w*(?:\.[a-z_]\w*)*(?:[ \t]+(?:-?\w+|@))*[ \t]+)?)"((?:\\.|[^"\\])*)"[ \t]*(?:#.*)?$/i;
const NON_DIALOGUE = /^(?:voice[ \t]+"(?:\\.|[^"\\])*"|nvl[ \t]+(?:clear|show|hide)|pass)[ \t]*(?:#.*)?$/;
const RESERVED_STATEMENT = /^(?:call|jump|play|queue|stop|show|hide|scene|window|with|pause|voice|nvl|pass|return|python)\b/;
const TOKEN_PROFILE = 'renpy';

export function detectRenpyScript(text, fileName) {
  return /\.rpy$/i.test(fileName || '') && /^\uFEFF?translate[ \t]+\w+[ \t]+\w+:/m.test(text);
}

function decodeLiteral(text, strings) {
  if (!strings) {
    // Dialogue uses Ren'Py string escapes and collapses unescaped runs of spaces.
    const escapes = { n: '\n', '{': '{{', '[': '[[', '%': '%%' };
    return text.replace(/ +/g, ' ').replace(/\\(u[\da-fA-F]{1,4}|.)/g, (_, code) =>
      code.length > 1 ? String.fromCharCode(Number.parseInt(code.slice(1), 16)) : (escapes[code] ?? code));
  }
  // old/new use Python literals and retain all spaces.
  const escapes = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', '"': '"', "'": "'", '\\': '\\' };
  let unsupported = false;
  const decoded = text.replace(/\\(x[\da-fA-F]{2}|u[\da-fA-F]{4}|U[\da-fA-F]{8}|[0-7]{1,3}|.)/g, (match, code) => {
    if (/^[xuU]/.test(code)) {
      const point = Number.parseInt(code.slice(1), 16);
      if (point <= 0x10FFFF) return String.fromCodePoint(point);
      unsupported = true;
    }
    if (code === 'N') unsupported = true;
    if (/^[0-7]/.test(code)) return String.fromCharCode(Number.parseInt(code, 8));
    return escapes[code] ?? match;
  });
  return unsupported ? null : decoded;
}

function encodeLiteral(text, strings) {
  return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/[\x00-\x09\x0b-\x1f]/g, ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'))
    .replace(/ {2,}/g, spaces => strings ? spaces : ' ' + '\\ '.repeat(spaces.length - 1));
}

function stringId(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return 'strings:' + (hash >>> 0).toString(16).padStart(8, '0');
}

function matchLiteral(text, offset, strings, line) {
  const match = DIALOGUE.exec(text);
  if (!match) return null;
  const value = decodeLiteral(match[2], strings);
  if (value === null) return null;
  const start = offset + match[1].length + 1;
  return {
    shape: match[1].trim().split(/\s+/).join(' '),
    text: value,
    start,
    end: start + match[2].length,
    line,
  };
}

// Consume complete quoted literals and comments before recognizing multiline delimiters.
function scanTripleQuote(line, previous) {
  const tokens = /#.*|"""|'''|\x60{3}|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60/g;
  let pos = 0;
  let quote = previous;
  let found = !!quote;
  while (pos < line.length) {
    if (quote) {
      const closing = /\\.|"""|'''|\x60{3}/g;
      closing.lastIndex = pos;
      let end;
      do {
        end = closing.exec(line);
      } while (end && end[0] !== quote);
      if (!end) break;
      pos = closing.lastIndex;
      quote = '';
    } else {
      tokens.lastIndex = pos;
      const token = tokens.exec(line);
      if (!token) break;
      pos = tokens.lastIndex;
      if (token[0] === '"""' || token[0] === "'''" || token[0] === '\x60\x60\x60') {
        quote = token[0];
        found = true;
      }
    }
  }
  return { quote, found };
}

function parseBlock(block, paras, issues) {
  const strings = block.id === 'strings';
  const sources = [];
  const targets = [];
  let indent = '';
  const reasons = new Set();
  if (!block.validHeader) reasons.add('无法识别翻译块标题');
  for (const line of block.lines) {
    const body = line.content.trimStart();
    if (line.triple) {
      reasons.add('三引号字面量');
      continue;
    }
    if (!body) continue;
    const leading = line.content.length - body.length;
    const offset = line.offset + leading;
    const comment = body.startsWith('#');
    const code = comment ? body.slice(1).trimStart() : body;
    if (!code || (comment && strings)) continue;
    const lineIndent = line.content.slice(0, leading);
    if (!comment) {
      indent ||= lineIndent;
      if (indent !== lineIndent) reasons.add('台词缩进不一致');
    }
    if (!strings && NON_DIALOGUE.test(code)) continue;
    const literal = RESERVED_STATEMENT.test(code) ? null
      : matchLiteral(code, offset + body.length - code.length, strings, line.number);
    if (comment && !literal) {
      if (/^(?:[\w.]+[ \t]+)*["']/.test(code)) reasons.add('无法识别原文语句');
      continue;
    }
    if (!literal) {
      reasons.add('无法识别译文语句');
      continue;
    }

    indent ||= lineIndent;
    if (indent !== lineIndent) reasons.add('台词缩进不一致');
    const source = strings ? literal.shape === 'old' : comment;
    if (strings && (literal.shape !== (source ? 'old' : 'new') || source !== (sources.length === targets.length))) {
      reasons.add('old 与 new 未交替出现');
    }
    if (source) {
      sources.push(literal);
    } else {
      targets.push(literal);
    }
  }
  if (sources.length !== targets.length || sources.some((source, i) =>
    source.start > targets[i].start || targets[i].shape !== (strings ? 'new' : source.shape))) {
    reasons.add('原文与译文未配对');
  }
  if (!indent) reasons.add('翻译块缺少语句');
  const readOnly = reasons.size > 0;
  if (readOnly) issues.push({ id: block.id, line: block.line, reasons: [...reasons] });
  for (const [i, source] of sources.entries()) {
    const candidate = targets[i];
    const target = candidate?.start > source.start && candidate.shape === (strings ? 'new' : source.shape) ? candidate : null;
    const id = strings ? stringId(source.text) : block.id;
    const name = strings ? '' : source.shape.split(' ')[0];
    const translation = target?.text ?? '';
    paras.push({
      id,
      orig: JSON.stringify([block.lang, id, source.shape, source.text]),
      prefix: '',
      segs: [id, ''],
      name,
      nameTr: name,
      hasNameSlot: false,
      isName: false,
      brackets: false,
      content: source.text,
      sourceLine: source.line,
      translation,
      done: !!translation.trim() && translation !== source.text,
      tokenProfile: TOKEN_PROFILE,
      mirrorPlaceholder: true,
      readOnly,
      renpyString: strings,
      renpySpan: !readOnly && target ? { start: target.start, end: target.end } : null,
    });
  }
}

export function parseRenpyScript(rawText) {
  const text = String(rawText ?? '');
  const paras = [];
  const issues = [];
  let block = null;
  let offset = 0;
  let quote = '';
  let hasBlocks = false;
  for (const line of splitPhysicalLines(text)) {
    const content = line.number === 1 ? line.content.replace(/^\uFEFF/, '') : line.content;
    const scan = scanTripleQuote(content, quote);
    if (!quote && content && /^[^ \t#]/.test(content)) {
      if (block) parseBlock(block, paras, issues);
      const header = HEADER_START.exec(content);
      block = header ? {
        lang: header[1], id: header[2], line: line.number, validHeader: HEADER.test(content), lines: [],
      } : null;
      if (block) hasBlocks = true;
    } else if (block && (quote || /^[ \t]/.test(content))) {
      block.lines.push({ content, offset, triple: scan.found, number: line.number });
    }
    quote = scan.quote;
    offset += line.raw.length;
  }
  if (block) parseBlock(block, paras, issues);
  if (!hasBlocks) return null;
  return {
    paras,
    codecMeta: { kind: 'renpy', issues },
    tokenProfile: TOKEN_PROFILE,
    nl: text.includes('\r\n') ? '\r\n' : '\n',
    trailingBlank: /[\r\n]$/.test(text),
    writebackDisabled: issues.length > 0,
  };
}

export function renpyTargetValue(row, translation = row.translation) {
  const value = String(translation ?? '');
  return !row.renpyString && !value.trim() ? row.content : value;
}

export function serializeRenpyScript(rawText, paras, codecMeta, { exportCopy = false } = {}) {
  const original = parseRenpyScript(rawText);
  if (codecMeta?.kind !== 'renpy' || !original || original.paras.length !== paras.length) {
    throw new Error('Ren’Py 台本结构已变更，无法生成原格式文件');
  }
  if (original.writebackDisabled && !exportCopy) {
    throw new Error('Ren’Py 台本包含无法安全定位的块，已锁定原地写回');
  }

  const chunks = [];
  const expected = [];
  let cursor = 0;
  original.paras.forEach((row, index) => {
    const edited = paras[index];
    if (row.id !== edited?.id || row.orig !== edited.orig || row.content !== edited.content) {
      throw new Error('Ren’Py 台本行标识或原文不一致');
    }
    const value = String(edited.translation ?? '');
    if (!row.renpySpan) {
      if (value !== row.translation) throw new Error('Ren’Py 只读块的译文已变更');
      expected.push(row.translation);
      return;
    }

    const target = renpyTargetValue(row, value);
    expected.push(target);
    if (target === row.translation) return;
    const missing = controlMisses({ ...row, translation: target }, { onlyHard: true })
      .filter(issue => issue.role === 'command');
    if (missing.length) throw new Error('Ren’Py 译文缺少控制符：' + missing.map(issue => issue.ch).join('、'));
    const { start, end } = row.renpySpan;
    chunks.push(rawText.slice(cursor, start), encodeLiteral(target, row.renpyString));
    cursor = end;
  });
  chunks.push(rawText.slice(cursor));
  const output = chunks.join('');
  const check = parseRenpyScript(output);
  if (!check || JSON.stringify(check.codecMeta.issues) !== JSON.stringify(original.codecMeta.issues)
    || check.paras.length !== paras.length || check.paras.some((row, i) =>
      row.id !== paras[i].id || row.orig !== paras[i].orig || row.translation !== expected[i])) {
    throw new Error('Ren’Py 台本重解析校验失败');
  }
  return output;
}
