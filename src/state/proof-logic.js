// src/state/proof-logic.js — 校对与诊断聚合纯逻辑（零 DOM / 零 Svelte Runes，可直接 node --test）

import { analyzeRows, STATUS, ANNO_TYPES, CHANGE_SOURCES } from '../core/proof.js';
import { analyzeQA, collectExtendedQA, filterIgnoredQaItems } from '../core/qa.js';
import { ISSUE_CATEGORIES, reviewQueue, issueCategoryCounts, nextInQueue } from '../core/editor-navigation.js';

export { STATUS, ANNO_TYPES, CHANGE_SOURCES, ISSUE_CATEGORIES, reviewQueue, issueCategoryCounts, nextInQueue };

export const ISSUE_CATEGORY_LABELS = {
  all: '全部问题',
  missing: '漏翻',
  placeholder: '照抄原文',
  ratio: '长度比异常',
  term: '术语未用',
  'name-conflict': '人名冲突',
  token: '占位符缺失',
  punct: '标点/引号',
  control: '控制符异常',
  overflow: '字宽/字节超限',
  kana: '疑似假名残留',
  manual: '标为有问题',
  annotation: '未解批注',
};

export const PROOF_STATUS_LABELS = {
  pending: '待校对',
  approved: '已通过',
  issue: '有问题',
};

export const MAX_PROOF_CHANGES = 500;

/** 汇总全稿诊断项（完全复用 proof.js + qa.js 阈值，不另设标准） */
export function collectDiagnostics(paras, gloss = { names: {}, terms: {} }, opts = {}) {
  const list = Array.isArray(paras) ? paras : [];
  const missingRes = analyzeRows(list);
  const qaRes = analyzeQA(list, gloss);
  const extQa = collectExtendedQA(list, {
    checkControls: !!opts?.checkControls,
    tokenProfile: opts.tokenProfile,
    widthLimit: Number(opts?.widthLimit) || 0,
    byteLimit: Number(opts?.byteLimit) || 0,
    byteEncoding: opts?.byteEncoding || 'utf8',
    checkKana: opts?.checkKana !== false,
    kanaWhitelist: opts?.kanaWhitelist,
  });
  const items = [];

  for (const m of missingRes.missing) {
    items.push({ ...m, label: '未翻译' });
  }
  for (const p of missingRes.placeholder) {
    items.push({ ...p, label: '译文照抄原文' });
  }
  for (const r of missingRes.ratio) {
    items.push({ ...r, label: `长度比 ${r.ratio}×` });
  }
  for (const t of qaRes.term) {
    items.push({ ...t, label: `术语「${t.term}」→「${t.expect}」` });
  }
  for (const nc of qaRes['name-conflict']) {
    items.push({ ...nc, label: `人名「${nc.name}」多译名：${nc.values.join(' / ')}` });
  }
  for (const tok of qaRes.token) {
    items.push({ ...tok, label: `缺失占位符「${tok.value}」` });
  }
  for (const pu of qaRes.punct) {
    items.push({
      ...pu,
      label: pu.unbalanced ? `引号「${pu.ch}」未配对` : `半角标点「${pu.ch}」建议「${pu.suggest}」`,
    });
  }
  for (const ctl of extQa.control) {
    items.push({
      ...ctl,
      label: ctl.unbalanced ? `控制符「${ctl.ch}」未配对` : ctl.fullwidth
        ? `控制符「${ctl.ch}」疑误敲为全角`
        : `缺失控制符「${ctl.ch}」×${ctl.count}`,
    });
  }
  for (const ov of extQa.overflow) {
    items.push({
      ...ov,
      label: ov.metric === 'byte'
        ? `超出字节上限（${ov.value}/${ov.limit} ${String(ov.encoding || 'utf8').toUpperCase()}）`
        : `超出全角字位上限（${ov.value}/${ov.limit}）`,
    });
  }
  for (const kn of extQa.kana) {
    items.push({
      ...kn,
      label: `疑似遗留平假名「${kn.value}」`,
    });
  }

  items.sort((a, b) => a.i - b.i);
  const { active, ignored } = filterIgnoredQaItems(items, list);
  return {
    items: active,
    ignoredItems: ignored,
    missing: missingRes,
    qa: qaRes,
    total: active.length,
  };
}

/** 统计整稿校对进度与未解决批注数 */
export function computeProofStats(paras) {
  const list = Array.isArray(paras) ? paras : [];
  let pending = 0;
  let approved = 0;
  let issue = 0;
  let openAnnotations = 0;

  for (const p of list) {
    if (!p) continue;
    const st = p.pr?.status || STATUS.PENDING;
    if (st === STATUS.APPROVED) approved += 1;
    else if (st === STATUS.ISSUE) issue += 1;
    else pending += 1;

    const annos = p.pr?.annotations;
    if (Array.isArray(annos)) {
      for (const a of annos) {
        if (a && !a.resolved) openAnnotations += 1;
      }
    }
  }
  return { total: list.length, pending, approved, issue, openAnnotations };
}

/** 合并修改历史：最新在前，每行每字段保留最早 before 与最新 after，过滤净变化为 0 的条目 */
export function mergeProofChanges(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const merged = new Map();
  for (const c of list) {
    if (!c || !['translation', 'nameTr'].includes(c.field)) continue;
    const key = JSON.stringify([c.paraId, c.line, c.field]);
    if (merged.has(key)) {
      merged.get(key).before = c.before;
    } else {
      merged.set(key, { ...c });
    }
  }
  return [...merged.values()]
    .filter((c) => c.before !== c.after)
    .slice(0, MAX_PROOF_CHANGES);
}

/** 写入/合并单条修改记录（最新在前；保留首次改前译文的来源归因 beforeSrc 供 no-mt 隔离） */
export function upsertProofChange(changes, { paraId, line, field, before, after, source = 'edit', beforeSrc = '', at = Date.now() }) {
  if (before === after || !['translation', 'nameTr'].includes(field)) return changes;
  const list = Array.isArray(changes) ? changes.slice() : [];
  const idx = list.findIndex((c) => c.paraId === paraId && c.line === line && c.field === field);
  let baseBefore = before;
  let baseBeforeSrc = String(beforeSrc || '');
  let prevId = '';
  if (idx >= 0) {
    baseBefore = list[idx].before;
    baseBeforeSrc = list[idx].beforeSrc || baseBeforeSrc;
    prevId = list[idx].id || '';
    list.splice(idx, 1);
  }
  if (baseBefore !== after) {
    const rec = {
      id: prevId || `c_${at}_${Math.random().toString(36).slice(2, 7)}`,
      paraId,
      line,
      field,
      before: baseBefore,
      after,
      at,
      source,
    };
    if (baseBeforeSrc) rec.beforeSrc = baseBeforeSrc;
    list.unshift(rec);
  }
  return list.slice(0, MAX_PROOF_CHANGES);
}

/** 判断批注数组中是否仍有未解决的问题/疑问 */
export function hasUnresolvedIssueAnno(annotations) {
  return Array.isArray(annotations)
    && annotations.some((a) => a && !a.resolved && (a.type === 'issue' || a.type === 'question'));
}

/** 构造持久化 proof.json 数据包（无重复 orig 时保持 schema v1；存在重复 orig 时升级为 v2 并附复合行身份 byRow） */
export function collectProofData(paras, changes) {
  const list = Array.isArray(paras) ? paras : [];
  const annotations = new Map();
  const byRow = [];
  const seenOrig = new Map();
  let hasDuplicates = false;
  for (const p of list) {
    if (!p) continue;
    const orig = String(p.orig == null ? '' : p.orig);
    const occ = seenOrig.get(orig) || 0;
    if (occ > 0) hasDuplicates = true;
    seenOrig.set(orig, occ + 1);
    if (!p.pr) continue;
    const pr = normalizePrEntry(p.pr);
    if (pr.status !== STATUS.PENDING || pr.annotations.length || pr.pinned || pr.ignoredQa?.length) {
      annotations.set(orig, pr);
      byRow.push({
        orig,
        occ,
        key: p.offlineKey !== undefined && p.offlineKey !== '' ? String(p.offlineKey) : (p.id ? String(p.id) : ''),
        pr,
      });
    }
  }
  const cleanChanges = Array.isArray(changes) ? changes.slice(0, MAX_PROOF_CHANGES) : [];
  if (!hasDuplicates) {
    return {
      version: 1,
      annotations: Object.fromEntries(annotations),
      changes: cleanChanges,
    };
  }
  return {
    version: 2,
    annotations: Object.fromEntries(annotations),
    byRow,
    changes: cleanChanges,
  };
}

function normalizePrEntry(pr) {
  const ignoredQa = Array.isArray(pr.ignoredQa)
    ? [...new Set(pr.ignoredQa.filter((key) => typeof key === 'string' && key.trim()))]
    : [];
  return {
    status: [STATUS.PENDING, STATUS.APPROVED, STATUS.ISSUE].includes(pr.status) ? pr.status : STATUS.PENDING,
    annotations: Array.isArray(pr.annotations) ? pr.annotations.map((a) => ({ ...a })) : [],
    ...(ignoredQa.length ? { ignoredQa } : {}),
    ...(pr.pinned === true ? { pinned: true } : {}),
  };
}

/** 把从磁盘或 IndexedDB 读出的 proof.json 应用回段落数组并返回合并后的修改记录 */
export function applyProofData(paras, data) {
  const list = Array.isArray(paras) ? paras : [];
  if (!data || typeof data !== 'object') return [];

  if (Array.isArray(data.byRow) && data.byRow.length) {
    const byOrigOcc = new Map();
    const byOfflineKey = new Map();
    const seenOrig = new Map();
    for (const p of list) {
      if (!p) continue;
      const orig = String(p.orig == null ? '' : p.orig);
      const occ = seenOrig.get(orig) || 0;
      seenOrig.set(orig, occ + 1);
      byOrigOcc.set(`${orig}\u0000${occ}`, p);
      if (p.offlineKey !== undefined && p.offlineKey !== '') {
        byOfflineKey.set(String(p.offlineKey), p);
      }
    }
    for (const item of data.byRow) {
      if (!item || typeof item.orig !== 'string' || !item.pr || typeof item.pr !== 'object') continue;
      let target = null;
      if (item.key && byOfflineKey.has(String(item.key))) {
        const cand = byOfflineKey.get(String(item.key));
        if (cand && cand.orig === item.orig) target = cand;
      }
      if (!target && Number.isInteger(item.occ)) {
        target = byOrigOcc.get(`${item.orig}\u0000${item.occ}`) || null;
      }
      if (target) target.pr = normalizePrEntry(item.pr);
    }
  } else if (data.annotations && typeof data.annotations === 'object') {
    const byOrig = new Map();
    for (const p of list) {
      if (p && !byOrig.has(p.orig)) byOrig.set(p.orig, p);
    }
    for (const [orig, pr] of Object.entries(data.annotations)) {
      const target = byOrig.get(orig);
      if (target && pr && typeof pr === 'object') {
        target.pr = normalizePrEntry(pr);
      }
    }
  }
  return Array.isArray(data.changes) ? mergeProofChanges(data.changes) : [];
}

/** 根据文件路径推导 .galweave/<文件名>.proof.json 路径 */
export function galweaveProofPath(filePath) {
  const s = String(filePath || '');
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  const dir = i > 0 ? s.slice(0, i) : '';
  const base = i >= 0 ? s.slice(i + 1) : s;
  return `${dir}/.galweave/${base}.proof.json`;
}

/** 行是否通过当前校对过滤条件 */
export function rowMatchesProofFilter(para, proofEnabled, filter) {
  if (!proofEnabled || !filter || filter === 'all') return true;
  const st = para?.pr?.status || STATUS.PENDING;
  return st === filter;
}
