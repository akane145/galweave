// replace-apply.js — 「全部替换」预览与提交的纯逻辑（无 DOM）
//
// 为什么单独成模块：预览要展示什么、提交要写哪些字段、撤销要记录什么，
// 是三条必须一致的口径。放在 main.js 里时测试只能自写一份 applySelected 去证明，
// 结果正是 R1（只勾名字却把译文写回预览时的旧值）没被覆盖出来的原因。
// 现在 preview / 校验 / 写入都走这里，测试直接调用生产函数。
//
// 两条硬约定：
//   1. **只写本次替换的目标字段**。deltas 里两个字段都带着预览时的值，
//      但未替换的那个字段可能在预览期间被机翻或人工更新过，不能回写。
//   2. 撤销快照必须capture**提交前**两个字段的真实状态，否则撤销会把
//      另一字段恢复成更早的旧值。

import { replaceAllInParasDeltas } from './search-remote.js';
import { transValue } from './parsers.js';
import { replaceTermsInLine } from './glossary-batch.js';

/**
 * 某替换范围实际写入的字段。
 * `replaceAllInParasDeltas` 的规则：scope 为 `name` 时只改名字，其余（all / trans）只改译文。
 */
export function replaceTargetField(scope){
  return scope === 'name' ? 'nameTr' : 'translation';
}

/**
 * 计算替换预览：只保留**真正会改变**的行（同值替换不算），并带上只读上下文。
 *
 * @param {Array} paras
 * @param {string} q 查找串
 * @param {string} rep 替换串
 * @param {'all'|'trans'|'name'} scope
 * @param {boolean} cs 区分大小写
 * @returns {{
 *   field: string,
 *   rows: Array<{i:number, ref:string, orig:string, before:string, after:string, count:number}>,
 *   total:number, nameTotal:number, grand:number
 * }}
 */
export function buildReplacePlan(paras, q, rep, scope, cs){
  const field = replaceTargetField(scope);
  const deltas = replaceAllInParasDeltas(paras, q, rep, scope, cs);
  const rows = [];
  for (const d of deltas.deltas){
    const p = paras[d.i];
    if (!p || p.readOnly) continue;
    const before = String(p[field] || '');
    const after = String(d[field] || '');
    if (before === after) continue; // 同值替换：不是真正改变，不进预览也不产生撤销项
    rows.push({
      i: d.i,
      ref: String(p.id || ''),
      orig: String(p.content || p.orig || ''),
      rowOrig: String(p.orig || ''),
      before,
      after,
      count: d.count || 1,
    });
  }
  return {
    field,
    rows,
    total: deltas.total,
    nameTotal: deltas.nameTotal,
    grand: deltas.total + deltas.nameTotal,
  };
}

/**
 * 生成提交清单：过滤未勾选行，并核对每行**目标字段**的原值。
 *
 * 只核对目标字段是有意的：另一字段与本次替换无关，它在预览期间被更新
 * 不应导致整体拒绝，也不应被回写。
 *
 * @returns {{ok:true, field:string, entries:Array}|{ok:false, reason:'row-missing'|'row-changed', i:number}}
 */
export function planReplaceCommit({ paras, rows, picked, field }){
  const sel = new Set(Array.isArray(picked) ? picked : []);
  const entries = [];
  for (const row of rows){
    if (!sel.has(row.i)) continue;
    const p = paras[row.i];
    if (!p) return { ok: false, reason: 'row-missing', i: row.i };
    if (p.readOnly) return { ok: false, reason: 'row-changed', i: row.i };
    if (field === 'nameTr' && p.hasNameSlot === false) return { ok: false, reason: 'readonly-name', i: row.i };
    if (typeof row.rowOrig === 'string' && row.rowOrig !== '' && String(p.orig || '') !== row.rowOrig){
      return { ok: false, reason: 'row-changed', i: row.i };
    }
    if (typeof row.orig === 'string' && row.orig !== ''){
      const curOrig = String(p.content || p.orig || '');
      const curName = String(p.name || p.orig || '');
      if (curOrig !== row.orig && curName !== row.orig && String(p.orig || '') !== row.orig){
        return { ok: false, reason: 'row-changed', i: row.i };
      }
    }
    if (String(p[field] || '') !== row.before) return { ok: false, reason: 'row-changed', i: row.i };
    entries.push({ i: row.i, field, value: row.after, before: row.before, count: row.count });
  }
  return { ok: true, field, entries };
}

/**
 * 执行字段写入 + 行级归因。**只写 entries 指定的字段**，另一字段保持调用时的当前值。
 *
 * 归因（`p.src`）也由本函数按**同一个字段边界**决定：
 *   - 只改译名 → **不动**译文来源。原机翻草稿仍是草稿，保存时收割进 TM 仍是 draft，
 *     不会被自动扩散（R3：旧实现无条件写 human，等于把一次未复核机翻"确认"了）。
 *   - 改了译文 → 记 `human`（批量替换是人工动作），与逐行人工修改同一归因。
 *
 * 调用方必须先 `model.pushUndo(entries.map(e => e.i))` —— 撤销快照捕获提交前
 * 两个字段**与来源**的真实状态，因此一次 Ctrl+Z 能完整回退（文本与归因一致）。
 *
 * @returns {number[]} 实际写入的行号（供调用方做校对/同步/版本号 bookkeeping）
 */
export function commitReplaceEntries(paras, entries, field){
  // 同一批 entries 的字段必然一致（由 planReplaceCommit 产出）；允许调用方显式传入以让边界可见
  const targetField = field || (entries.length ? entries[0].field : '');
  const applied = [];
  for (const e of entries){
    const p = paras[e.i];
    if (!p || p.readOnly) continue;
    if (e.field === 'nameTr' && p.hasNameSlot === false) continue;
    p[e.field] = e.value;
    applied.push(e.i);
  }
  if (targetField === 'translation'){
    for (const i of applied) paras[i].src = 'human';
  }
  return applied;
}

/**
 * 为「同源异译」变体生成受控替换预览计划：默认跳过已定稿（approved）行，并携带说话人与核验标记。
 */
export function buildInconsistencyUnifyPlan(paras, groupOrig, targetTrans) {
  const rawGroupOrig = String(groupOrig || '').trim();
  const normOrig = rawGroupOrig.startsWith('「') && rawGroupOrig.endsWith('」') ? rawGroupOrig.slice(1, -1).trim() : rawGroupOrig;
  const rawTarget = String(targetTrans || '').trim();
  const target = rawTarget.startsWith('「') && rawTarget.endsWith('」') ? rawTarget.slice(1, -1).trim() : rawTarget;
  if (!normOrig || !target) return { field: 'translation', rows: [], defaultPicked: [], total: 0, nameTotal: 0, grand: 0 };
  const rows = [];
  for (let i = 0; i < (Array.isArray(paras) ? paras.length : 0); i += 1) {
    const p = paras[i];
    if (!p || p.isName || p.readOnly) continue;
    const rawOrig = String(p.content || '').trim();
    const origNorm = rawOrig.startsWith('「') && rawOrig.endsWith('」') ? rawOrig.slice(1, -1).trim() : rawOrig;
    if (origNorm !== normOrig) continue;
    const curVal = transValue(p).trim();
    if (!curVal || curVal === target) continue;
    const before = String(p.translation || '');
    const after = p.brackets ? `「${target}」` : target;
    if (before === after) continue;
    rows.push({
      i,
      ref: String(p.id || ''),
      orig: String(p.content || p.orig || ''),
      rowOrig: String(p.orig || ''),
      speaker: String(p.name || ''),
      approved: p.pr?.status === 'approved',
      before,
      after,
      count: 1,
    });
  }
  return {
    field: 'translation',
    customKind: 'inconsistency',
    rows,
    defaultPicked: rows.filter((r) => !r.approved).map((r) => r.i),
    total: rows.length,
    nameTotal: 0,
    grand: rows.length,
  };
}

/**
 * 为「术语/人名改译法」生成安全迁移替换预览：
 * - 术语迁移：仅匹配「原文含 src 且当前译文含 oldDst」的行，绝不误伤无关同形中文词；
 * - 人名迁移：仅匹配「原说话人为 src 且当前可写译名为 oldDst」的行；
 * - 两者均默认排除已定稿（approved）行，需人工勾选后才替换。
 */
export function buildGlossaryMigrationPlan(paras, { src, oldDst, newDst, kind = 'term' } = {}) {
  const s = String(src || '').trim();
  const oldVal = String(oldDst || '').trim();
  const newVal = String(newDst || '').trim();
  const field = kind === 'name' ? 'nameTr' : 'translation';
  if (!s || !oldVal || !newVal || oldVal === newVal) {
    return { field, rows: [], defaultPicked: [], total: 0, nameTotal: 0, grand: 0 };
  }
  const rows = [];
  for (let i = 0; i < (Array.isArray(paras) ? paras.length : 0); i += 1) {
    const p = paras[i];
    if (!p || p.readOnly) continue;
    const approved = p.pr?.status === 'approved';
    if (kind === 'name') {
      if (p.hasNameSlot === false || String(p.name || '').trim() !== s) continue;
      const before = String(p.nameTr || '');
      if (before !== oldVal) continue;
      rows.push({
        i,
        ref: String(p.id || ''),
        orig: String(p.name || p.orig || ''),
        rowOrig: String(p.orig || ''),
        speaker: s,
        approved,
        before,
        after: newVal,
        count: 1,
      });
    } else {
      if (p.isName) continue;
      const srcText = String(p.content || '');
      const before = String(p.translation || '');
      if (!srcText.includes(s) || !before.includes(oldVal)) continue;
      const replaced = replaceTermsInLine(before, { [oldVal]: newVal }, p.tokenProfile);
      const after = replaced.text;
      if (!replaced.count || before === after) continue;
      rows.push({
        i,
        ref: String(p.id || ''),
        orig: String(p.content || p.orig || ''),
        rowOrig: String(p.orig || ''),
        speaker: String(p.name || ''),
        approved,
        before,
        after,
        count: replaced.count,
      });
    }
  }
  return {
    field,
    customKind: 'glossary-migration',
    rows,
    defaultPicked: rows.filter((r) => !r.approved).map((r) => r.i),
    total: kind === 'name' ? 0 : rows.length,
    nameTotal: kind === 'name' ? rows.length : 0,
    grand: rows.length,
  };
}
