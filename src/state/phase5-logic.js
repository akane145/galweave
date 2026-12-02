// src/state/phase5-logic.js — Phase 5 纯逻辑（背景校验、项目统计汇总、历史覆写摘要、样本摘取；零 DOM 可直测）

import { countBySource } from '../core/stats.js';
import { countStates, percent } from '../core/filestats.js';
import { transValue } from '../core/parsers.js';

export const MAX_BG_BYTES = 4 * 1024 * 1024; // 4 MiB

/** 校验上传的背景图片（类型 + 4MB 体积上限） */
export function validateBackgroundFile(file) {
  if (!file || typeof file !== 'object') {
    return { ok: false, error: '未选择图片文件' };
  }
  const type = String(file.type || '').toLowerCase();
  const name = String(file.name || '').toLowerCase();
  const isImage = type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|avif)$/.test(name);
  if (!isImage) {
    return { ok: false, error: '请选择常见图片格式（PNG / JPG / WebP / GIF）' };
  }
  const size = Number(file.size) || 0;
  if (size > MAX_BG_BYTES) {
    const mb = (size / (1024 * 1024)).toFixed(1);
    return { ok: false, error: `背景图体积 ${mb} MB 超过 4 MB 上限，请先压缩后再选择` };
  }
  return { ok: true, error: '' };
}

/** 汇总单篇或多篇文档的翻译与校对统计（严格复用 stats.countBySource & filestats.countStates） */
export function aggregateProjectStats(docs) {
  const list = Array.isArray(docs) ? docs : [];
  let totalRows = 0;
  let doneRows = 0;
  let origChars = 0;
  let transChars = 0;
  let mt = 0;
  let tm = 0;
  let human = 0;
  let approved = 0;
  let issue = 0;
  let pending = 0;
  let todo = 0;

  const perDoc = [];

  for (const doc of list) {
    const paras = Array.isArray(doc?.paras) ? doc.paras : [];
    const src = countBySource(paras);
    const st = countStates(paras);
    let docOrigChars = 0;
    let docTransChars = 0;

    for (const p of paras) {
      if (!p || p.isName) continue;
      docOrigChars += String(p.content || p.orig || '').replace(/\s+/g, '').length;
      if (p.done) {
        docTransChars += String(transValue(p) || '').replace(/\s+/g, '').length;
      }
    }

    totalRows += src.total;
    doneRows += src.done;
    origChars += docOrigChars;
    transChars += docTransChars;
    mt += src.mt;
    tm += src.tm;
    human += src.human;
    approved += st.approved;
    issue += st.issue;
    pending += st.pending;
    todo += st.todo;

    perDoc.push({
      id: doc.id || '',
      name: doc.name || '未命名',
      total: src.total,
      done: src.done,
      percent: percent(src.done, src.total),
      bySrc: { mt: src.mt, tm: src.tm, human: src.human },
      states: st,
      origChars: docOrigChars,
      transChars: docTransChars,
      dirty: !!doc.dirty,
    });
  }

  const srcTotal = mt + tm + human;
  return {
    docCount: perDoc.length,
    totalRows,
    doneRows,
    remainingRows: Math.max(0, totalRows - doneRows),
    percent: percent(doneRows, totalRows),
    origChars,
    transChars,
    bySrc: { mt, tm, human },
    mtRatio: srcTotal ? Math.round((mt / srcTotal) * 1000) / 10 : 0,
    tmRatio: srcTotal ? Math.round((tm / srcTotal) * 1000) / 10 : 0,
    humanRatio: srcTotal ? Math.round((human / srcTotal) * 1000) / 10 : 0,
    states: { approved, issue, pending, todo, total: totalRows },
    perDoc,
  };
}

/** 根据 history.diffSnapshot 产出的差异与可选 patches 计算恢复覆写摘要 */
export function formatOverwriteSummary(diff, patches = null) {
  if (!diff || typeof diff !== 'object') {
    return { totalImpact: 0, changed: 0, added: 0, removed: 0, label: '无差异' };
  }
  const changed = Array.isArray(diff.changed) ? diff.changed.length : 0;
  let added = Array.isArray(diff.added) ? diff.added.length : 0;
  if (!Array.isArray(diff.added) && Array.isArray(patches) && patches.length > changed) {
    added = patches.length - changed;
  }
  const removed = Array.isArray(diff.removed) ? diff.removed.length : 0;
  const totalImpact = changed + added + removed;
  if (!totalImpact) {
    return { totalImpact: 0, changed: 0, added: 0, removed: 0, label: '与当前译稿完全一致' };
  }
  const parts = [];
  if (changed) parts.push(`修改 ${changed} 行`);
  if (added) parts.push(`清空后续新增 ${added} 行`);
  if (removed) parts.push(`找回已删 ${removed} 行`);
  return {
    totalImpact,
    changed,
    added,
    removed,
    label: `恢复此快照将覆写 ${totalImpact} 行（${parts.join(' · ')}），支持 Ctrl+Z 撤销。`,
  };
}

/** 从原始脚本文本摘取若干非空样本行，便于离线格式向导一键填充 */
export function extractSampleLinesFromRaw(rawText, maxLines = 12) {
  const lines = String(rawText ?? '').split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    out.push(line);
    if (out.length >= maxLines) break;
  }
  return out;
}
