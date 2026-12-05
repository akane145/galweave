// parsers.js — 文本解析模块
// 行为与原单文件 HTML 版 parsePrefix/makePara/parseFile 保持一致(详见 翻译工具说明.md)

/* 解析配置(可编辑,存 settings.json;识别产出的规则档案 profile.parseConfig 同构,可直接复用)
   - open/close: 原文/译文标记字符(默认 ☆/★),输出(★ 行)用它
   - regex: 自定义前缀正则(默认空=按标记自动生成标准结构)
     约定 A(旧): 正则含 2 个捕获组 → group1 前缀、group2 正文
     约定 B(新): 正则含命名捕获组 (?<id>…)(?<name>…)?(?<content>…) → 直接取编号/说话人/正文
   - commentPrefixes: 注释/元信息行前缀(如 #NOTTRANS 的 #),整行跳过不参与原文/译文
   - nameIdPatterns: 名字行编号判定正则(如 ^NAME、^[0-9A-Fa-f]+N$),命中即按名字行处理 */
import { isMirrorFormatText } from './universal-parser.js';
import { exportFormat } from './offline-formats.js';

export const DEFAULT_COMMENT_PREFIXES = ['#', ';', '//', '%'];
export const DEFAULT_NAME_ID_PATTERNS = ['^NAME', '^[0-9A-Fa-f]+N$'];

export const parseConf = {
  open: '☆', close: '★', regex: '',
  commentPrefixes: DEFAULT_COMMENT_PREFIXES.slice(),
  nameIdPatterns: DEFAULT_NAME_ID_PATTERNS.slice(),
};

function escRe(s){ return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

let prefixRe = null;
let markRe = null;
let commentPrefixRe = null;
let nameIdRes = null;

function getPrefixRe(){
  if (prefixRe) return prefixRe;
  if (parseConf.regex){
    try { prefixRe = new RegExp(parseConf.regex); } catch (e){ prefixRe = null; }
  }
  if (!prefixRe){
    const o = escRe(parseConf.open), c = escRe(parseConf.close);
    prefixRe = new RegExp('^([' + o + c + '][^' + o + c + ']*[' + o + c + '](?:[^' + o + c + ']*[' + o + c + '])?)([\\s\\S]*)$');
  }
  return prefixRe;
}

function getMarkRe(){
  if (markRe) return markRe;
  markRe = new RegExp('[' + escRe(parseConf.open) + escRe(parseConf.close) + ']', 'g');
  return markRe;
}

function getCommentPrefixRe(){
  if (commentPrefixRe) return commentPrefixRe;
  // 空数组 = 显式禁用注释行(用户清空生效);返回 null 表示没有注释行
  const pre = parseConf.commentPrefixes || [];
  if (!pre.length){
    commentPrefixRe = null;
  } else {
    commentPrefixRe = new RegExp('^\\s*(?:' + pre.map(escRe).join('|') + ')');
  }
  return commentPrefixRe;
}

function getNameIdRes(){
  if (nameIdRes) return nameIdRes;
  // 空数组 = 显式禁用名字行(用户清空生效);默认值在 parseConf 初始化时已含
  const pats = parseConf.nameIdPatterns || [];
  nameIdRes = pats.map(p => new RegExp(p, 'i'));
  return nameIdRes;
}

export function setParseConf(c){
  if (c && typeof c === 'object'){
    if (typeof c.open === 'string' && c.open) parseConf.open = c.open;
    if (typeof c.close === 'string' && c.close) parseConf.close = c.close;
    if (typeof c.regex === 'string') parseConf.regex = c.regex;
    if (Array.isArray(c.commentPrefixes)) parseConf.commentPrefixes = c.commentPrefixes.slice();
    if (Array.isArray(c.nameIdPatterns)) parseConf.nameIdPatterns = c.nameIdPatterns.slice();
  }
  prefixRe = null;
  markRe = null;
  commentPrefixRe = null;
  nameIdRes = null;
}

export function getParseConf(){
  return {
    open: parseConf.open, close: parseConf.close, regex: parseConf.regex,
    commentPrefixes: parseConf.commentPrefixes.slice(),
    nameIdPatterns: parseConf.nameIdPatterns.slice(),
  };
}

/** 校验解析配置，返回可直接展示给用户的错误文案；不修改当前配置。 */
export function validateParseConf(conf){
  const c = conf && typeof conf === 'object' ? conf : {};
  const errors = [];
  if (c.open && c.close && c.open === c.close){
    errors.push('原文标记与译文标记不能相同。');
  }
  if (typeof c.regex === 'string' && c.regex.trim()){
    try { new RegExp(c.regex); }
    catch (e){ errors.push('自定义前缀正则无法编译。'); }
  }
  const patterns = Array.isArray(c.nameIdPatterns) ? c.nameIdPatterns : [];
  for (let i = 0; i < patterns.length; i++){
    try { new RegExp(patterns[i], 'i'); }
    catch (e){ errors.push('第 ' + (i + 1) + ' 个名字行编号正则无法编译。'); }
  }
  return errors;
}

// 拆出“前缀/编号/说话人”与正文内容。
// 自动模式(默认): ☆0003☆桐吾☆「ありがとう」 -> id=0003 name=桐吾 content=「ありがとう」
// 自定义正则: 命名捕获组 (?<id>…)(?<name>…)?(?<content>…) 优先;
//   无命名组时按旧约定 group1=前缀、group2=正文,编号/说话人从前缀段提取。
// 返回 { prefix, content, id, name, named } ; named=true 表示编号/说话人来自命名组。
export function parsePrefix(line){
  const m = line.match(getPrefixRe());
  if (!m) return { prefix: '', content: line, id: '', name: '', named: false };
  if (m.groups && (m.groups.id !== undefined || m.groups.name !== undefined || m.groups.content !== undefined)){
    return {
      prefix: m[1] !== undefined ? m[1] : '',
      content: m.groups.content !== undefined ? m.groups.content : (m[2] !== undefined ? m[2] : ''),
      id: m.groups.id !== undefined ? m.groups.id : '',
      name: m.groups.name !== undefined ? m.groups.name : '',
      named: true,
    };
  }
  // 旧约定: group1=前缀、group2=正文;编号/说话人从前缀段提取(去掉首尾标记后的段落)
  const segs = m[1] ? m[1].replace(getMarkRe(), '\n').split('\n').slice(1, -1) : [];
  return { prefix: m[1], content: m[2], id: segs[0] || '', name: segs[1] || '', named: false };
}

// 前缀拆成 [id, name] 段(自动/命名组两种模式统一;无说话人段时只有 [id])
function segsOf(pp){
  if (pp.named){
    const s = [];
    if (pp.id !== '') s.push(pp.id);
    if (pp.name !== '') s.push(pp.name);
    return s;
  }
  return pp.prefix.replace(getMarkRe(), '\n').split('\n').slice(1, -1);
}

// 去掉首尾「」(仅当同时存在)
export function stripBrackets(s){
  if (s.length >= 2 && s[0] === '「' && s[s.length - 1] === '」') return s.slice(1, -1);
  return s;
}

// 行的“有效译文内容”:带锁定括号的行取括号中间,否则取整体
export function transValue(p){
  return p.brackets ? stripBrackets(p.translation) : p.translation;
}

// 译文是否只是“原文的占位副本”(与原文实质相同)。
// 镜像格式(dc4ph)未翻译时译文行预填原文,这类行导出后与原文件逐字节相同 —— 等于没译,
// 因此状态/统计口径一律按“未译”处理(与 mergeSavedState.fileHasTrans、proof.analyzeRow 同源)。
export function isPlaceholderTrans(p){
  if (!p || p.isName) return false;
  const tv = transValue(p);
  if (!tv.trim()) return false;
  const content = p.content || '';
  return tv === (p.brackets ? stripBrackets(content) : content);
}

// 段落“是否已翻译”的唯一口径(解析、编辑后重算、进度恢复三处共用,避免口径分裂)。
// NAME 行: 名字框非空即已翻译(自动确认,与既有 UX 一致)。
// 镜像行: 译文非空且不是原文占位 —— 预填原文的行导出后仍是原文,不能算已译。
// 其余格式: 沿用既有口径(译文非空即已译)。
export function computeDone(p){
  if (!p) return false;
  if (p.isName) return (p.nameTr || '').trim() !== '';
  if (!transValue(p).trim()) return false;
  return p.mirror || p.mirrorPlaceholder ? !isPlaceholderTrans(p) : true;
}

// 名字行判定: 编号命中配置的名字行正则(如 NAME|n、N 后缀) —— 正文本身就是说话人,
// 编辑器按名字行处理(名字栏可编辑、自动已翻译)。
export function isNameRowId(id){
  return getNameIdRes().some(re => re.test(id));
}

// 注释/元信息行(如 #NOTTRANS): 行首是配置的注释前缀,不作为原文/译文内容
function isCommentLine(ln){
  const re = getCommentPrefixRe();
  return re ? re.test(ln) : false;
}

// 把一行原文(可选带已有译文)组装成段落数据对象
// 返回: { orig, prefix, content, id, name, segs, isName, nameTr, translation, brackets, done }
export function makePara(orig, translation, nameTr){
  const pp = parsePrefix(orig);
  const prefix = pp.prefix;
  const content = pp.content;
  const segs = segsOf(pp);
  const id = pp.id;
  // NAME 条目(☆NAME|n☆沙織)或名字行编号(☆000001N☆里奈):“正文”本身就是说话人
  const isName = isNameRowId(id);
  let name = isName ? content : pp.name;
  // 【宗一郎】 这类角括号包裹的名字: 名字取括号内,导出时自动还原括号
  let nameWrap = false;
  if (isName){
    const u = content.match(/^【([\s\S]*?)】$/);
    if (u){ name = u[1]; nameWrap = true; }
  }
  let tr = translation || '';
  // 原文或译文首尾带「」时锁定括号:存储统一为包含「」
  const brackets = (content.startsWith('「') && content.endsWith('」')) ||
                   (tr.startsWith('「') && tr.endsWith('」'));
  if (brackets && tr !== '' && !(tr.startsWith('「') && tr.endsWith('」'))){
    tr = '「' + tr + '」';
  }
  const mid = brackets ? stripBrackets(tr) : tr;
  // 名字行译名(来自 ★ 行正文)若带【】,与原文名同样剥掉,统一由导出时还原
  let nameTrFinal = nameTr || name;
  if (isName && nameWrap && nameTrFinal.startsWith('【') && nameTrFinal.endsWith('】')){
    nameTrFinal = nameTrFinal.slice(1, -1);
  }
  return {
    orig, prefix, content, id, name, segs, isName: !!isName,
    nameWrap,
    nameTr: nameTrFinal,
    translation: tr,
    brackets: brackets,
    // NAME 行: 名字框有内容(原文名或译名)即算已翻译 —— 自动确认,无需手动标记。
    // 原文名/中文同名(如「大和」)导入即已翻译;清空名字框才会回到未翻译。
    done: isName ? ((nameTrFinal || name) !== '') : (mid.trim() !== '')
  };
}

/* ---------- 镜像格式(dc4ph 文本导出)原生解析 ----------
   master 确认的规则: 原文行带 //(★◎ 前缀 + 编号 + ◎★ 后缀),译文行没有 //;
   未翻译时译文行预填原文;#0x 地址头是结构行,不参与正文。
   编辑器直接按原格式解析与写回,全程不做任何格式转换。 */

const MIRROR_RAW_LINE_RE = /^( *)(\p{So})(\p{So})[ \t]*(\d{3})[ \t]*\3\2(\/\/)?([\s\S]*)$/u;

function mirrorBodyMatch(match){
  const tail = match[6] || '';
  return match[5] && tail.startsWith('//') ? tail.slice(2) : tail;
}

// 一条消息(// 原文行 + 普通译文行 + 若干 #0x 头) → 段落数据对象;mirror 记录译文行前缀与原内容供原样写回
function makeMirrorPara(slashLine, plainLine, headerComments){
  const m = slashLine.match(MIRROR_RAW_LINE_RE);
  const p = plainLine.match(MIRROR_RAW_LINE_RE);
  const body = mirrorBodyMatch(m);
  const plainBody = mirrorBodyMatch(p);
  const slashPrefix = slashLine.slice(0, slashLine.length - body.length);
  const plainPrefix = plainLine.slice(0, plainLine.length - plainBody.length);
  // 译文栏预填原文: 与文件里的译文行保持原样,用户可直接在此基础上改,不改即原样写回。
  // 两份正文相同时是“未翻译”的预填占位 —— 行状态按未翻译计(computeDone),不虚增进度。
  let tr = plainBody;
  // 原文或译文首尾带「」时锁定括号:存储统一为包含「」(与 makePara 口径一致)
  const brackets = (body.startsWith('「') && body.endsWith('」')) ||
                   (tr.startsWith('「') && tr.endsWith('」'));
  if (brackets && tr !== '' && !(tr.startsWith('「') && tr.endsWith('」'))){
    tr = '「' + tr + '」';
  }
  const para = {
    orig: slashLine,
    prefix: slashPrefix,
    content: body,
    id: m[4],
    name: '',
    segs: [m[4]],
    isName: false,
    nameWrap: false,
    nameTr: '',
    translation: tr,
    brackets,
    done: false, // 统一由 computeDone 计算(镜像预填占位 = 未翻译)
    // 译文行(无 //)还原信息: 前缀 + 未翻译时的原内容
    // indent: 旁白约定 —— 原文行以全角空格开头(游戏缩进),导出时译文行自动补齐
    mirror: { plainPrefix, plainBody, indent: body.startsWith('　') },
    ...(headerComments.length ? { comments: headerComments.slice() } : {}),
  };
  para.done = computeDone(para);
  return para;
}

// 镜像格式整文件解析: 与 parseFile 同构的 { paras, nl, trailingBlank }
function parseMirrorFile(text){
  const nl = text.indexOf('\r') >= 0 ? '\r\n' : '\n';
  const raw = text.split(/\r?\n/);
  const paras = [];
  const isHeader = ln => /^#0x[0-9A-Fa-f]+$/.test(ln.trim());
  let comments = [];
  for (let i = 0; i < raw.length; i++){
    const ln = raw[i];
    if (ln.trim() === '') continue;
    if (isHeader(ln)){ comments.push(ln); continue; }
    const m = ln.match(MIRROR_RAW_LINE_RE);
    if (m && m[5]){ // // 行 = 原文行;其后第一条非空行是译文行
      let j = i + 1;
      while (j < raw.length && raw[j].trim() === '') j += 1;
      const plain = raw[j] || '';
      const pm = plain.match(MIRROR_RAW_LINE_RE);
      if (pm && pm[4] === m[4]){
        paras.push(makeMirrorPara(ln, plain, comments));
        comments = [];
        i = j;
        continue;
      }
    }
    // 镜像文件不应出现的行: 原样作为无编号段落保留,不丢内容
    paras.push({
      orig: ln, prefix: '', content: ln, id: '', name: '', segs: [],
      isName: false, nameWrap: false, nameTr: '', translation: '',
      brackets: false, done: false,
      ...(comments.length ? { comments: comments.slice() } : {}),
    });
    comments = [];
  }
  const n = raw.length;
  const trailingBlank = n >= 2 && raw[n - 1] === '' && raw[n - 2] === '' && paras.length > 0;
  return { paras, nl, trailingBlank };
}

// 把文件文本解析成段落(空行分隔,每段最多两行:☆原文 + ★已有译文)
// 返回 { paras, nl } ; nl 为文件换行风格('\n' 或 '\r\n')
export function parseFile(text){
  // 镜像格式(dc4ph 等): 原生解析,// 行=原文行、普通行=译文行,不做格式转换
  if (isMirrorFormatText(text)){
    return parseMirrorFile(text);
  }
  const nl = text.indexOf('\r') >= 0 ? '\r\n' : '\n';
  const raw = text.split(/\r?\n/);
  const blocks = [];
  let cur = [];
  for (const ln of raw){
    if (ln.trim() === ''){
      if (cur.length){ blocks.push(cur); cur = []; }
    } else {
      cur.push(ln);
    }
  }
  if (cur.length) blocks.push(cur);
  let unparsedLineCount = 0;
  const paras = blocks.map(b => {
    // 注释/元信息行(#、;、//、% 开头,如 #NOTTRANS)不作为原文/译文:
    // 从块里剥离,附着到段落(p.comments),导出时还原回原文行之前。
    // 否则编辑器会把 #NOTTRANS 当原文行,真正的正文提取不出来。
    const comments = b.filter(isCommentLine);
    const content = b.filter(ln => !isCommentLine(ln));
    unparsedLineCount += Math.max(0, content.length - 2);
    const origLine = content[0] || b[0]; // 无正文行时退化为原块首行(纯注释块)
    let nameTr = '', translation = '';
    if (content[1]){
      const s = parsePrefix(content[1]);
      translation = s.content;
      // NAME 条目 / 名字行编号:译名位于 ★ 行正文;其他:位于说话人段
      nameTr = isNameRowId(s.id) ? s.content : s.name;
    }
    const para = makePara(origLine, translation, nameTr);
    if (comments.length && content.length) para.comments = comments;
    return para;
  });
  // 原文件是否以空行结尾(保证导出无损还原)。
  // 注意: split(/\r?\n/) 对"以换行结尾"的文件会产生一个末尾空元素,那不是空行;
  // 空行结尾意味着末尾至少两个空元素(如 "...\n\n" → ['…','',''] 或 "...\r\n\r\n" → ['…','',''])。
  const n = raw.length;
  const trailingBlank = n >= 2 && raw[n - 1] === '' && raw[n - 2] === '' && blocks.length > 0;
  return { paras, nl, trailingBlank, unparsedLineCount };
}

// 构造 ★ 译文行前缀:段数与原文一致,说话人段用可编辑的 nameTr(标记字符用配置的 close)
//   '☆0003☆桐吾☆' -> '★0003★<nameTr>★'   '☆TEXT|0☆' -> '★TEXT|0★'
export function buildStarPrefix(p){
  const segs = p.segs.slice();
  if (segs.length >= 2){
    segs[1] = p.nameTr; // 说话人段
  } else if (p.nameTr !== ''){
    segs.push(p.nameTr); // 原文无说话人段,但用户填了名字 → 追加
  }
  return parseConf.close + segs.join(parseConf.close) + parseConf.close;
}

// 重建整个导出文本(☆原文 + ★译文 + 空行)
// 规则: 原文行始终输出; NAME 条目始终输出 ★ 行; 普通行仅当译文有效时输出 ★ 行
// trailingBlank: 原文件以空行结尾时保留末尾空行(保证无损还原)
export function buildExport(paras, nl, trailingBlank, options){
  if (paras.some(p => p.offlineKey !== undefined)){
    const doc = paras[0]?.offlineDocument;
    if (!doc || paras.some((p, i) => p.offlineKey !== doc.records[i]?.key)) throw new Error('格式档案记录顺序发生变化，已阻止回写');
    return exportFormat(doc, paras, options);
  }
  const lines = [];
  for (let i = 0; i < paras.length; i++){
    const p = paras[i];
    if (p.comments?.length) lines.push(...p.comments); // 注释行(如 #NOTTRANS/#0x 头)还原回原文行之前
    lines.push(p.orig); // 原文行原样保留
    if (p.mirror){
      // 镜像格式(dc4ph): 译文行(无 //)写译文;未翻译时保留原译文行内容(预填原文)
      let tr = transValue(p).trim() !== '' ? p.translation : p.mirror.plainBody;
      if (/[\r\n]/.test(String(tr || ''))){
        throw new Error(`第 ${i + 1} 行译文包含真实换行符，无法安全往返单行脚本，请改用引擎断行记号`);
      }
      // 旁白约定: 原文行以全角空格开头(游戏缩进) → 译文行自动补齐,译文已带则不重复
      if (p.mirror.indent && tr !== '' && !tr.startsWith('　')) tr = '　' + tr;
      lines.push(p.mirror.plainPrefix + tr);
    } else if (p.isName){
      // 名字条目:始终输出 ★ 行,保证两行结构;名字未改时保留原名
      // 【名】 包裹的名字:导出时自动还原括号
      const nm = (p.nameTr || p.name);
      if (/[\r\n]/.test(String(nm || ''))){
        throw new Error(`第 ${i + 1} 行译名包含真实换行符，无法安全往返单行脚本`);
      }
      lines.push(parseConf.close + p.segs[0] + parseConf.close + (p.nameWrap ? '【' + nm + '】' : nm));
    } else if (transValue(p).trim() !== ''){
      if (/[\r\n]/.test(String(p.translation || ''))){
        throw new Error(`第 ${i + 1} 行译文包含真实换行符，无法安全往返单行脚本，请改用引擎断行记号`);
      }
      if (/[\r\n]/.test(String(p.nameTr || ''))){
        throw new Error(`第 ${i + 1} 行说话人译名包含真实换行符，无法安全往返单行脚本`);
      }
      lines.push(buildStarPrefix(p) + p.translation); // 译文行(含可编辑说话人)
    }
    lines.push(''); // 段落间空行
  }
  if (!trailingBlank){
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
  }
  return lines.join(nl) + nl;
}

/* ---------- 术语表扫描(词条提示用) ---------- */

// 扫描原文正文中命中的术语词条(按词条长度降序、原文精确匹配,避免短词条先吃掉长词条的子串)
// 返回命中片段数组: [{ from, to, src, dst }] 按出现顺序
export function scanTerms(content, terms){
  if (!terms || !Object.keys(terms).length) return [];
  // 按词条长度降序,长的先匹配
  const keys = Object.keys(terms).sort((a, b) => b.length - a.length);
  const marks = [];
  let i = 0;
  while (i < content.length){
    let hit = null;
    for (const k of keys){
      if (content.startsWith(k, i)){
        hit = { from: i, to: i + k.length, src: k, dst: terms[k] };
        break;
      }
    }
    if (hit){
      marks.push(hit);
      i = hit.to;
    } else {
      i++;
    }
  }
  return marks;
}

/* ---------- 原文高亮区间计算(纯逻辑,可单测) ---------- */

// 把区间列表合并成不重叠单元(断点切分),每单元归属最高优先级类型(mark > term)
export function mergeRanges(ranges){
  if (!ranges.length) return [];
  const pts = new Set();
  for (const r of ranges){ pts.add(r.from); pts.add(r.to); }
  const ps = [...pts].sort((a, b) => a - b);
  const units = [];
  for (let k = 0; k < ps.length - 1; k++){
    const from = ps[k], to = ps[k + 1];
    if (from === to) continue;
    // 找覆盖该单元的区间;优先级 term > mark —— 术语始终可点击,
    // 搜索匹配与术语重叠时保留 term-hit(否则点击原文术语无法选中插入译文)
    let type = null, data = null;
    for (const r of ranges){
      if (r.from <= from && to <= r.to){
        if (r.type === 'term'){ type = 'term'; data = r.dst; break; }
        if (r.type === 'mark' && !type){ type = 'mark'; data = null; }
      }
    }
    units.push({ from, to, type, data });
  }
  return units;
}

// 计算第 i 行原文的高亮区间(搜索匹配 mark + 术语命中 term)
// 关键: 只采用本行 i 的搜索匹配,避免其他行的匹配坐标污染本行高亮
export function buildOrigHighlights(i, content, matches, terms){
  const ranges = [];
  for (const m of matches){
    if (m.i === i && m.col === 'orig') ranges.push({ type: 'mark', from: m.from, to: m.to });
  }
  for (const t of scanTerms(content, terms)){
    ranges.push({ type: 'term', from: t.from, to: t.to, dst: t.dst });
  }
  return mergeRanges(ranges);
}

export function isReadonlyNameRow(p){
  return !!p && p.hasNameSlot === false;
}

function wrapBracketsIfNeeded(p, rawText){
  const tr = String(rawText == null ? '' : rawText);
  if (!tr.trim()) return tr;
  if (p.brackets && !(tr.startsWith('「') && tr.endsWith('」'))) return '「' + tr + '」';
  return tr;
}

// 带冲突/恢复报告的三方基准进度合并（纯函数,可单测）:
// 1. 命中 offlineKey 时必须二次核验 q.orig === p.orig，阻断 order 模式换序张冠李戴（R1-01）。
// 2. 当缓存带磁盘基准 B（baseTrans / baseNameTr）时执行三方比对（B/D/L）：
//    - D === B && L !== B → 安全恢复本机润色或显式清空（含已译行润色）；
//    - L === B && D !== B → 保留磁盘外部修改；
//    - 双方均偏离 B 且互异 → 保留磁盘 D 并计入 conflicts，绝不静默覆写。
// 3. 无基准的旧 V1 缓存沿用既有空行/占位行回填规则。
export function mergeSavedStateWithReport(fresh, saved){
  const list = Array.isArray(fresh) ? fresh : [];
  const freshCounts = new Map();
  for (const p of list){
    if (!p) continue;
    freshCounts.set(p.orig, (freshCounts.get(p.orig) || 0) + 1);
  }
  const byOrig = new Map();
  const byOfflineKey = new Map();
  for (const q of (Array.isArray(saved) ? saved : [])){
    if (!q || typeof q.orig !== 'string') continue;
    if (q.offlineKey !== undefined && q.offlineKey !== '') byOfflineKey.set(String(q.offlineKey), q);
    let listBucket = byOrig.get(q.orig);
    if (!listBucket){ listBucket = []; byOrig.set(q.orig, listBucket); }
    listBucket.push(q);
  }
  const seenOrig = new Map();
  let restored = 0;
  let conflicts = 0;
  const paras = list.map(p => {
    if (!p) return p;
    const occ = seenOrig.get(p.orig) || 0;
    seenOrig.set(p.orig, occ + 1);
    let q = null;
    const identityMatches = (candidate) => {
      if (!candidate || candidate.orig !== p.orig) return false;
      if (candidate.srcName !== undefined && candidate.srcName !== String(p.name || '')) return false;
      if (candidate.offlineKind !== undefined && candidate.offlineKind !== String(p.offlineKind || '')) return false;
      return true;
    };
    let offlineKeyRejected = false;
    if (p.offlineKey !== undefined && p.offlineKey !== '' && byOfflineKey.has(String(p.offlineKey))){
      const candidate = byOfflineKey.get(String(p.offlineKey));
      if (identityMatches(candidate)) q = candidate;
      else offlineKeyRejected = true;
    }
    if (!q && !offlineKeyRejected){
      const rawBucket = byOrig.get(p.orig);
      const bucket = rawBucket ? rawBucket.filter(identityMatches) : null;
      if (bucket && bucket.length){
        const totalFresh = freshCounts.get(p.orig) || 1;
        if (totalFresh === 1 && bucket.length === 1){
          q = bucket[0];
        } else if (bucket.length === totalFresh){
          q = bucket[occ] || null;
        } else {
          // 稀疏/重排记录：优先按显式 occ 或 id 消歧，无歧义时再取同位次
          const byOcc = bucket.find(item => Number.isInteger(item.occ) && item.occ === occ);
          if (byOcc) q = byOcc;
          else if (p.id){
            const byId = bucket.find(item => item.id && item.id === p.id);
            if (byId) q = byId;
          }
          if (!q && totalFresh === 1) q = bucket[bucket.length - 1];
        }
      }
    }
    if (!q || p.readOnly) return p;
    const out = Object.assign({}, p);
    let rowChanged = false;
    let rowConflict = false;

    // 译文字段合并
    if (typeof q.baseTrans === 'string'){
      const D = String(p.translation || '');
      const B = q.baseTrans;
      const L = String(q.translation || '');
      if (D !== L){
        if (D === B){
          out.translation = L.trim() ? wrapBracketsIfNeeded(p, L) : '';
          out.src = q.src || '';
          if (out.translation !== D) rowChanged = true;
        } else if (L !== B){
          rowConflict = true;
        }
      }
    } else {
      // 旧 V1 缓存: 文件已翻译则保留文件的;未翻译或原文占位才用进度里的
      const fileHasTrans = transValue(p).trim() !== '' && !(!p.isName && p.translation === p.content);
      if (!fileHasTrans && (q.translation || '').trim() !== ''){
        out.translation = wrapBracketsIfNeeded(p, q.translation);
        out.src = q.src || '';
        rowChanged = true;
      }
    }

    // 名字字段合并（只读角色名绝不覆写）
    if (!isReadonlyNameRow(p)){
      if (typeof q.baseNameTr === 'string'){
        const dName = String(p.nameTr || '');
        const bName = q.baseNameTr;
        const lName = String(q.nameTr || '');
        if (dName !== lName){
          if (dName === bName){
            out.nameTr = lName;
            rowChanged = true;
          } else if (lName !== bName){
            rowConflict = true;
          }
        }
      } else if (p.nameTr === p.name && q.nameTr && q.nameTr !== q.name){
        out.nameTr = q.nameTr;
        rowChanged = true;
      }
    }

    if (rowChanged) restored += 1;
    if (rowConflict) conflicts += 1;
    out.done = computeDone(out);
    return out;
  });
  return { paras, restored, conflicts };
}

export function mergeSavedState(fresh, saved){
  return mergeSavedStateWithReport(fresh, saved).paras;
}

// NAME 行历史数据迁移(纯函数,可单测):
// 旧版本把名字误存进 NAME 行的 translation,但 NAME 条目不导出 ★ 正文,造成"改了不生效"。
// 迁移规则: NAME 行且 nameTr 仍是原名时,把 translation 转正到 nameTr 并清空 translation。
// 返回迁移条数。
export function migrateNameTranslations(paras){
  let n = 0;
  for (const p of paras){
    if (!p.isName) continue;
    const t = (p.translation || '').trim();
    if (t && p.nameTr === p.name){
      p.nameTr = t;
      p.translation = '';
      n++;
    }
  }
  return n;
}
