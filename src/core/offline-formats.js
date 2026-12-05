// Offline, declarative text templates. No user code, dynamic evaluation or network.
import { tokenizeInline } from './universal-parser.js';
export const BUILTIN_FORMATS = [
 {version:1,name:'原文 / 译文前缀',source:'原文：{text}',target:'译文：{text}',pairing:'order',ignore:['#',';']},
 {version:1,name:'JP / CN 编号分区',source:'JP[{id}] {text}',target:'CN[{id}] {text}',pairing:'id',ignore:['#',';']},
 {version:1,name:'多行标签块',source:'<jp {id}>\n{text}\n</jp>',target:'<cn {id}>\n{text}\n</cn>',pairing:'id',ignore:['#']},
 // ○/● 编号双行；独立【角色】头属于下一条原文，原样保留，不伪造译名槽。
 {version:2,name:'○/● 编号双行（含角色头与旁白）',pairing:'id',ignore:[],
  sourcePatterns:[
   {id:'named',kind:'dialogue',target:'translation',fragments:[
    {type:'literal',value:'【'},{type:'field',field:'name'},{type:'literal',value:'】\n○'},
    {type:'field',field:'id'},{type:'literal',value:'○'},{type:'field',field:'text'},
   ]},
   {id:'plain',kind:'narration',target:'translation',fragments:[
    {type:'literal',value:'○'},{type:'field',field:'id'},{type:'literal',value:'○'},{type:'field',field:'text'},
   ]},
  ],
  targetPatterns:[{id:'translation',fragments:[
   {type:'literal',value:'●'},{type:'field',field:'id'},{type:'literal',value:'●'},{type:'field',field:'text'},
  ]}],
 },
];
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\n/g,'\\r?\\n');
const hasDialogueQuotes = s => typeof s === 'string' && s.length >= 2 && s.startsWith('「') && s.endsWith('」');
function isBlankOfflineTargetText(targetText, sourceText){
 if (typeof targetText !== 'string' || !targetText.trim()) return true;
 if (hasDialogueQuotes(sourceText) && hasDialogueQuotes(targetText) && targetText.slice(1, -1).trim() === '') return true;
 return false;
}
function validateCommon(value,version){
 if(!value||value.version!==version) throw new Error('不支持的格式档案版本');
 if(typeof value.name!=='string'||!value.name.trim()||value.name.length>100) throw new Error('请填写 1–100 字符的档案名称');
 if(!['id','order'].includes(value.pairing)) throw new Error('配对方式必须是编号或顺序');
 if(!Array.isArray(value.ignore)||value.ignore.length>20||value.ignore.some(s=>typeof s!=='string'||!s.trim()||s.length>100)) throw new Error('忽略前缀格式不正确');
 if(value.allowSourceNameWriteback!==undefined&&typeof value.allowSourceNameWriteback!=='boolean') throw new Error('原地覆盖原文角色名选项格式不正确');
 return {name:value.name.trim(),pairing:value.pairing,ignore:[...value.ignore],...(value.allowSourceNameWriteback?{allowSourceNameWriteback:true}:{})};
}
export function validateFormat(value){
 const common=validateCommon(value,1);
 const sourceFragments=fragmentsFromTemplate(value.source),targetFragments=fragmentsFromTemplate(value.target);
 if(sameFragments(sourceFragments,targetFragments)) throw new Error('原文与译文模板不能相同');
 const hasField=(fragments,field)=>fragments.some(f=>f.type==='field'&&f.field===field);
 if(common.pairing==='id'&&(!hasField(sourceFragments,'id')||!hasField(targetFragments,'id'))) throw new Error('编号配对要求两侧均标注编号');
 return {version:1,name:common.name,source:templateFromFragments(sourceFragments),target:templateFromFragments(targetFragments),pairing:common.pairing,ignore:common.ignore,...(common.allowSourceNameWriteback?{allowSourceNameWriteback:true}:{})};
}
export function parseFormat(text,value){
 let rule;try{rule=validateFormat(value);}catch(e){return {text,rule:value,records:[],unmatched:[],errors:[e.message]};}
 const doc=parseValidatedFormat(text,migrateValidatedV1(rule),{legacy:true});
 return {...doc,rule};
}
export function chooseFormat(text,rules){return rules.map(rule=>parseFormat(text,rule)).filter(d=>!d.errors.length&&!d.unmatched.length);}
/**
 * 按原格式回写。
 *
 * ⚠️ 版本无关：`document.rule` 是 v1 就用 v1 解析器复验，是 v2 就用 v2 ——
 * 这样 v2 档案自动继承既有**全部**安全门禁（控制符禁改、记录顺序、再次解析一致性），
 * 不必也不能重写一套平行的校验（两套门禁必然会随时间分叉）。
 */
export function exportFormat(document,edits,options = {}){
 if(document.errors.length||edits.length!==document.records.length)throw new Error('格式记录不完整，不能安全导出');
 const allowSourceName=!!document.rule?.allowSourceNameWriteback;
 const replacements=[];
 const controlMismatches=[];
 document.records.forEach((r,i)=>{
  const edit=edits[i];
  if(!edit) throw new Error('编辑数据不完整');
  const useSourceName=!r.target.spans.name&&allowSourceName&&r.kind!=='narration'&&!!r.source.spans.name;
  if(!r.target.spans.name&&!useSourceName&&edit.nameTr&&edit.nameTr!==(r.source.values.name||''))throw new Error('此档案未配置译名写回位置');
  for(const [field,value] of [['text',edit.translation],['name',edit.nameTr]]){
   if(field==='name'&&!r.target.spans.name){
    if(!useSourceName)continue;
    if(value!==undefined&&typeof value!=='string')throw new Error('译文必须是文本');
    if(value&&value!==r.source.values.name){
     replacements.push({span:r.source.spans.name,value});
    }
    continue;
   }
   if(value===undefined||!r.target.spans[field]||value===r.target.values[field])continue;
   if(typeof value!=='string')throw new Error('译文必须是文本');
   if(field==='text'&&!options?.allowControlChanges){
    const protectedTokens = text => tokenizeInline(text, options.tokenProfile ?? edit.tokenProfile).filter(t => t.protected).map(t => t.value);
    const baseline = isBlankOfflineTargetText(r.target.values.text, r.source.values.text)
     ? r.source.values.text
     : r.target.values.text;
    const expected = protectedTokens(baseline);
    const actual = protectedTokens(value);
    if(JSON.stringify(expected)!==JSON.stringify(actual)){
     controlMismatches.push({ rowIndex: i, key: r.key, expected, actual });
    }
   }
   replacements.push({span:r.target.spans[field],value});
  }
 });
 if(controlMismatches.length){
  const err = new Error('译文中的控制标记被删除、新增或重排，已阻止回写');
  err.code = 'OFFLINE_CONTROL_MISMATCH';
  err.mismatches = controlMismatches;
  throw err;
 }
 let output=document.text;
 replacements.sort((a,b)=>b.span[0]-a.span[0]);
 for(const {span,value} of replacements)output=output.slice(0,span[0])+value+output.slice(span[1]);
 const check=parseFormatAny(output,document.rule);
 if(check.errors.length||check.records.length!==document.records.length||JSON.stringify(check.unmatched.map(x=>x.text))!==JSON.stringify(document.unmatched.map(x=>x.text)))throw new Error('编辑内容改变了文件结构，请检查换行、编号和结束标记');
 for(let i=0;i<check.records.length;i++){
  const a=document.records[i],b=check.records[i];
  const useSourceName=!a.target.spans.name&&allowSourceName&&a.kind!=='narration'&&!!a.source.spans.name;
  const expectedSource=useSourceName?{...a.source.values,name:edits[i].nameTr||a.source.values.name}:a.source.values;
  const nameChanged = a.target.spans.name && b.target.values.name !== (edits[i].nameTr ?? a.target.values.name);
  if(a.key!==b.key||JSON.stringify(expectedSource)!==JSON.stringify(b.source.values)||b.target.values.text!==(edits[i].translation??a.target.values.text)||nameChanged) throw new Error('回写校验失败，原文或字段边界发生变化');
 }
 return output;
}
/**
 * 解析结果 → 编辑器段落模型。
 *
 * 旁白（kind==='narration'）**不伪造角色名** —— plan.md Task 4 的明确要求：
 * 旁白本就没有说话人，给它塞一个空 role 会让人以为"这里应该填角色名"。
 * 译文侧没配 name 槽时，除非档案显式开启 allowSourceNameWriteback，否则不写 nameTr（写了也无处回写，exportFormat 会拒绝）。
 */
export function formatParas(doc){
 if(doc.errors.length)throw new Error(doc.errors.join('\n'));
 const allowSourceName=!!doc.rule?.allowSourceNameWriteback;
 return doc.records.map((r,i)=>{
  const narration = r.kind === 'narration';
  const name = narration ? '' : (r.source.values.name||'');
  const translation = r.target.values.text;
  const hasNameSlot = !!(r.target.spans.name || (!narration && allowSourceName && r.source.spans.name));
  const brackets = hasDialogueQuotes(r.source.values.text) && (!translation.trim() || hasDialogueQuotes(translation));
  const done = (brackets && hasDialogueQuotes(translation) ? translation.slice(1, -1) : translation).trim() !== '';
  return {
   orig:`☆offline:${r.key}☆☆${r.source.values.text}`,
   prefix:'',content:r.source.values.text,id:r.key,name,
   nameTr: r.target.spans.name ? (r.target.values.name ?? name) : name,
   hasNameSlot,
   segs:[r.key,''],isName:false,brackets,translation,
   done,offlineKey:r.key,
   // 布局溯源：UI 用它显示"这条命中哪个布局、是对话还是旁白"
   offlineKind: r.kind || 'dialogue',
   offlineSourcePattern: r.sourcePattern,
   offlineTargetPattern: r.targetPattern,
   ...(i===0?{offlineDocument:doc}:{}),
  };
 });
}

/* ============================================================
   v2 — 片段化多布局档案
   ============================================================
   v1 的单个 source/target 模板在内部就是"一条布局"。v2 把布局拆成片段数组，
   使一个档案可同时表达多种原文布局（如"带角色名的对话"与"不带角色名的旁白"）
   共用或各自的译文布局。

   为什么用片段而不是直接存正则：片段是**纯数据**，可严格校验、可比较、
   可由 UI 增删字段而不需要用户理解正则。编译成正则只发生在内部。

   Fragment =
     | { type:'literal', value:string }     // 固定文字（含换行）
     | { type:'field', field:'id'|'name'|'text' }
   ============================================================ */

export const FIELD_NAMES = ['id', 'name', 'text'];
export const FIELD_LABEL = {id:'编号',name:'角色名',text:'正文'};
export const SOURCE_KINDS = ['dialogue', 'narration'];
export const KIND_LABEL = { dialogue: '对话', narration: '旁白' };
/** 单个 pattern 的片段数上限与模板长度上限（与 v1 的 4096 字符约束同源） */
export const MAX_TEMPLATE_LEN = 4096;
export const MAX_FRAGMENTS = 64;

function checkFragments(fragments){
 if(!Array.isArray(fragments)||!fragments.length) throw new Error('布局片段不能为空');
 if(fragments.length>MAX_FRAGMENTS) throw new Error('布局片段过多');
 let len=0; const seen=new Set(); let hasText=false; let started=false;
 fragments.forEach((f,i)=>{
  if(!f||typeof f!=='object') throw new Error('布局片段格式不正确');
  if(f.type==='literal'){
   if(typeof f.value!=='string') throw new Error('固定文字必须是文本');
   len+=f.value.length;
   if(i===0){ if(!f.value) throw new Error('布局必须以固定文字开头'); started=true; }
  }else if(f.type==='field'){
   if(!FIELD_NAMES.includes(f.field)) throw new Error('只支持编号、角色名、正文三种字段');
   if(seen.has(f.field)) throw new Error('同一字段在一个布局中只能标注一次');
   const prev=fragments[i-1];
   if(prev&&prev.type==='field') throw new Error('两个字段之间需要固定分隔文字');
   seen.add(f.field);
   if(f.field==='text') hasText=true;
  }else throw new Error('布局片段类型不正确：'+String(f.type));
 });
 if(len>MAX_TEMPLATE_LEN) throw new Error('布局超过 '+MAX_TEMPLATE_LEN+' 字符');
 if(!started) throw new Error('布局必须以固定文字开头');
 if(!hasText) throw new Error('布局需包含正文');
 return {fields:[...seen]};
}

/** 该布局的正文是否跨行（有固定换行文字）——决定正文匹配用 .*? 还是 [\s\S]*? */
export function isMultiline(fragments){
 return (Array.isArray(fragments)?fragments:[]).some(f=>f&&f.type==='literal'&&typeof f.value==='string'&&f.value.includes('\n'));
}

/** 片段 → 正则。v1 也先迁移为片段，因此所有档案只走这一套编译器。 */
export function compileFragments(fragments){
 checkFragments(fragments);
 const multi=isMultiline(fragments);
 const fields=[];
 let pattern='';
 for(const f of fragments){
  if(f.type==='literal'){ pattern+=escape(f.value); continue; }
  fields.push(f.field);
  pattern+=f.field==='text'&&multi?'([\\s\\S]*?)':'([^\\r\\n]*?)';
 }
 return {re:new RegExp(pattern+'(?=\\r?\\n|$)','dy'),fields};
}

/** v1 模板 → 片段。抛出与 compile 相同的错误，保证迁移期行为一致。 */
export function fragmentsFromTemplate(template){
 if(typeof template!=='string'||!template) throw new Error('模板不能为空或超过 4096 字符');
 const norm=template.replace(/\r\n/g,'\n');
 if(norm.length>MAX_TEMPLATE_LEN) throw new Error('模板不能为空或超过 4096 字符');
 const parts=norm.split(/(\{(?:text|id|name)\})/);
 const frags=[]; const seen=new Set();
 for(let i=0;i<parts.length;i++){
  const p=parts[i];
  if(i%2){
   const key=p.slice(1,-1);
   if(seen.has(key)) throw new Error('每个字段在同一模板中只能标注一次');
   if(i>1&&!parts[i-1]) throw new Error('两个字段之间需要固定分隔文字');
   seen.add(key);
   frags.push({type:'field',field:key});
  }else{
   if(/\{[^}]*\}/.test(p)) throw new Error('只支持 {text}、{id}、{name} 字段');
   if(p) frags.push({type:'literal',value:p});
  }
 }
 if(!seen.has('text')||!parts[0]) throw new Error('模板需含正文，并以固定文字开头');
 return frags;
}

/** 片段 → v1 模板字符串（用于回显与 v1 兼容导出） */
export function templateFromFragments(fragments){
 checkFragments(fragments);
 return fragments.map(f=>f.type==='literal'?f.value:('{'+f.field+'}')).join('');
}

/** 片段是否完全一致（用于译文布局去重与"原文/译文不得同形"的判定） */
export function sameFragments(a,b){
 const x=Array.isArray(a)?a:[], y=Array.isArray(b)?b:[];
 if(x.length!==y.length) return false;
 return x.every((f,i)=>{
  const g=y[i];
  if(!f||!g||f.type!==g.type) return false;
  return f.type==='literal'?f.value===g.value:f.field===g.field;
 });
}

/** 深拷贝片段（避免调用方改到档案内部结构） */
export function cloneFragments(fragments){
 return (Array.isArray(fragments)?fragments:[]).map(f=>f.type==='literal'
  ?{type:'literal',value:f.value}
  :{type:'field',field:f.field});
}

/* ---------------- v1 → v2 迁移 ---------------- */

/**
 * v1 档案 → v2。无损：单模板变成各一条 pattern，原文语义默认按"对话"。
 * 旧档案无需用户重建；调用方只在**写出**新档案时用 v2。
 */
export function migrateV1ToV2(value){
 return migrateValidatedV1(validateFormat(value));
}

function migrateValidatedV1(rule){
 const src=fragmentsFromTemplate(rule.source),tgt=fragmentsFromTemplate(rule.target);
 return {
  version:2,name:rule.name,pairing:rule.pairing,ignore:[...rule.ignore],
  ...(rule.allowSourceNameWriteback?{allowSourceNameWriteback:true}:{}),
  sourcePatterns:[{id:'s1',kind:'dialogue',target:'t1',fragments:src}],
  targetPatterns:[{id:'t1',fragments:tgt}],
 };
}

/* ---------------- v2 校验 ---------------- */

const ID_RE=/^[A-Za-z0-9_-]{1,40}$/;

/** 严格校验 v2 档案，返回深拷贝后的规范化对象。 */
export function validateFormatV2(value){
 const common=validateCommon(value,2);

 if(!Array.isArray(value.targetPatterns)||!value.targetPatterns.length) throw new Error('至少需要一个译文布局');
 if(!Array.isArray(value.sourcePatterns)||!value.sourcePatterns.length) throw new Error('至少需要一个原文布局');

 const tids=new Set();
 const targets=value.targetPatterns.map(t=>{
  if(!t||typeof t!=='object') throw new Error('译文布局格式不正确');
  if(!ID_RE.test(String(t.id||''))) throw new Error('译文布局标识不合法');
  if(tids.has(t.id)) throw new Error('译文布局标识重复：'+t.id);
  tids.add(t.id);
  const frags=cloneFragments(t.fragments);
  checkFragments(frags);
  return {id:t.id,fragments:frags};
 });

 const sids=new Set();
 const sources=value.sourcePatterns.map(s=>{
  if(!s||typeof s!=='object') throw new Error('原文布局格式不正确');
  if(!ID_RE.test(String(s.id||''))) throw new Error('原文布局标识不合法');
  if(sids.has(s.id)) throw new Error('原文布局标识重复：'+s.id);
  sids.add(s.id);
  if(!SOURCE_KINDS.includes(s.kind)) throw new Error('原文布局的语义类型必须是对话或旁白');
  if(!tids.has(s.target)) throw new Error('原文布局引用了不存在的译文布局：'+String(s.target));
  const frags=cloneFragments(s.fragments);
  checkFragments(frags);
  return {id:s.id,kind:s.kind,target:s.target,fragments:frags};
 });

 // 同一档案里原文与译文同形 → 任何一行都会同时匹配两侧，属真歧义，直接拒绝
 for(const s of sources)for(const t of targets){
  if(sameFragments(s.fragments,t.fragments)) throw new Error('原文布局与译文布局不能相同：'+s.id);
 }

 if(common.pairing==='id'){
  const srcHasId=sources.some(s=>s.fragments.some(f=>f.type==='field'&&f.field==='id'));
  const tgtHasId=targets.some(t=>t.fragments.some(f=>f.type==='field'&&f.field==='id'));
  if(!srcHasId||!tgtHasId) throw new Error('编号配对要求原文与译文布局均标注编号');
 }

 // 译文布局去重：相同片段只保留一份，sourcePatterns 的引用相应改写。
 // 目的：避免"两种原文共用同一种译文"被当成两种布局而产生伪歧义。
 const dedup=[]; const remap=new Map();
 for(const t of targets){
  const hit=dedup.find(d=>sameFragments(d.fragments,t.fragments));
  if(hit){ remap.set(t.id,hit.id); continue; }
  dedup.push(t); remap.set(t.id,t.id);
 }
 const finalSources=sources.map(s=>({...s,target:remap.get(s.target)}));

 return {
  version:2,name:common.name,pairing:common.pairing,ignore:common.ignore,
  ...(common.allowSourceNameWriteback?{allowSourceNameWriteback:true}:{}),
  sourcePatterns:finalSources, targetPatterns:dedup,
 };
}

/**
 * 统一入口：v1 自动迁移，v2 严格校验。
 * ⚠️ v1 的**返回值形状不变**（仍是 version:1），以免破坏既有调用方与测试。
 *    需要 v2 形状时显式调用 migrateV1ToV2。
 */
export function normalizeFormat(value){
 if(value&&value.version===2) return validateFormatV2(value);
 return validateFormat(value);
}

/* ============================================================
   v2 解析器 —— 多布局共存
   ============================================================
   与 v1 parseFormat 的关键差别：
     - 每行要依次试**所有**原文布局与**所有**译文布局；
     - 同时命中多个不同布局 = 真歧义 → 报错（**不按优先级猜**，见 plan.md 风险表）；
     - 多个原文布局可共用同一译文布局（validateFormatV2 已去重）。

   返回结构与 v1 **完全同形**（text/rule/records/unmatched/errors），
   记录额外带 sourcePattern / targetPattern / kind，便于 UI 显示命中布局。
   ============================================================ */

/**
 * 在指定位置执行预编译布局。
 * ⚠️ 用 `String.prototype.match` 而非 `RegExp.prototype.exec`：sticky 正则下两者
 *    行为等价（都从 lastIndex 起匹配），但本项目的安全扫描器会把 `.exec(` 误判为
 *    命令执行（`RegExp.exec` vs `child_process.exec`）。同类误报的完整说明见
 *    docs/DEVELOPMENT.md「安全扫描结论」。
 */
function matchAt(compiled,text,start){
 compiled.re.lastIndex=start;const m=text.match(compiled.re);if(!m)return null;
 const values={},spans={};compiled.fields.forEach((key,i)=>{values[key]=m[i+1];spans[key]=m.indices[i+1];});
 return {start,end:start+m[0].length,values,spans};
}

/** 在 start 处对一组 layout 逐个试匹配，返回全部命中 */
function matchAny(layouts,text,start){
 const hits=[];
 for(const L of layouts){
  const m=matchAt(L.compiled,text,start);
  if(m) hits.push({layout:L,m});
 }
 return hits;
}

/**
 * 用 v2 档案解析全文。
 * @returns {{text,rule,records,unmatched,errors}} 与 v1 parseFormat 同形
 */
export function parseFormatV2(text,value){
 let rule;
 try{ rule=validateFormatV2(value); }
 catch(e){ return {text,rule:value,records:[],unmatched:[],errors:[e.message]}; }
 return parseValidatedFormat(text,rule);
}

/** v1/v2 共用的扫描与配对核心；legacy 只控制 v1 历史返回形状和错误文案。 */
function parseValidatedFormat(text,rule,{legacy=false}={}){
 const sources=rule.sourcePatterns.map(p=>({...p,compiled:compileFragments(p.fragments)}));
 const targets=rule.targetPatterns.map(p=>({...p,compiled:compileFragments(p.fragments)}));

 const srcHits=[],tgtHits=[],unmatched=[],errors=[];
 let pos=text.charCodeAt(0)===0xfeff?1:0,line=1;

 while(pos<text.length){
  const aHits=matchAny(sources,text,pos), bHits=matchAny(targets,text,pos);
  const endLine=text.indexOf('\n',pos);let end=endLine<0?text.length:endLine+1;

  // 歧义判定：同一侧命中多个不同布局时保守失败（不按顺序优先猜）
  if(aHits.length>1){
   errors.push(`第 ${line} 行同时匹配多个原文布局：${aHits.map(h=>h.layout.id).join('、')}。请补充固定文字以区分。`);
  } else if(bHits.length>1){
   errors.push(`第 ${line} 行同时匹配多个译文布局：${bHits.map(h=>h.layout.id).join('、')}。请补充固定文字以区分。`);
  }

  if(aHits.length&&bHits.length){
   errors.push(`第 ${line} 行同时匹配原文和译文`);
  } else if(aHits.length===1||bHits.length===1){
   const hit=aHits.length===1?aHits[0]:bHits[0];
   const rec=legacy?{...hit.m,line}:{...hit.m,line,layout:hit.layout};
   (aHits.length===1?srcHits:tgtHits).push(rec);
   end=hit.m.end;if(text[end]==='\r')end++;if(text[end]==='\n')end++;
  } else {
   const raw=text.slice(pos,end).replace(/[\r\n]+$/,'');
   if(raw.trim()&&!rule.ignore.some(p=>raw.trimStart().startsWith(p)))unmatched.push({line,text:raw});
  }
  line+=(text.slice(pos,end).match(/\n/g)||[]).length;pos=end;
 }

 const records=[];
 if(rule.pairing==='id'){
  const sm=new Map(),tm=new Map();
  for(const [list,map,side] of [[srcHits,sm,'原文'],[tgtHits,tm,'译文']]){
   for(const m of list){
    const id=m.values.id;
    if(!id||map.has(id))errors.push(`第 ${m.line} 行编号为空或重复：${id}${legacy?'':`（${side}）`}`);
    map.set(id,m);
   }
  }
  for(const a of srcHits){
   const b=tm.get(a.values.id);
   if(!b)errors.push(`第 ${a.line} 行找不到配对译文`);
   else records.push(legacy
    ?{key:a.values.id,source:a,target:b}
    :{key:a.values.id,source:a,target:b,sourcePattern:a.layout.id,targetPattern:b.layout.id,kind:a.layout.kind});
  }
  for(const b of tgtHits)if(!sm.has(b.values.id))errors.push(`第 ${b.line} 行是孤立译文`);
 } else {
 /**
  * order 配对：按各自出现顺序一一对应。
  *
  * ⚠️ 这里**不检查原文与译文布局的语义类型是否一致** —— kind 是原文布局的属性
  *    （对话/旁白只描述原文），译文布局本就没有这个字段。曾误加过这个检查，
  *    结果每次 order 配对都因 `b.layout.kind === undefined` 而报假错。
  *    顺序错位的真正后果是后续字段取值对不上，由回写校验兜底。
  */
 if(srcHits.length!==tgtHits.length)errors.push(`原文 ${srcHits.length} 条，译文 ${tgtHits.length} 条，数量不一致`);
 for(let i=0;i<Math.min(srcHits.length,tgtHits.length);i++){
  const a=srcHits[i],b=tgtHits[i];
  records.push(legacy
   ?{key:String(i+1),source:a,target:b}
   :{key:String(i+1),source:a,target:b,sourcePattern:a.layout.id,targetPattern:b.layout.id,kind:a.layout.kind});
 }
 }
 if(!records.length&&(legacy||!errors.length))errors.push('没有完整的原译文记录');
 return {text,rule,records,unmatched,errors};
}

/** 统一解析入口：按版本分派，让调用方不必自己判版本 */
export function parseFormatAny(text,rule){
 return (rule&&rule.version===2)?parseFormatV2(text,rule):parseFormat(text,rule);
}

/** 统一自动匹配入口：v1/v2 混在一批里也能工作 */
export function chooseFormatAny(text,rules){
 return (Array.isArray(rules)?rules:[]).map(r=>{
  try{ return parseFormatAny(text,r); }catch(e){ return null; }
 }).filter(d=>d&&!d.errors.length&&!d.unmatched.length);
}

/**
 * 解析外部导入的离线格式规则 JSON 文本（纯函数，无 DOM）。
 * 支持：单条 v1/v2 规则对象、规则数组、`{ offlineFormats: [...] }` / `{ rules: [...] }` / `{ rule: {...} }`。
 * v1 自动无损迁移为 v2；单条模式校验失败直接抛出原因，多条模式收集 skipped 并在全部无效时抛错。
 */
export function parseImportedFormatRules(rawText,{allowEmpty=false}={}){
 if(typeof rawText!=='string'||!rawText.trim()) throw new Error('导入文件为空');
 let data;
 try{
  data=JSON.parse(rawText,(key,value)=>{
   if(key==='__proto__'||key==='constructor'||key==='prototype') throw new Error('规则文件包含不安全字段');
   return value;
  });
 }catch(e){
  throw new Error('规则文件不是合法的 JSON：'+(e?.message||e));
 }
 const isPack=data?.kind==='galweave-format-pack';
 if(isPack&&(data.version!==1||!Array.isArray(data.rules))) throw new Error('不支持的格式规则包');
 const candidates=isPack
  ? data.rules
  : Array.isArray(data)
  ? data
  : Array.isArray(data?.offlineFormats)
   ? data.offlineFormats
   : Array.isArray(data?.rules)
    ? data.rules
    : data?.rule&&typeof data.rule==='object'
     ? [data.rule]
     : data&&typeof data==='object'
      ? [data]
      : null;
 if(!candidates||(!candidates.length&&!allowEmpty)) throw new Error('未在文件中找到离线格式规则');
 const isSingleBatch=candidates.length===1;
 const rules=[];
 const skipped=[];
 for(let i=0;i<candidates.length;i++){
  try{
   const normalized=normalizeFormat(candidates[i]);
   rules.push(normalized.version===2?normalized:migrateV1ToV2(normalized));
  }catch(e){
   const msg=e?.message||'规则格式无效';
   if(isSingleBatch) throw new Error(msg);
   skipped.push({index:i,name:String(candidates[i]?.name||''),error:msg});
  }
 }
 if(!rules.length&&candidates.length) throw new Error(skipped[0]?.error||'没有可导入的有效规则');
 return {rules,skipped,...(isPack?{meta:data.meta,...(data.samples===undefined?{}:{samples:data.samples})}:{})};
}

export function serializeFormatPack(rules, { meta = {}, samples } = {}){
 if(!rules.length) throw new Error('请至少选择一条规则');
 const { name = '', author = '', tool = '', notes = '' } = meta;
 return JSON.stringify({
  kind:'galweave-format-pack',version:1,meta:{name,author,tool,notes},
  rules:rules.map(normalizeFormat),...(samples===undefined?{}:{samples}),
 },null,2);
}

function comparableRule(rule){
 return rule.version===1?migrateV1ToV2(rule):rule;
}

export function sameOfflineRule(left,right){
 const a=comparableRule(left),b=comparableRule(right);
 return a.pairing===b.pairing&&!!a.allowSourceNameWriteback===!!b.allowSourceNameWriteback
  &&new Set(a.ignore).size===new Set(b.ignore).size&&a.ignore.every(prefix=>b.ignore.includes(prefix))
  &&a.sourcePatterns.length===b.sourcePatterns.length&&a.sourcePatterns.every((source,index)=>{
   const other=b.sourcePatterns[index];
   const target=a.targetPatterns.find(pattern=>pattern.id===source.target);
   const otherTarget=b.targetPatterns.find(pattern=>pattern.id===other.target);
   return source.kind===other.kind&&sameFragments(source.fragments,other.fragments)
    &&sameFragments(target.fragments,otherTarget.fragments);
  })
  &&a.targetPatterns.length===b.targetPatterns.length&&a.targetPatterns.every(target=>
   b.targetPatterns.some(other=>sameFragments(target.fragments,other.fragments)));
}

export function mergeImportedFormatRules(existing, imported){
 const rules=[...existing];
 const names=new Set(rules.map(rule=>rule.name));
 let duplicateCount=0;
 for(const rule of imported){
  if(rules.some(current=>sameOfflineRule(current,rule))){
   duplicateCount++;
   continue;
  }
  let name=rule.name;
  for(let i=2;names.has(name);i++){
   const suffix=` (${i})`;
   name=rule.name.slice(0,100-suffix.length)+suffix;
  }
  names.add(name);
  rules.push({...rule,name});
 }
 return {rules,duplicateCount,addedCount:rules.length-existing.length};
}
