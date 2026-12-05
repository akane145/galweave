// src/core/json-script.js — 社区 JSON 台本（VNTextPatch / GalTransl 等）纯逻辑编解码器（零 DOM）
//
// 安全原则（REV-H01 M1-03）：
// 1. 仅 `type === 'galweave-record-pack'` 属于跨设备记录包；其余 JSON 仅在命中明确台本 schema 时才载入。
// 2. 显式双语 JSON（独立原文键 + 译文键）支持原地无损写回，保留缩进与全部未知扩展字段（idx/voice/ruby 等）。
// 3. 单语 JSON（源译共用 message/text 键）默认锁定原地写回（writebackDisabled: true），仅允许导出译文副本，防止覆写冲掉日文原文。

const CONTAINER_KEYS = ['entries', 'lines', 'data', 'messages', 'script'];

const BILINGUAL_PAIRS = [
  ['ori', 'message'],
  ['original', 'translation'],
  ['src', 'dst'],
  ['jp', 'cn'],
  ['source', 'target'],
  ['orig', 'trans'],
];

const MONOLINGUAL_TEXT_KEYS = ['message', 'text'];
const SPEAKER_SRC_KEYS = ['name', 'speaker', 'character'];
const SPEAKER_TR_KEYS = ['name_cn', 'nameTr', 'speaker_cn', 'name_zh'];

function hasDialogueQuotes(s) {
  const t = String(s || '').trim();
  return t.length >= 2 && t.startsWith('「') && t.endsWith('」');
}

function detectIndent(rawText) {
  const lines = String(rawText || '').split(/\r?\n/);
  for (const line of lines) {
    const m = /^([ \t]+)"[^"]+"/.exec(line);
    if (m) return m[1];
  }
  return '  ';
}

function tryParseJson(rawText) {
  if (typeof rawText !== 'string') return null;
  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  if (!trimmed || (trimmed[0] !== '[' && trimmed[0] !== '{')) return null;
  try {
    return JSON.parse(trimmed);
  } catch (e) {
    return null;
  }
}

/** 严格判断文本是否为 Galweave 跨设备记录包 */
export function isRecordPackJson(rawText) {
  const parsed = tryParseJson(rawText);
  return !!(parsed && !Array.isArray(parsed) && typeof parsed === 'object' && parsed.type === 'galweave-record-pack');
}

function extractArrayContainer(parsed) {
  if (Array.isArray(parsed)) return { containerKey: '', list: parsed };
  if (parsed && typeof parsed === 'object') {
    if (parsed.type === 'galweave-record-pack') return null;
    for (const k of CONTAINER_KEYS) {
      if (Array.isArray(parsed[k])) return { containerKey: k, list: parsed[k] };
    }
  }
  return null;
}

function pickFirstStringKey(items, keys) {
  for (const k of keys) {
    if (items.some((it) => it && typeof it === 'object' && typeof it[k] === 'string')) return k;
  }
  return '';
}

/**
 * 探测社区 JSON 台本结构。未命中或为记录包时返回 null。
 * @returns {{ containerKey:string, list:Array, mode:'bilingual'|'monolingual', srcKey:string, dstKey:string, nameKey:string, nameTargetKey:string }|null}
 */
export function detectJsonScript(rawText) {
  const parsed = tryParseJson(rawText);
  if (!parsed) return null;
  const box = extractArrayContainer(parsed);
  if (!box || !box.list.length) return null;

  const objectItems = box.list.filter((it) => it && typeof it === 'object' && !Array.isArray(it));
  if (!objectItems.length || objectItems.length < box.list.length * 0.5) return null;

  const nameKey = pickFirstStringKey(objectItems, SPEAKER_SRC_KEYS);
  const nameTargetKey = pickFirstStringKey(objectItems, SPEAKER_TR_KEYS);

  for (const [srcKey, dstKey] of BILINGUAL_PAIRS) {
    const hasSrc = objectItems.some((it) => typeof it[srcKey] === 'string');
    const hasDstOrMissing = objectItems.every(
      (it) => it[srcKey] === undefined || it[dstKey] === undefined || typeof it[dstKey] === 'string',
    );
    if (hasSrc && hasDstOrMissing && objectItems.some((it) => srcKey in it && typeof it[dstKey] === 'string')) {
      return {
        containerKey: box.containerKey,
        list: box.list,
        mode: 'bilingual',
        srcKey,
        dstKey,
        nameKey,
        nameTargetKey,
      };
    }
  }

  const monoKey = pickFirstStringKey(objectItems, MONOLINGUAL_TEXT_KEYS);
  if (monoKey && objectItems.every((it) => it[monoKey] === undefined || typeof it[monoKey] === 'string')) {
    return {
      containerKey: box.containerKey,
      list: box.list,
      mode: 'monolingual',
      srcKey: monoKey,
      dstKey: monoKey,
      nameKey,
      nameTargetKey,
    };
  }
  return null;
}

/** 将社区 JSON 台本解析为 Galweave 编辑器段落结构 */
export function parseJsonScript(rawText) {
  const detected = detectJsonScript(rawText);
  if (!detected) return null;
  const eol = String(rawText || '').includes('\r\n') ? '\r\n' : '\n';
  const indent = detectIndent(rawText);
  const { containerKey, list, mode, srcKey, dstKey, nameKey, nameTargetKey } = detected;

  const paras = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (typeof item[srcKey] !== 'string') continue;
    if (mode === 'bilingual' && item[dstKey] !== undefined && typeof item[dstKey] !== 'string') continue;

    const src = item[srcKey];
    const name = nameKey && typeof item[nameKey] === 'string' ? item[nameKey] : '';
    const hasValidNameTarget = !nameTargetKey || item[nameTargetKey] === undefined || typeof item[nameTargetKey] === 'string';
    const hasNameSlot = Boolean(name && nameTargetKey && hasValidNameTarget);
    const nameTr = hasNameSlot && typeof item[nameTargetKey] === 'string' ? item[nameTargetKey] : name;

    let translation = '';
    if (mode === 'bilingual' && typeof item[dstKey] === 'string') {
      translation = item[dstKey];
    }

    const brackets = hasDialogueQuotes(src) && (!translation.trim() || hasDialogueQuotes(translation));
    const inner = brackets && hasDialogueQuotes(translation) ? translation.slice(1, -1) : translation;
    const done = inner.trim() !== '' && (mode !== 'bilingual' || translation !== src);

    const rowId = item.idx !== undefined && item.idx !== null
      ? String(item.idx)
      : item.id !== undefined && item.id !== null
        ? String(item.id)
        : String(i + 1);

    paras.push({
      orig: `☆json:${i}☆☆${src}`,
      prefix: '',
      content: src,
      id: rowId,
      name,
      nameTr,
      hasNameSlot,
      segs: [rowId, ''],
      isName: false,
      brackets,
      translation,
      done,
      jsonIndex: i,
    });
  }

  if (!paras.length) return null;
  const codecMeta = {
    kind: 'json',
    mode,
    containerKey,
    srcKey,
    dstKey,
    nameKey,
    nameTargetKey,
    indent,
    eol,
  };
  return {
    paras,
    nl: eol,
    trailingBlank: String(rawText || '').endsWith(eol),
    codecMeta,
    jsonMeta: codecMeta,
    writebackDisabled: mode === 'monolingual',
  };
}

function skipJsonWs(s, pos) {
  let i = pos;
  while (i < s.length) {
    const c = s.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) i += 1;
    else break;
  }
  return i;
}

function scanJsonString(s, pos) {
  if (s[pos] !== '"') throw new Error('JSON 词法定位失败：预期字符串');
  let i = pos + 1;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\') {
      i += 2;
    } else if (ch === '"') {
      const end = i + 1;
      return { value: JSON.parse(s.slice(pos, end)), start: pos, end };
    } else {
      i += 1;
    }
  }
  throw new Error('JSON 词法定位失败：字符串未闭合');
}

function scanJsonValueEnd(s, pos) {
  const i = skipJsonWs(s, pos);
  const ch = s[i];
  if (ch === '"') return scanJsonString(s, i).end;
  if (ch === '{') return scanJsonObject(s, i, false).end;
  if (ch === '[') {
    let p = skipJsonWs(s, i + 1);
    if (s[p] === ']') return p + 1;
    while (p < s.length) {
      p = skipJsonWs(s, scanJsonValueEnd(s, p));
      if (s[p] === ',') {
        p = skipJsonWs(s, p + 1);
        continue;
      }
      if (s[p] === ']') return p + 1;
      throw new Error('JSON 词法定位失败：数组分隔异常');
    }
    throw new Error('JSON 词法定位失败：数组未闭合');
  }
  let p = i;
  while (p < s.length) {
    const c = s[p];
    if (c === ',' || c === '}' || c === ']' || c === ' ' || c === '\t' || c === '\r' || c === '\n') break;
    p += 1;
  }
  if (p === i) throw new Error('JSON 词法定位失败：无法解析字面量');
  return p;
}

function detectLineIndentAt(s, pos) {
  const nl = s.lastIndexOf('\n', pos);
  if (nl < 0) return '';
  const lead = s.slice(nl + 1, pos);
  return /^[ \t]*$/.test(lead) ? lead : '';
}

function scanJsonObject(s, pos, collectProps = true) {
  if (s[pos] !== '{') throw new Error('JSON 词法定位失败：预期对象');
  let p = skipJsonWs(s, pos + 1);
  const props = collectProps ? new Map() : null;
  let hasProps = false;
  let lastValEnd = pos + 1;
  let propIndent = '';
  let multiline = false;

  if (s[p] === '}') {
    return { start: pos, end: p + 1, endBrace: p, props, hasProps, lastValEnd, propIndent, multiline };
  }

  while (p < s.length) {
    const keyStart = p;
    if (!hasProps) {
      propIndent = detectLineIndentAt(s, keyStart);
      multiline = s.slice(pos, keyStart).includes('\n');
    }
    const keyTok = scanJsonString(s, keyStart);
    p = skipJsonWs(s, keyTok.end);
    if (s[p] !== ':') throw new Error('JSON 词法定位失败：预期冒号');
    const valStart = skipJsonWs(s, p + 1);
    const valEnd = scanJsonValueEnd(s, valStart);
    if (collectProps) {
      props.set(keyTok.value, { valStart, valEnd });
    }
    hasProps = true;
    lastValEnd = valEnd;
    p = skipJsonWs(s, valEnd);
    if (s[p] === ',') {
      p = skipJsonWs(s, p + 1);
      continue;
    }
    if (s[p] === '}') {
      return { start: pos, end: p + 1, endBrace: p, props, hasProps, lastValEnd, propIndent, multiline };
    }
    throw new Error('JSON 词法定位失败：对象分隔异常');
  }
  throw new Error('JSON 词法定位失败：对象未闭合');
}

function locateJsonArrayItems(cleanRaw, containerKey) {
  let arrStart = skipJsonWs(cleanRaw, 0);
  if (containerKey) {
    const rootObj = scanJsonObject(cleanRaw, arrStart, true);
    const containerSpan = rootObj.props.get(containerKey);
    if (!containerSpan || cleanRaw[containerSpan.valStart] !== '[') {
      throw new Error('JSON 台本容器结构异常，无法写回');
    }
    arrStart = containerSpan.valStart;
  }
  if (cleanRaw[arrStart] !== '[') {
    throw new Error('JSON 台本容器结构异常，无法写回');
  }
  const items = new Map();
  let p = skipJsonWs(cleanRaw, arrStart + 1);
  if (cleanRaw[p] === ']') return items;
  let idx = 0;
  while (p < cleanRaw.length) {
    if (cleanRaw[p] === '{') {
      const obj = scanJsonObject(cleanRaw, p, true);
      items.set(idx, obj);
      p = obj.end;
    } else {
      p = scanJsonValueEnd(cleanRaw, p);
    }
    idx += 1;
    p = skipJsonWs(cleanRaw, p);
    if (cleanRaw[p] === ',') {
      p = skipJsonWs(cleanRaw, p + 1);
      continue;
    }
    if (cleanRaw[p] === ']') break;
    throw new Error('JSON 词法定位失败：数组项分隔异常');
  }
  return items;
}

/**
 * 原位更新 JSON 目标字段并保留所有未知扩展字段、原始大整数精度与格式布局。
 * 单语模式下默认禁止原地写回，仅当 `opts.exportCopy` 为真时导出译文 JSON 副本。
 */
export function serializeJsonScript(rawText, paras, jsonMeta, opts = {}) {
  if (!jsonMeta || typeof jsonMeta !== 'object') {
    throw new Error('缺少 JSON 台本元数据，无法写回');
  }
  if (jsonMeta.mode === 'monolingual' && !opts?.exportCopy) {
    throw new Error('单语 JSON 台本已禁用原地覆盖以防丢失原文，请使用「导出」另存译文副本');
  }
  const cleanRaw = String(rawText ?? '').replace(/^\uFEFF/, '');
  const root = JSON.parse(cleanRaw);
  const arr = jsonMeta.containerKey ? root?.[jsonMeta.containerKey] : root;
  if (!Array.isArray(arr)) {
    throw new Error('JSON 台本容器结构异常，无法写回');
  }

  const byIndex = new Map();
  for (const p of Array.isArray(paras) ? paras : []) {
    if (p && Number.isInteger(p.jsonIndex)) byIndex.set(p.jsonIndex, p);
  }

  const itemSpans = locateJsonArrayItems(cleanRaw, jsonMeta.containerKey || '');
  const eol = jsonMeta.eol || (cleanRaw.includes('\r\n') ? '\r\n' : '\n');
  const defaultIndent = jsonMeta.indent || '  ';
  const patches = [];

  for (let i = 0; i < arr.length; i += 1) {
    const item = arr[i];
    const p = byIndex.get(i);
    if (!item || !p) continue;
    if (typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`JSON 第 ${i + 1} 项不是对象，已阻止写回`);
    }
    if (item[jsonMeta.srcKey] !== p.content) {
      throw new Error(`JSON 第 ${i + 1} 项原文校验不一致，已阻止写回`);
    }
    if (item[jsonMeta.dstKey] !== undefined && typeof item[jsonMeta.dstKey] !== 'string') {
      throw new Error(`JSON 第 ${i + 1} 项译文字段类型非字符串，已阻止覆盖`);
    }
    const objSpan = itemSpans.get(i);
    if (!objSpan) throw new Error(`JSON 第 ${i + 1} 项词法位置定位失败，已阻止写回`);

    const updates = [];
    if (jsonMeta.mode === 'bilingual') {
      const nextDst = String(p.translation ?? '');
      if (!(jsonMeta.dstKey in item) || item[jsonMeta.dstKey] !== nextDst) {
        updates.push([jsonMeta.dstKey, nextDst]);
      }
    } else {
      const tr = String(p.translation ?? '');
      if (tr.trim() !== '' && tr !== item[jsonMeta.dstKey]) {
        updates.push([jsonMeta.dstKey, tr]);
      }
    }
    if (p.hasNameSlot && jsonMeta.nameTargetKey) {
      if (item[jsonMeta.nameTargetKey] !== undefined && typeof item[jsonMeta.nameTargetKey] !== 'string') {
        throw new Error(`JSON 第 ${i + 1} 项译名字段类型非字符串，已阻止覆盖`);
      }
      const nextName = String(p.nameTr ?? p.name ?? '');
      if (!(jsonMeta.nameTargetKey in item) || item[jsonMeta.nameTargetKey] !== nextName) {
        updates.push([jsonMeta.nameTargetKey, nextName]);
      }
    }

    const inserts = [];
    for (const [k, val] of updates) {
      const existingSpan = objSpan.props.get(k);
      if (existingSpan) {
        patches.push({ start: existingSpan.valStart, end: existingSpan.valEnd, text: JSON.stringify(val) });
      } else {
        inserts.push([k, val]);
      }
    }
    if (inserts.length) {
      const propIndent = objSpan.propIndent || defaultIndent;
      const sep = objSpan.multiline ? `,${eol}${propIndent}` : ', ';
      const body = inserts.map(([k, val]) => `${JSON.stringify(k)}: ${JSON.stringify(val)}`).join(sep);
      if (objSpan.hasProps) {
        patches.push({ start: objSpan.lastValEnd, end: objSpan.lastValEnd, text: sep + body });
      } else {
        const inner = objSpan.multiline ? `${eol}${propIndent}${body}${eol}` : body;
        patches.push({ start: objSpan.start + 1, end: objSpan.start + 1, text: inner });
      }
    }
  }

  let out = cleanRaw;
  if (patches.length) {
    patches.sort((a, b) => b.start - a.start);
    for (const patch of patches) {
      out = out.slice(0, patch.start) + patch.text + out.slice(patch.end);
    }
  }

  // 写前复验 JSON 可解析且结构完整
  const check = JSON.parse(out);
  const checkArr = jsonMeta.containerKey ? check?.[jsonMeta.containerKey] : check;
  if (!Array.isArray(checkArr) || checkArr.length !== arr.length) {
    throw new Error('JSON 写回复验失败：数组长度发生变化');
  }
  return out;
}
