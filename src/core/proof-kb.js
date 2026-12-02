// src/core/proof-kb.js — 译注库（校对积累知识库）纯逻辑核心（零 DOM、零存储依赖，可 node --test 单测）
//
// 职责：
//   1. 统一三类校对资产模型：case（改译案例）/ pattern（表达句式）/ pitfall（避坑规范）
//   2. 预建内存高速索引（精确原文 + 字面触发词 + 有预算 bigram 倒排表 + Dice 上界剪枝），热态切行 <2ms
//   3. 100% 兼容既有 Obsidian `galnote: 1` 经验卡解析/序列化与显式三方对比导回
//   4. 冻结行快照构造极速收录草稿（改动记录 > 校验通过的 MT 基线 > 原生好句）

import { normalizeSource } from './tm.js';
import { transValue } from './parsers.js';
import { caseMarkdown } from './obsidian.js';

export const KB_TYPES = ['case', 'pattern', 'pitfall'];
export const KB_STATUSES = ['pending', 'mastered'];
export const KB_TYPE_LABELS = {
  case: '改译案例',
  pattern: '表达句式',
  pitfall: '避坑规范',
};
export const KB_STATUS_LABELS = {
  pending: '待复盘',
  mastered: '已掌握',
};
export const KB_PRESET_TAGS = [
  '机翻腔',
  '误译纠偏',
  '口吻人设',
  '文采润色',
  '惯用表达',
  '双关/梗',
  '语境避坑',
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TRIGGERS = 12;
const MAX_TAGS = 20;
const MAX_INDEX_BIGRAMS_PER_ENTRY = 80;
const SIMILAR_THRESHOLD = 0.42;

function trimText(value, maxLen = 30000) {
  return String(value ?? '').slice(0, maxLen);
}

function cleanShort(value, maxLen = 200) {
  return String(value ?? '').trim().slice(0, maxLen);
}

export function cleanStringList(input, { maxItems = 20, maxLen = 40 } = {}) {
  const raw = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[\n,，、;；]+/)
      : [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const s = String(item ?? '').trim().slice(0, maxLen);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function nowIsoString() {
  return new Date().toISOString();
}

export function generateKbId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().toLowerCase();
  }
  // 无 randomUUID 环境下的 RFC4122 v4 兜底（严格符合 obsidian.rs UUID 格式校验）
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function isValidUuid(id) {
  return typeof id === 'string' && UUID_RE.test(id);
}

/** 规范化单条译注库条目，补全缺省值并钳制边界 */
export function normalizeKbEntry(raw = {}) {
  const now = new Date().toISOString();
  const type = KB_TYPES.includes(raw?.type) ? raw.type : 'case';
  const status = raw?.status === 'mastered' || raw?.status === 'confirmed' ? 'mastered' : 'pending';
  const id = isValidUuid(raw?.id) ? raw.id.toLowerCase() : generateKbId();
  const original = trimText(raw?.original, 30000);
  const before = trimText(raw?.before, 30000);
  const after = trimText(raw?.after, 30000);
  const note = trimText(raw?.note, 30000);
  const context = trimText(raw?.context, 30000);
  const triggers = cleanStringList(raw?.triggers, { maxItems: MAX_TRIGGERS, maxLen: 60 });
  const tags = cleanStringList(raw?.tags, { maxItems: MAX_TAGS, maxLen: 40 });
  const fallbackTitle = (original || triggers[0] || after || note || '未命名译注')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 45);
  const title = cleanShort(raw?.title || fallbackTitle, 200) || '未命名译注';
  const revision = Number.isInteger(raw?.revision) && raw.revision >= 0 ? raw.revision : 1;

  return {
    id,
    revision,
    type,
    status,
    title,
    project: cleanShort(raw?.project, 200),
    route: cleanShort(raw?.route, 200),
    character: cleanShort(raw?.character, 200),
    location: cleanShort(raw?.location, 200),
    sourceDoc: cleanShort(raw?.sourceDoc, 500),
    sourceKind: cleanShort(raw?.sourceKind, 40), // 'change' | 'mt' | 'row' | 'dict' | 'obsidian' | 'manual'
    original,
    before,
    after,
    note,
    context,
    triggers,
    antiPattern: cleanShort(raw?.antiPattern, 80),
    antiPatternEnabled: Boolean(raw?.antiPatternEnabled && cleanShort(raw?.antiPattern, 80)),
    tags,
    archived: !!raw?.archived,
    obsidianDigest: typeof raw?.obsidianDigest === 'string' ? raw.obsidianDigest : '',
    obsidianPath: typeof raw?.obsidianPath === 'string' ? raw.obsidianPath : '',
    createdAt: typeof raw?.createdAt === 'string' && raw.createdAt ? raw.createdAt : now,
    updatedAt: typeof raw?.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : now,
  };
}

/** 校验用户提交的草稿是否满足对应类型最小有效内容与长度上限 */
export function validateKbDraft(draft) {
  for (const field of ['original', 'before', 'after', 'note', 'context']) {
    if (typeof draft?.[field] === 'string' && draft[field].length > 30000) {
      return { ok: false, error: `字段 ${field} 超过 30,000 字符上限，请精简后再保存。` };
    }
  }
  const e = normalizeKbEntry(draft);
  if (e.type === 'case') {
    if (!e.original.trim()) return { ok: false, error: '改译案例需要填写日文原文。' };
    if (!e.after.trim()) return { ok: false, error: '改译案例需要填写采用译文。' };
  } else if (e.type === 'pattern') {
    if (!e.triggers.length && !e.original.trim()) {
      return { ok: false, error: '表达句式请至少填写一个触发词或日文例句。' };
    }
    if (!e.after.trim() && !e.note.trim()) {
      return { ok: false, error: '表达句式请至少填写参考译法或心得说明。' };
    }
  } else if (e.type === 'pitfall') {
    if (!e.triggers.length && !e.original.trim()) {
      return { ok: false, error: '避坑规范请至少填写触发词或原句。' };
    }
    if (!e.note.trim() && !e.after.trim()) {
      return { ok: false, error: '避坑规范请填写避坑要点或建议改法。' };
    }
  }
  return { ok: true, entry: e };
}

/* ---------------- 稳定内容摘要与 Obsidian galnote: 1 双向兼容 ---------------- */

function normCompareText(s) {
  return String(s ?? '').replace(/\r\n/g, '\n').trim();
}

function fnv1a32(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * 参与 Obsidian 往返同步的字段投影（显式界定同步集合；本地专属字段如 antiPatternEnabled / context / sourceDoc 不参与同步也不被覆盖）。
 */
export const OBSIDIAN_SYNC_FIELDS = [
  'type',
  'status',
  'title',
  'project',
  'route',
  'character',
  'original',
  'before',
  'after',
  'note',
  'tags',
  'triggers',
  'antiPattern',
];

/** 将 Obsidian 外部条目的同步字段合并到本地条目上，保留所有本地专属字段（如 antiPatternEnabled / context） */
export function mergeObsidianFieldsIntoLocal(localEntry, externalEntry) {
  const ext = normalizeKbEntry(externalEntry);
  if (!localEntry) return ext;
  const base = normalizeKbEntry(localEntry);
  return normalizeKbEntry({
    ...base,
    type: ext.type,
    status: ext.status,
    title: ext.title,
    project: ext.project,
    route: ext.route,
    character: ext.character,
    original: ext.original,
    before: ext.before,
    after: ext.after,
    note: ext.note,
    tags: ext.tags,
    triggers: ext.triggers,
    antiPattern: ext.antiPattern,
    antiPatternEnabled: Boolean(base.antiPatternEnabled && ext.antiPattern),
    obsidianDigest: computeSyncDigest(ext),
  });
}

/** 计算跨 Obsidian 往返同步的规范化内容摘要（仅覆盖显式同步字段，忽略换行与排版差异） */
export function computeSyncDigest(entry) {
  const e = normalizeKbEntry(entry);
  const canonical = JSON.stringify([
    e.type,
    e.status,
    normCompareText(e.title),
    normCompareText(e.project),
    normCompareText(e.route),
    normCompareText(e.character),
    normCompareText(e.original),
    normCompareText(e.before),
    normCompareText(e.after),
    normCompareText(e.note),
    e.tags.slice().sort(),
    e.triggers.slice().sort(),
    normCompareText(e.antiPattern),
  ]);
  return fnv1a32(canonical);
}

/** 列出两条记录在同步字段上的具体差异项（供三方导回预览展示真实变化） */
export function diffObsidianSyncFields(localEntry, externalEntry) {
  const fieldLabels = {
    type: '类型', status: '状态', title: '标题', project: '作品', route: '路线',
    character: '角色', original: '原文', before: '改前', after: '采用译文',
    note: '心得', tags: '标签', triggers: '触发词', antiPattern: '反例词',
  };
  const a = localEntry ? normalizeKbEntry(localEntry) : null;
  const b = normalizeKbEntry(externalEntry);
  const diffs = [];
  for (const key of OBSIDIAN_SYNC_FIELDS) {
    const fmt = (v) => (Array.isArray(v) ? v.slice().sort().join(', ') : normCompareText(v));
    const lv = a ? fmt(a[key]) : '';
    const rv = fmt(b[key]);
    if (!a ? rv !== '' : lv !== rv) {
      diffs.push({ key, label: fieldLabels[key] || key, local: lv, external: rv });
    }
  }
  return diffs;
}

const MAX_OBSIDIAN_MD_BYTES = 1024 * 1024;

/**
 * 转为严格兼容 obsidian.rs 校验规则的 `galnote: 1` Markdown（保留原 UUID）：
 * - 在 YAML frontmatter 写入结构化 `kbMeta` JSON 字符串保留真实类型、触发词数组、反例词及空值标记；
 * - 绝不改写用户 `note` 正文，也不因 `/` 拆分触发词；
 * - 写前校验 UTF-8 总字节数 <= 1 MiB。
 */
export function serializeKbEntryToObsidianMd(entry) {
  const e = normalizeKbEntry(entry);
  const safeIso = (v) => (typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? v : nowIsoString());
  const safeOriginal = e.original.trim() ? e.original : (e.triggers[0] || e.title || '（空）');
  const safeAfter = e.after.trim() ? e.after : (e.note.trim() || '（见心得）').slice(0, 30000);
  const kbMeta = {
    v: 1,
    type: e.type,
    triggers: e.triggers,
    antiPattern: e.antiPattern,
    emptyProject: !e.project,
    emptyOriginal: !e.original.trim(),
    placeholderOriginal: !e.original.trim() ? safeOriginal : '',
    emptyAfter: !e.after.trim(),
    placeholderAfter: !e.after.trim() ? safeAfter : '',
  };

  const record = {
    id: e.id,
    type: 'case',
    title: (e.title || e.original || '译注').slice(0, 200),
    project: e.project || '通用译注',
    route: e.route || '',
    character: e.character || '',
    location: e.location || 'Galweave 译注库',
    original: safeOriginal,
    before: e.before || '',
    after: safeAfter,
    context: e.context || '',
    note: e.note || '',
    ai: '',
    tags: e.tags.slice(0, 20),
    status: e.status === 'mastered' ? 'confirmed' : 'pending',
    archived: !!e.archived,
    createdAt: safeIso(e.createdAt),
    updatedAt: safeIso(e.updatedAt),
  };
  let md = caseMarkdown(record);
  const fmEnd = md.indexOf('\n---\n');
  if (fmEnd > 0) {
    md = `${md.slice(0, fmEnd)}\nkbMeta: ${JSON.stringify(JSON.stringify(kbMeta))}${md.slice(fmEnd)}`;
  }
  const bytes = new TextEncoder().encode(md).length;
  if (bytes > MAX_OBSIDIAN_MD_BYTES) {
    throw new Error('导出的 Obsidian 笔记超过 1 MiB 大小限制，请精简前后文或心得后重试。');
  }
  return md;
}

function parseJsonScalar(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    return JSON.parse(s);
  } catch {
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
      return s.slice(1, -1);
    }
    return s;
  }
}

const SECTION_KEY_MAP = {
  日文原文: 'original',
  原来的译文: 'before',
  采用译文: 'after',
  前后文与场景: 'context',
  我的心得: 'note',
};

/**
 * 解析 Obsidian `galnote: 1` 经验卡 Markdown → 译注库条目。
 * 非法或非 `galnote: 1` 笔记返回 null。
 */
export function parseObsidianCaseMarkdown(markdown, filename = '') {
  if (typeof markdown !== 'string' || !markdown.trim()) return null;
  const text = markdown.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const fmMatch = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!fmMatch) return null;

  const meta = Object.create(null);
  let isGalnote = false;
  for (const line of fmMatch[1].split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colon = trimmed.indexOf(':');
    if (colon <= 0) continue;
    const key = trimmed.slice(0, colon).trim();
    const val = trimmed.slice(colon + 1).trim();
    if (key === 'galnote' && (val === '1' || val === '"1"')) isGalnote = true;
    meta[key] = parseJsonScalar(val);
  }
  if (!isGalnote) return null;

  const body = text.slice(fmMatch[0].length);
  const sections = Object.create(null);
  const lines = body.split('\n');
  let curSec = '';
  let inFence = false;
  let fenceMarker = '';
  let buf = [];

  const flushSection = () => {
    if (curSec) {
      sections[curSec] = buf.join('\n');
    }
    buf = [];
  };

  for (const line of lines) {
    if (!inFence) {
      const h = line.match(/^##\s+(.+?)\s*$/);
      if (h) {
        flushSection();
        curSec = SECTION_KEY_MAP[h[1]] || '';
        continue;
      }
      const fence = line.match(/^(`{3,})/);
      if (curSec && fence) {
        inFence = true;
        fenceMarker = fence[1];
        buf = [];
        continue;
      }
    } else {
      if (line.trim() === fenceMarker) {
        inFence = false;
        fenceMarker = '';
        flushSection();
        curSec = '';
        continue;
      }
      buf.push(line);
    }
  }
  if (inFence) flushSection();

  let type = 'case';
  let triggers = cleanStringList(meta.triggers, { maxItems: MAX_TRIGGERS, maxLen: 60 });
  let antiPattern = cleanShort(meta.antiPattern, 80);
  let rawNote = String(sections.note || '');
  let projectVal = typeof meta.project === 'string' ? meta.project : '';
  let original = String(sections.original || '');
  let after = String(sections.after || '');

  // 优先解析结构化 kbMeta（100% 无损保留 triggers 数组与原始 note；若用户在 Obsidian 修改了占位译文则保留新内容）
  let hasStructuredMeta = false;
  if (typeof meta.kbMeta === 'string' && meta.kbMeta.trim()) {
    try {
      const km = JSON.parse(meta.kbMeta);
      if (km && typeof km === 'object') {
        hasStructuredMeta = true;
        if (KB_TYPES.includes(km.type)) type = km.type;
        if (Array.isArray(km.triggers)) {
          triggers = cleanStringList(km.triggers, { maxItems: MAX_TRIGGERS, maxLen: 60 });
        }
        if (typeof km.antiPattern === 'string') antiPattern = cleanShort(km.antiPattern, 80);
        if (km.emptyProject && projectVal === '通用译注') projectVal = '';
        const legacyOrigPlaceholder = triggers[0] || String(meta.title || '') || '（空）';
        const origPlaceholder = km.placeholderOriginal || legacyOrigPlaceholder;
        if (km.emptyOriginal && normCompareText(original) === normCompareText(origPlaceholder)) {
          original = '';
        }
        const afterPlaceholder = km.placeholderAfter || (rawNote.trim() || '（见心得）');
        if (km.emptyAfter && (normCompareText(after) === normCompareText(afterPlaceholder) || normCompareText(after) === '（见心得）')) {
          after = '';
        }
      }
    } catch { /* 回退兼容旧卡 */ }
  }
  if (!hasStructuredMeta && rawNote) {
    // 兼容无 kbMeta 的旧版 Proof KB 导出卡片尾部元数据行
    const noteLines = [];
    for (const line of rawNote.split('\n')) {
      const tMatch = line.match(/^【类型】(改译案例|表达句式|避坑规范)\s*$/);
      if (tMatch) {
        if (tMatch[1] === '表达句式') type = 'pattern';
        else if (tMatch[1] === '避坑规范') type = 'pitfall';
        continue;
      }
      const trigMatch = line.match(/^【触发词】(.+)$/);
      if (trigMatch) {
        triggers = cleanStringList([...triggers, ...trigMatch[1].split(/\s*\/\s*/)], { maxItems: MAX_TRIGGERS, maxLen: 60 });
        continue;
      }
      const antiMatch = line.match(/^【避坑反例】(.+)$/);
      if (antiMatch) {
        antiPattern = cleanShort(antiMatch[1], 80);
        continue;
      }
      noteLines.push(line);
    }
    rawNote = noteLines.join('\n').trim();
  }

  const fileStem = String(filename || '').replace(/\.md$/i, '');
  const id = isValidUuid(meta.id) ? meta.id.toLowerCase() : (isValidUuid(fileStem) ? fileStem.toLowerCase() : generateKbId());
  if (!original.trim() && !triggers.length && !after.trim() && !rawNote.trim()) return null;

  const entry = normalizeKbEntry({
    id,
    revision: 1,
    type,
    status: meta.status === 'confirmed' ? 'mastered' : 'pending',
    title: meta.title || original.slice(0, 45),
    project: projectVal,
    route: meta.route || '',
    character: meta.character || '',
    location: meta.location || '',
    sourceKind: 'obsidian',
    original,
    before: String(sections.before || ''),
    after,
    note: rawNote,
    context: String(sections.context || ''),
    triggers,
    antiPattern,
    antiPatternEnabled: false,
    tags: Array.isArray(meta.tags) ? meta.tags : [],
    archived: !!meta.archived,
    createdAt: typeof meta.createdAt === 'string' ? meta.createdAt : undefined,
    updatedAt: typeof meta.updatedAt === 'string' ? meta.updatedAt : undefined,
  });
  entry.obsidianDigest = computeSyncDigest(entry);
  return entry;
}

/**
 * 显式 Obsidian 三方对比分类（保护两端人工修改，绝不静默覆盖）：
 * - 'new'：本地不存在，可直接新增；
 * - 'identical'：两端内容规范化摘要一致，无需处理；
 * - 'external_only'：仅外部笔记相对上次共同基线发生变化，可预览导回；
 * - 'local_only'：仅本地发生变化，外部仍是旧版，保留本地；
 * - 'conflict'：两端均相对共同基线改过，需用户挑选；
 * - 'no_baseline_diff'：同 UUID 无共同基线且内容不同，需用户确认。
 */
export function classifyObsidianImport(localEntry, externalEntry) {
  const extDigest = computeSyncDigest(externalEntry);
  if (!localEntry) return { state: 'new', localDigest: '', externalDigest: extDigest };
  const localDigest = computeSyncDigest(localEntry);
  if (localDigest === extDigest) return { state: 'identical', localDigest, externalDigest: extDigest };
  const base = localEntry.obsidianDigest || '';
  if (!base) return { state: 'no_baseline_diff', localDigest, externalDigest: extDigest };
  if (localDigest === base && extDigest !== base) return { state: 'external_only', localDigest, externalDigest: extDigest };
  if (extDigest === base && localDigest !== base) return { state: 'local_only', localDigest, externalDigest: extDigest };
  return { state: 'conflict', localDigest, externalDigest: extDigest };
}

/* ---------------- 预建高速内存索引（精确 + 字面触发 + 有预算 bigram 倒排表） ---------------- */

function uniqueBigrams(normStr, maxCount = MAX_INDEX_BIGRAMS_PER_ENTRY) {
  const set = new Set();
  if (!normStr || normStr.length < 2) return set;
  for (let i = 0; i < normStr.length - 1; i += 1) {
    set.add(normStr.slice(i, i + 2));
    if (set.size >= maxCount) break;
  }
  return set;
}

/** 一次性构建译注库检索索引（加载/修改/批导后更新一次，切行查询 O(触发数 + 剪枝候选)） */
export function buildKbIndex(entries = []) {
  const list = Array.isArray(entries) ? entries.filter((e) => e && !e.archived) : [];
  const byId = new Map();
  const exactMap = new Map();
  const triggerList = [];
  const bigramPostings = new Map();
  const normLens = new Int32Array(list.length);

  for (let i = 0; i < list.length; i += 1) {
    const e = list[i];
    byId.set(e.id, e);

    const normOrig = normalizeSource(e.original || '');
    if (normOrig) {
      let bucket = exactMap.get(normOrig);
      if (!bucket) {
        bucket = [];
        exactMap.set(normOrig, bucket);
      }
      bucket.push(e);

      const bgs = uniqueBigrams(normOrig);
      normLens[i] = bgs.size;
      if (bgs.size >= 2) {
        for (const bg of bgs) {
          let post = bigramPostings.get(bg);
          if (!post) {
            post = [];
            bigramPostings.set(bg, post);
          }
          post.push(i);
        }
      }
    }

    for (const trig of e.triggers || []) {
      const raw = String(trig || '').trim();
      const norm = normalizeSource(raw);
      if (raw.length >= 1) {
        triggerList.push({ raw, norm, entry: e });
      }
    }
  }

  // 长触发词优先，提升精确表达排序质量
  triggerList.sort((a, b) => b.raw.length - a.raw.length);
  return { entries: list, byId, exactMap, triggerList, bigramPostings, normLens };
}

/**
 * 针对当前激活行在 <2ms 内检索相关译注与避坑提醒。
 * - 「相关」与「可插入」分离：pitfall 仅展示规则，不返回 insertableText；
 * - pitfall 反例提醒仅在源文命中字面 trigger/精确原文且译文包含字面 antiPattern 时触发（绝不用模糊相似度触发）。
 */
export function matchKbForLine(index, opts = {}) {
  const orig = String(opts.orig || '');
  const trans = String(opts.trans || '');
  const speaker = String(opts.speaker || '').trim();
  const limit = Number.isInteger(opts.limit) && opts.limit > 0 ? opts.limit : 3;
  const includeFuzzy = opts.includeFuzzy !== false;
  const maxFuzzyCandidates = Number.isInteger(opts.maxFuzzyCandidates) && opts.maxFuzzyCandidates > 0
    ? opts.maxFuzzyCandidates
    : 200;

  if (!index || !index.entries?.length || !orig.trim()) {
    return { hits: [], pitfallAlerts: [] };
  }

  const normOrig = normalizeSource(orig);
  const hitMap = new Map(); // entry.id -> best hit record
  const pitfallAlerts = [];

  const registerHit = (entry, matchKind, score, matchedTrigger = '') => {
    const literalVerified = matchKind === 'exact' || matchKind === 'trigger';
    const pitfallTriggered = Boolean(
      literalVerified
      && entry.type === 'pitfall'
      && entry.antiPatternEnabled
      && entry.antiPattern
      && trans
      && trans.includes(entry.antiPattern),
    );
    const speakerBonus = speaker && entry.character && entry.character === speaker ? 0.03 : 0;
    const rankScore = score + speakerBonus + (pitfallTriggered ? 0.2 : 0);
    const insertableText = entry.type === 'pitfall' ? '' : String(entry.after || '').trim();

    const prev = hitMap.get(entry.id);
    if (!prev || rankScore > prev.rankScore) {
      hitMap.set(entry.id, {
        entry,
        matchKind,
        score,
        rankScore,
        matchedTrigger,
        pitfallTriggered,
        insertableText,
      });
    }
  };

  // 1. 精确原文命中
  if (normOrig) {
    const exacts = index.exactMap.get(normOrig);
    if (exacts) {
      for (const e of exacts) registerHit(e, 'exact', 1.0);
    }
  }

  // 2. 字面触发词命中
  for (const t of index.triggerList) {
    if (orig.includes(t.raw) || (t.norm && normOrig.includes(t.norm))) {
      registerHit(t.entry, 'trigger', 0.92, t.raw);
    }
  }

  // 3. 有预算的 bigram 倒排表模糊召回（按稀有度升序扫描 posting 列表，优先保留高区分度候选）
  if (includeFuzzy && hitMap.size < limit && normOrig.length >= 4) {
    const queryBgs = uniqueBigrams(normOrig);
    const qLen = queryBgs.size;
    if (qLen >= 3) {
      const postings = [];
      for (const bg of queryBgs) {
        const post = index.bigramPostings.get(bg);
        if (post && post.length) postings.push(post);
      }
      postings.sort((a, b) => a.length - b.length);
      const overlaps = new Map(); // idx -> overlap count
      let touched = 0;
      for (const post of postings) {
        // 跳过超过总库 50% 且 > 400 条的极高频虚词 bigram
        if (post.length > 400 && post.length > index.entries.length * 0.5) continue;
        for (let j = 0; j < post.length; j += 1) {
          const idx = post[j];
          const c = overlaps.get(idx) || 0;
          if (c === 0) {
            if (touched >= maxFuzzyCandidates) continue;
            touched += 1;
          }
          overlaps.set(idx, c + 1);
        }
      }

      for (const [idx, inter] of overlaps.entries()) {
        const e = index.entries[idx];
        if (!e || hitMap.has(e.id)) continue;
        const eLen = index.normLens[idx];
        if (eLen < 2) continue;
        // 集合 Dice 上界剪枝：2 * min(qLen, eLen) / (qLen + eLen) < threshold 直接跳过
        const upper = (2 * Math.min(qLen, eLen)) / (qLen + eLen);
        if (upper < SIMILAR_THRESHOLD) continue;
        const dice = (2 * inter) / (qLen + eLen);
        if (dice >= SIMILAR_THRESHOLD) {
          registerHit(e, 'similar', dice);
        }
      }
    }
  }

  const sorted = [...hitMap.values()].sort((a, b) => b.rankScore - a.rankScore);
  const literalPitfalls = [];
  for (const item of sorted) {
    if ((item.matchKind === 'exact' || item.matchKind === 'trigger') && item.entry.type === 'pitfall' && item.entry.antiPatternEnabled && item.entry.antiPattern) {
      literalPitfalls.push({
        entry: item.entry,
        matchKind: item.matchKind,
        matchedTrigger: item.matchedTrigger,
      });
    }
    if (item.pitfallTriggered) {
      pitfallAlerts.push({
        id: item.entry.id,
        title: item.entry.title,
        trigger: item.matchedTrigger || item.entry.triggers[0] || '',
        antiPattern: item.entry.antiPattern,
        note: item.entry.note,
      });
    }
  }

  return {
    hits: sorted.slice(0, limit).map(({ rankScore: _r, ...rest }) => rest),
    literalPitfalls,
    pitfallAlerts,
  };
}

/** 仅随译文敲字触发的轻量避坑反例复核（无需重跑源句索引与模糊匹配） */
export function evaluatePitfallAlertsForTrans(hits = [], trans = '') {
  const tv = String(trans || '');
  if (!tv || !Array.isArray(hits) || !hits.length) return [];
  const alerts = [];
  const seen = new Set();
  for (const item of hits) {
    const entry = item?.entry;
    if (!entry || seen.has(entry.id)) continue;
    const literalVerified = item.matchKind === 'exact' || item.matchKind === 'trigger';
    if (literalVerified && entry.type === 'pitfall' && entry.antiPatternEnabled && entry.antiPattern && tv.includes(entry.antiPattern)) {
      seen.add(entry.id);
      alerts.push({
        id: entry.id,
        title: entry.title,
        trigger: item.matchedTrigger || entry.triggers[0] || '',
        antiPattern: entry.antiPattern,
        note: entry.note,
      });
    }
  }
  return alerts;
}

/** 译注库大弹窗全文检索与多维筛选 */
export function searchKbEntries(entries = [], filters = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const q = String(filters.query || '').trim().toLowerCase();
  const type = filters.type && filters.type !== 'all' ? filters.type : '';
  const status = filters.status && filters.status !== 'all' ? filters.status : '';
  const tag = String(filters.tag || '').trim();
  const project = String(filters.project || '').trim();
  const recentMs = filters.recentHours > 0 ? Date.now() - filters.recentHours * 3600 * 1000 : 0;

  return list
    .filter((e) => {
      if (!e || e.archived) return false;
      if (type && e.type !== type) return false;
      if (status && e.status !== status) return false;
      if (tag && !(e.tags || []).includes(tag)) return false;
      if (project && e.project !== project) return false;
      if (recentMs) {
        const ts = Date.parse(e.updatedAt || e.createdAt || '') || 0;
        if (ts < recentMs) return false;
      }
      if (q) {
        const hay = [
          e.title,
          e.original,
          e.before,
          e.after,
          e.note,
          e.project,
          e.character,
          e.antiPattern,
          ...(e.triggers || []),
          ...(e.tags || []),
        ].join('\n').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

/* ---------------- 冻结行快照构造极速收录草稿 ---------------- */

function stripOuterQuotes(s) {
  const t = String(s ?? '');
  return t.length >= 2 && t.startsWith('「') && t.endsWith('」') ? t.slice(1, -1) : t;
}

/** 严格解析改动记录对应行号：行号+orig 精确命中，否则仅在全文唯一命中时返回（重复 orig 拒绝歧义归属） */
export function resolveUniqueChangeRowIndex(change, paras) {
  if (!change || !Array.isArray(paras)) return -1;
  const hinted = Number(change.line) - 1;
  if (Number.isInteger(hinted) && hinted >= 0 && hinted < paras.length && paras[hinted]?.orig === change.paraId) {
    return hinted;
  }
  const matches = [];
  for (let i = 0; i < paras.length; i += 1) {
    if (paras[i]?.orig === change.paraId) matches.push(i);
  }
  return matches.length === 1 ? matches[0] : -1;
}

/**
 * 在用户发起收录的瞬间同步冻结目标行上下文，生成安全预填草稿：
 * - 显式指定 `forceMtSource: true`（来自 MT 对比页）时直接采纳校验通过的 MT 基线；
 * - 显式传入 `change` 时严格遵循所选改动；
 * - 自动匹配改动记录要求精确行号+orig（杜绝同原句串行），统一括号比较口径，并在 `allowMtBaseline: false` 时过滤机翻来源；
 * - 显式支持 `fieldOverride: 'nameTr' | 'translation'`（如普通台词的说话人译名框按 Alt+K）。
 */
export function buildCaptureDraft({
  doc = null,
  rowIndex = -1,
  fieldOverride = '',
  change = null,
  changes = [],
  mtBaselineText = '',
  forceMtSource = false,
  allowMtBaseline = true,
  selectedText = '',
  defaultProject = '',
  preferredType = '',
  dictMeaning = '',
} = {}) {
  const sel = String(selectedText || '').trim();
  if (!doc || !Array.isArray(doc.paras) || rowIndex < 0 || rowIndex >= doc.paras.length) {
    return {
      type: preferredType || (sel ? 'pattern' : 'case'),
      project: defaultProject || '',
      route: '',
      character: '',
      location: '',
      sourceDoc: '',
      sourceKind: sel ? 'dict' : 'manual',
      original: sel,
      before: '',
      after: String(dictMeaning || '').trim(),
      note: '',
      context: '',
      triggers: sel ? [sel] : [],
      antiPattern: '',
      antiPatternEnabled: false,
      tags: [],
      status: 'pending',
      rowAnnotations: [],
      beforeSource: '',
    };
  }

  const p = doc.paras[rowIndex];
  const named = change
    ? change.field === 'nameTr'
    : fieldOverride === 'nameTr'
      ? true
      : fieldOverride === 'translation'
        ? false
        : !!p.isName;
  const original = String(named || p.isName ? p.name || '' : p.content || '');
  const currentAfter = named || p.isName ? String(p.nameTr || p.name || '') : String(transValue(p) || '');
  const normAfterCompare = p.brackets && !named ? stripOuterQuotes(currentAfter) : currentAfter;
  // no-mt 模式下对来源不明（缺少 beforeSrc）或机翻来源的改前稿一律保守跳过，防旧机翻初稿泄漏
  const isDisallowedInNoMt = (c) => !c || c.source === 'mt' || c.source === 'batch' || c.beforeSrc === 'mt' || (c.beforeSrc !== 'human' && c.beforeSrc !== 'tm');

  let before = '';
  let after = currentAfter;
  let beforeSource = '';
  let sourceKind = 'row';

  if (forceMtSource && allowMtBaseline && !named && !p.isName && typeof mtBaselineText === 'string' && mtBaselineText.trim()) {
    before = p.brackets ? stripOuterQuotes(mtBaselineText) : mtBaselineText;
    beforeSource = '机翻初稿';
    sourceKind = 'mt';
  } else if (change && typeof change === 'object') {
    if (!allowMtBaseline && isDisallowedInNoMt(change)) {
      before = '';
      beforeSource = '';
    } else {
      before = p.brackets && !named ? stripOuterQuotes(change.before ?? '') : String(change.before ?? '');
      beforeSource = '修改记录';
    }
    after = p.brackets && !named ? stripOuterQuotes(change.after ?? currentAfter) : String(change.after ?? currentAfter);
    sourceKind = 'change';
  } else {
    const fieldName = named ? 'nameTr' : 'translation';
    const matchedChange = (Array.isArray(changes) ? changes : []).find((c) => {
      if (!c || c.field !== fieldName) return false;
      if (!allowMtBaseline && isDisallowedInNoMt(c)) return false;
      // 必须精确对齐同一行（绝不跨行借用另一条同原句的改前译文）
      const exactRow = Number(c.line) - 1 === rowIndex && c.paraId === p.orig;
      if (!exactRow) return false;
      const cAfter = p.brackets && !named ? stripOuterQuotes(c.after ?? '') : String(c.after ?? '');
      return cAfter === normAfterCompare;
    });
    const matchedBefore = matchedChange
      ? (p.brackets && !named ? stripOuterQuotes(matchedChange.before ?? '') : String(matchedChange.before ?? ''))
      : '';
    if (matchedChange && matchedBefore !== normAfterCompare) {
      before = matchedBefore;
      beforeSource = '校对改动';
      sourceKind = 'change';
    } else if (allowMtBaseline && !named && !p.isName && typeof mtBaselineText === 'string' && mtBaselineText.trim()) {
      const mtNorm = p.brackets ? stripOuterQuotes(mtBaselineText) : mtBaselineText;
      if (mtNorm !== normAfterCompare) {
        before = mtNorm;
        beforeSource = '机翻初稿';
        sourceKind = 'mt';
      }
    }
  }

  const start = Math.max(0, rowIndex - 2);
  const end = Math.min(doc.paras.length, rowIndex + 3);
  const context = doc.paras.slice(start, end).map((row, idx) => {
    const absIdx = start + idx;
    const spk = row.nameTr || row.name || '旁白';
    const rowOrig = row.isName ? row.name : row.content;
    const rowTr = row.isName ? (row.nameTr || row.name) : transValue(row);
    return `${absIdx === rowIndex ? '【当前段落】' : '【相邻段落】'} 第 ${absIdx + 1} 段 · ${spk}\n原：${rowOrig}\n译：${rowTr || '（未译）'}`;
  }).join('\n\n');

  const rowAnnotations = (p.pr?.annotations || []).map((a) => ({
    id: a.id || '',
    type: a.type || 'note',
    resolved: !!a.resolved,
    text: String(a.text || '').trim(),
  })).filter((a) => a.text);

  const fallbackProject = defaultProject || String(doc.name || '').replace(/\.[^.]+$/, '');
  const guessedType = preferredType || (sel && !before ? 'pattern' : 'case');

  return {
    type: guessedType,
    project: fallbackProject,
    route: '',
    character: String(p.nameTr || p.name || ''),
    location: `${doc.name || '当前文档'} · 第 ${rowIndex + 1} 段`,
    sourceDoc: doc.path || doc.name || '',
    sourceKind,
    original,
    before,
    after: preferredType === 'pattern' && dictMeaning ? String(dictMeaning).trim() : after,
    note: '',
    context,
    triggers: sel ? [sel] : [],
    antiPattern: '',
    antiPatternEnabled: false,
    tags: beforeSource === '机翻初稿' ? ['机翻腔'] : [],
    status: 'pending',
    rowAnnotations,
    beforeSource,
  };
}
