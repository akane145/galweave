// 编辑与校对导航的纯逻辑，不依赖 DOM。
import { tokenizeInline } from './universal-parser.js';
import { eventToShortcut, navigationShortcuts, normalizeShortcut, SUGGEST_SHORTCUT } from './keymap.js';

export function nextMissingControlToken(sourceText, transText, profile){
  const srcTokens = tokenizeInline(String(sourceText || ''), profile).filter(t => t.protected);
  if (!srcTokens.length) return null;
  const key = value => profile === 'renpy' ? value : value.toLowerCase();
  const have = new Map();
  for (const t of tokenizeInline(String(transText || ''), profile).filter(x => x.protected)) {
    const k = key(t.value);
    have.set(k, (have.get(k) || 0) + 1);
  }
  for (const t of srcTokens) {
    const k = key(t.value);
    const n = have.get(k) || 0;
    if (n > 0) have.set(k, n - 1);
    else return t.value;
  }
  return null;
}

/**
 * 基于词法 token 识别当前行可用的安全断行记号：
 * 1. 仅从 `tokenizeInline` 识别独立的 `role === 'line-break'` 控制符（不误取字体/指令内部文本）；
 * 2. 若原文无显式断行符且 `allowNewline` 为真（如 JSON 台本或允许跨行译文的离线档案），返回真实换行 `\n`；
 * 3. 若为单行脚本，尝试检查同文档是否唯一使用某一种独立断行符；否则返回 null，避免插入破坏单行往返的真实 `\n`。
 */
export function detectSuggestedBreakToken(para, opts = {}){
  // 离线格式档案在默认写回门禁下严格要求受保护控制符序列一致，禁止自动追加额外断行记号导致写回报错
  if (opts?.strictOfflineControls || para?.offlineKey !== undefined) return null;
  const srcBreak = tokenizeInline(String(para?.content || ''), opts.tokenProfile ?? para?.tokenProfile)
    .find((t) => t.protected && t.role === 'line-break');
  if (srcBreak) return srcBreak.value;
  if (opts?.allowNewline) return '\n';
  if (Array.isArray(opts?.docParas) && opts.docParas.length){
    const found = new Set();
    const limit = Math.min(opts.docParas.length, 200);
    for (let i = 0; i < limit; i++){
      const row = opts.docParas[i];
      if (!row?.content) continue;
      for (const tok of tokenizeInline(String(row.content), opts.tokenProfile ?? row.tokenProfile)){
        if (tok.protected && tok.role === 'line-break'){
          found.add(tok.value);
          if (found.size > 1) return null;
        }
      }
    }
    if (found.size === 1) return [...found][0];
  }
  return null;
}

export function editorKeyAction(e, suggestionsOpen = false, navScheme = 'enter'){
  if (e.defaultPrevented) return null;
  const chord = eventToShortcut(e);
  if (chord === 'shift+tab') return 'previous';
  if (chord === normalizeShortcut(SUGGEST_SHORTCUT)) return suggestionsOpen ? 'suggest' : 'next';
  if (chord === normalizeShortcut(navigationShortcuts(navScheme).next)) return 'next';
  return null;
}

export function selectionFor(saved, length){
  const clamp = n => Math.max(0, Math.min(length, Number.isFinite(n) ? n : length));
  const start = clamp(saved?.start);
  return { start, end: Math.max(start, clamp(saved?.end)), direction: ['forward','backward'].includes(saved?.direction) ? saved.direction : 'none' };
}

export const DIAGNOSTIC_CATEGORIES = ['missing', 'placeholder', 'ratio', 'term', 'name-conflict', 'token', 'punct', 'control', 'overflow', 'kana'];
export const ISSUE_CATEGORIES = ['all', ...DIAGNOSTIC_CATEGORIES, 'manual', 'annotation'];

// 诊断条目既可以是行号（旧形态，不带类别），也可以是 { i, kind }。
function diagnosticMap(diagnostics){
  const byKind = new Map();
  const add = (kind, i) => {
    if (!byKind.has(kind)) byKind.set(kind, new Set());
    byKind.get(kind).add(i);
  };
  for (const d of diagnostics){
    if (typeof d === 'number') add('', d);
    else if (d && Number.isInteger(d.i)) add(d.kind || '', d.i);
  }
  return byKind;
}

const hasOpenAnnotation = p => p.pr?.annotations?.some(a => !a.resolved) || false;

export function reviewQueue(paras, kind, diagnostics = [], category = 'all'){
  const byKind = diagnosticMap(diagnostics);
  const anyDiagnostic = new Set([...byKind.values()].flatMap(s => [...s]));
  const cat = ISSUE_CATEGORIES.includes(category) ? category : 'all';
  return paras.flatMap((p, i) => {
    const status = p.pr?.status || 'pending';
    const annotations = hasOpenAnnotation(p);
    let matches;
    if (kind === 'annotations') matches = annotations;
    else if (kind === 'issues'){
      matches = cat === 'all' ? anyDiagnostic.has(i) || status === 'issue' || annotations
        : cat === 'manual' ? status === 'issue'
        : cat === 'annotation' ? annotations
        : byKind.get(cat)?.has(i) || false;
    } else matches = status === 'pending';
    return matches ? [i] : [];
  });
}

// 各类别的行数（按行去重，与 reviewQueue 的长度口径一致）。
export function issueCategoryCounts(paras, diagnostics = []){
  const counts = {};
  for (const c of ISSUE_CATEGORIES) counts[c] = reviewQueue(paras, 'issues', diagnostics, c).length;
  return counts;
}

export function nextInQueue(queue, current, direction = 1){
  if (!queue.length) return -1;
  return direction < 0
    ? (queue.findLast(i => i < current) ?? queue[queue.length - 1])
    : (queue.find(i => i > current) ?? queue[0]);
}
