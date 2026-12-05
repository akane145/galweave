import { BUILTIN_FORMATS, fragmentsFromTemplate, parseFormatAny, validateFormatV2 } from './offline-formats.js';

function freezeTree(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freezeTree);
    Object.freeze(value);
  }
  return value;
}

function numberedRule(name, source, target) {
  return {
    version: 2, name, pairing: 'id', ignore: [],
    sourcePatterns: [{ id: 'source', kind: 'narration', target: 'target', fragments: fragmentsFromTemplate(source) }],
    targetPatterns: [{ id: 'target', fragments: fragmentsFromTemplate(target) }],
  };
}

function preset(rule, presetId, description, sampleLines) {
  return { ...validateFormatV2(rule), presetId, title: rule.name, tool: '社区文本导出', description, sampleLines, presetVersion: 1 };
}

export const BUILTIN_FORMAT_PRESETS = freezeTree([
  preset(BUILTIN_FORMATS.find(rule => rule.version === 2), 'circles',
    '同编号的 ○ 原文与 ● 译文，可带独立的【角色】行。',
    ['【桜】', '○0001○「おはよう」', '●0001●「早上好」', '○0002○風が吹く。', '●0002●风吹了起来。']),
  preset(numberedRule('◇/◆ 编号双行', '◇{id}◇{text}', '◆{id}◆{text}'), 'diamonds',
    '使用空心菱形标记原文，实心菱形标记同编号的译文。',
    ['◇0001◇窓を開けた。', '◆0001◆我打开了窗。', '◇0002◇風が吹く。', '◆0002◆风吹了起来。']),
  preset(numberedRule('JP / CN 方括号编号', 'JP[{id}] {text}', 'CN[{id}] {text}'), 'jp-cn',
    '原文行和译文行用 JP / CN 标记，并在方括号中共享编号。',
    ['JP[1] 窓を開けた。', 'CN[1] 我打开了窗。', 'JP[2] 風が吹く。', 'CN[2] 风吹了起来。']),
  preset(numberedRule('注释原文 / CN 编号译文', '// JP[{id}] {text}', 'CN[{id}] {text}'), 'comment',
    '原文是带 JP 编号的注释行，译文带对应的 CN 编号。',
    ['// JP[1] 窓を開けた。', 'CN[1] 我打开了窗。', '// JP[2] 風が吹く。', 'CN[2] 风吹了起来。']),
]);

export const BUILTIN_PARSER_CATALOG = freezeTree([
  { title: '☆/★ 标准双行', description: '使用解析设置中的原文和译文标记。' },
  { title: 'D.C.4 镜像格式', description: '识别 #0x 地址头和一对带相同装饰编号的正文行。' },
  { title: '社区 JSON 台本', description: '自动识别受支持的单语或双语 JSON 结构。' },
  { title: 'Ren’Py 翻译文件（内置）', description: '自动识别 SDK 生成的 .rpy 对话和字符串翻译块。' },
]);

export const NEAR_FORMAT_COVERAGE = 0.8;
const SAMPLE_LIMIT = 2000;

export function summarizeFormatMatch(doc, lines = doc.text.split(/\r?\n/)) {
  const recognized = new Set();
  const ignore = Array.isArray(doc.rule?.ignore) ? doc.rule.ignore : [];
  for (const { source, target } of doc.records) {
    for (const hit of [source, target]) {
      const length = doc.text.slice(hit.start, hit.end).split('\n').length;
      for (let line = hit.line; line < hit.line + length; line++) recognized.add(line);
    }
  }
  let total = 0;
  let matched = 0;
  for (const [index, raw] of lines.entries()) {
    const line = raw.trimStart();
    if (!line) continue;
    if (recognized.has(index + 1)) {
      matched++;
      total++;
    } else if (!ignore.some(prefix => typeof prefix === 'string' && line.startsWith(prefix))) {
      total++;
    }
  }
  return {
    coverage: total ? matched / total : 0,
    recordCount: doc.records.length,
    errorCount: doc.errors.length,
    unmatchedCount: doc.unmatched.length,
    unmatchedSamples: doc.unmatched.slice(0, 5),
    previewRows: doc.records.slice(0, 5).map(({ source, target }) => ({
      source: source.values.text,
      target: target.values.text,
    })),
    writebackDisabled: !!(doc.errors.length || doc.unmatched.length || !doc.records.length),
  };
}

export function rankFormatCandidates(text, userRules = [], presets = BUILTIN_FORMAT_PRESETS) {
  const raw = String(text ?? '');
  let end = 0;
  let sampledLineCount = 0;
  while (end < raw.length && sampledLineCount < SAMPLE_LIMIT) {
    const newline = raw.indexOf('\n', end);
    end = newline < 0 ? raw.length : newline + 1;
    sampledLineCount++;
  }
  const partialScan = end < raw.length;
  const sampled = raw.slice(0, end);
  const rank = (rule, index, sourceKind) => {
    const doc = parseFormatAny(sampled, rule);
    const stats = summarizeFormatMatch(doc);
    return {
      id: sourceKind === 'preset' ? rule.presetId : `user:${index}`,
      name: rule?.name,
      sourceKind,
      rule: doc.rule,
      ...stats,
      writebackDisabled: partialScan || stats.writebackDisabled,
    };
  };
  const candidates = [
    ...userRules.map((rule, index) => rank(rule, index, 'user')),
    ...presets.map((rule, index) => rank(rule, index, 'preset')),
  ];
  const complete = c => c.recordCount > 0 && !c.errorCount && !c.unmatchedCount;
  candidates.sort((a, b) => Number(complete(b)) - Number(complete(a))
    || Number(b.sourceKind === 'user') - Number(a.sourceKind === 'user')
    || b.coverage - a.coverage || b.recordCount - a.recordCount);
  return { candidates, partialScan, sampledLineCount };
}
