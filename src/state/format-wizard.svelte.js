// src/state/format-wizard.svelte.js — 离线格式规则档案管理与 3 步多样本标注向导状态

import { loadSettings, saveSettings } from '../core/settings.js';
import {
  normalizeFormat,
  migrateV1ToV2,
  parseImportedFormatRules,
  mergeImportedFormatRules,
  serializeFormatPack,
  validateFormatV2,
  parseFormatAny,
  FIELD_NAMES,
  FIELD_LABEL,
} from '../core/offline-formats.js';
import { platform } from '../platform/adapter.js';
import { inferLayout } from '../core/format-samples.js';
import {
  createEditorState,
  addLayout,
  removeLayout,
  setLayoutKind,
  setLayoutTitle,
  addSample,
  removeSample,
  setSampleText,
  addMark,
  removeMark,
  stateFromRule,
  buildRule,
} from '../core/format-editor-state.js';
import { documentsStore } from './documents.svelte.js';
import { recogDetect } from '../core/workers-client.js';
import { extractSampleLinesFromRaw } from './phase5-logic.js';
import { workspace } from './workspace.svelte.js';
import { projectFormatRulesPath, readProjectFormatRules } from './project.svelte.js';
import { toast } from './toast.svelte.js';

export { FIELD_NAMES, FIELD_LABEL };

export const formatWizardState = $state({
  loaded: false,
  rules: [], // 已保存的 v2 离线格式规则数组
  editingIndex: -1, // -1 表示新建，>=0 表示编辑已有规则
  step: 1, // 1: 准备样例 | 2: 框选标注 | 3: 生成预览与保存
  editor: createEditorState(),
  testText: '',
  previewResult: null, // { ok, rule, errors, parsedCount, unrecognizedCount, sampleParas }
});

/** 从 settings.json 加载已保存的离线格式规则 */
export async function loadOfflineFormatRules() {
  try {
    const s = await loadSettings();
    const raw = Array.isArray(s?.offlineFormats) ? s.offlineFormats : [];
    const normalized = [];
    for (const item of raw) {
      try {
        const norm = normalizeFormat(item);
        normalized.push(norm.version === 2 ? norm : migrateV1ToV2(norm));
      } catch (e) { /* 跳过损坏规则 */ }
    }
    formatWizardState.rules = normalized;
    formatWizardState.loaded = true;
    return normalized;
  } catch (e) {
    formatWizardState.rules = [];
    formatWizardState.loaded = true;
    return [];
  }
}

async function persistRules(rules) {
  const s = await loadSettings();
  const nextSettings = { ...s, offlineFormats: rules };
  const res = await saveSettings(nextSettings);
  if (res && res.ok === false) {
    throw res.error || new Error('写入 settings.json 失败');
  }
}

/** 开始新建一条格式规则（默认带 2 组样例以便直接归纳） */
export function startNewFormatRule() {
  let ed = createEditorState();
  const firstId = ed.layouts[0]?.id;
  if (firstId) ed = addSample(ed, firstId);
  formatWizardState.editingIndex = -1;
  formatWizardState.editor = ed;
  formatWizardState.step = 1;
  formatWizardState.previewResult = null;
}

/** 从已有规则进入编辑 */
export function editOfflineFormatRule(index) {
  const rule = formatWizardState.rules[index];
  if (!rule) return;
  formatWizardState.editingIndex = index;
  formatWizardState.editor = stateFromRule(rule);
  formatWizardState.step = 1;
  formatWizardState.previewResult = null;
}

/** 删除已保存的规则（持久化成功后再提交界面状态，杜绝假删除） */
export async function deleteOfflineFormatRule(index) {
  if (index < 0 || index >= formatWizardState.rules.length) return false;
  const next = formatWizardState.rules.filter((_, i) => i !== index);
  try {
    await persistRules(next);
    formatWizardState.rules = next;
    if (formatWizardState.editingIndex === index) {
      startNewFormatRule();
    } else if (formatWizardState.editingIndex > index) {
      formatWizardState.editingIndex -= 1;
    }
    toast.success('已删除离线格式规则');
    return true;
  } catch (e) {
    toast.error(e?.message || '删除格式规则失败');
    return false;
  }
}

/** 一键把当前已打开脚本的前几行导入测试文本与样例框 */
export function seedWizardFromActiveDoc() {
  const doc = documentsStore.active;
  if (!doc || !doc.rawText) {
    toast.info('当前没有已打开的脚本文本可供带入');
    return false;
  }
  const lines = extractSampleLinesFromRaw(doc.rawText, 12);
  formatWizardState.testText = doc.rawText.slice(0, 6000);
  if (!formatWizardState.editor.name) {
    formatWizardState.editor = {
      ...formatWizardState.editor,
      name: doc.name.replace(/\.[^.]+$/, '') + ' 格式',
    };
  }
  const firstLayout = formatWizardState.editor.layouts[0];
  if (firstLayout && lines.length >= 2) {
    let ed = formatWizardState.editor;
    while (ed.layouts[0].source.samples.length < 2) {
      ed = addSample(ed, firstLayout.id);
    }
    ed = setSampleText(ed, firstLayout.id, 'source', 0, lines[0] || '');
    ed = setSampleText(ed, firstLayout.id, 'target', 0, lines[1] || '');
    if (lines.length >= 4) {
      ed = setSampleText(ed, firstLayout.id, 'source', 1, lines[2] || '');
      ed = setSampleText(ed, firstLayout.id, 'target', 1, lines[3] || '');
    }
    formatWizardState.editor = ed;
  }
  toast.success('已从当前脚本带入样本与测试文本');
  return true;
}

export function setWizardMeta(patch) {
  formatWizardState.editor = {
    ...formatWizardState.editor,
    ...(typeof patch.name === 'string' ? { name: patch.name } : {}),
    ...(patch.pairing === 'id' || patch.pairing === 'order' ? { pairing: patch.pairing } : {}),
    ...(Array.isArray(patch.ignore) ? { ignore: patch.ignore } : {}),
    ...(typeof patch.allowSourceNameWriteback === 'boolean' ? { allowSourceNameWriteback: patch.allowSourceNameWriteback } : {}),
  };
}

export function wizardAddLayout(kind = 'dialogue') {
  let ed = addLayout(formatWizardState.editor, kind);
  const last = ed.layouts[ed.layouts.length - 1];
  if (last) ed = addSample(ed, last.id);
  formatWizardState.editor = ed;
}

export function wizardRemoveLayout(layoutId) {
  formatWizardState.editor = removeLayout(formatWizardState.editor, layoutId);
}

export function wizardSetLayoutKind(layoutId, kind) {
  formatWizardState.editor = setLayoutKind(formatWizardState.editor, layoutId, kind);
}

export function wizardSetLayoutTitle(layoutId, title) {
  formatWizardState.editor = setLayoutTitle(formatWizardState.editor, layoutId, title);
}

export function wizardAddSample(layoutId) {
  formatWizardState.editor = addSample(formatWizardState.editor, layoutId);
}

export function wizardRemoveSample(layoutId, index) {
  formatWizardState.editor = removeSample(formatWizardState.editor, layoutId, index);
}

export function wizardSetSampleText(layoutId, side, index, text) {
  formatWizardState.editor = setSampleText(formatWizardState.editor, layoutId, side, index, text);
}

export function wizardAddMark(layoutId, side, index, mark) {
  const res = addMark(formatWizardState.editor, layoutId, side, index, mark);
  if (!res.ok) {
    toast.warning(res.error || '无法添加标注');
    return false;
  }
  formatWizardState.editor = res.state;
  return true;
}

export function wizardRemoveMark(layoutId, side, index, field) {
  formatWizardState.editor = removeMark(formatWizardState.editor, layoutId, side, index, field);
}

function suggestDefaultRuleName(existingRules) {
  const used = new Set((existingRules || []).map((r) => String(r?.name || '').trim()));
  let n = (existingRules?.length || 0) + 1;
  while (used.has(`自定义格式 ${n}`)) n += 1;
  return `自定义格式 ${n}`;
}

/** 第 3 步：归纳并校验 v2 格式档案，并用测试文本实测解析效果（任一布局有错即阻断保存） */
export function runWizardBuildAndTest() {
  const built = buildRule(formatWizardState.editor, inferLayout);
  if (!built.ok || !built.rule || (Array.isArray(built.errors) && built.errors.length > 0)) {
    formatWizardState.previewResult = {
      ok: false,
      rule: null,
      errors: built.errors?.length ? built.errors : [{ layout: '', side: '', message: '未能归纳出有效规则' }],
      parsedCount: 0,
      unrecognizedCount: 0,
      sampleParas: [],
    };
    return formatWizardState.previewResult;
  }

  const candidateRule = {
    ...built.rule,
    name: String(built.rule.name || '').trim() || suggestDefaultRuleName(formatWizardState.rules),
  };

  let validated;
  try {
    validated = validateFormatV2(candidateRule);
  } catch (e) {
    formatWizardState.previewResult = {
      ok: false,
      rule: candidateRule,
      errors: [{ layout: '校验', side: '', message: e?.message || '规则校验失败' }],
      parsedCount: 0,
      unrecognizedCount: 0,
      sampleParas: [],
    };
    return formatWizardState.previewResult;
  }

  const probeText = formatWizardState.testText || documentsStore.active?.rawText || '';
  let parsedCount = 0;
  let unrecognizedCount = 0;
  let sampleParas = [];
  if (probeText.trim()) {
    try {
      const parsed = parseFormatAny(probeText, validated);
      parsedCount = Array.isArray(parsed.records) ? parsed.records.length : 0;
      unrecognizedCount = Array.isArray(parsed.unmatched) ? parsed.unmatched.length : 0;
      sampleParas = (parsed.records || []).slice(0, 6).map((ent) => ({
        id: ent.key || '',
        name: ent.source?.values?.name || '',
        source: ent.source?.values?.text || '',
        target: ent.target?.values?.text || '',
      }));
    } catch (e) { /* 留空预览 */ }
  }

  formatWizardState.previewResult = {
    ok: true,
    rule: validated,
    errors: [],
    parsedCount,
    unrecognizedCount,
    sampleParas,
  };
  return formatWizardState.previewResult;
}

/** 保存已通过校验的离线格式规则（落盘成功后再提交列表，杜绝假保存） */
export async function saveWizardFormatRule() {
  const res = runWizardBuildAndTest();
  if (!res.ok || !res.rule) {
    toast.warning('请先修正标注错误再保存格式规则');
    return false;
  }
  const rule = res.rule;
  const next = formatWizardState.rules.slice();
  if (formatWizardState.editingIndex >= 0 && formatWizardState.editingIndex < next.length) {
    next[formatWizardState.editingIndex] = rule;
  } else {
    next.push(rule);
  }
  try {
    await persistRules(next);
    formatWizardState.rules = next;
    toast.success(`已保存离线格式规则「${rule.name}」`);
    return true;
  } catch (e) {
    toast.error(e?.message || '保存格式规则失败');
    return false;
  }
}

export async function importOfflineFormatRulesFromText(rawText, { projectPath = '' } = {}) {
  try {
    const imported = parseImportedFormatRules(rawText.replace(/^\uFEFF/, ''));
    const project = projectPath ? await readProjectFormatRules(projectPath) : null;
    const existing = project?.rules ?? (formatWizardState.loaded ? formatWizardState.rules : await loadOfflineFormatRules());
    const { rules, addedCount, duplicateCount } = mergeImportedFormatRules(existing, imported.rules);
    const skippedCount = imported.skipped.length;
    if (addedCount && project) {
      if (projectPath !== projectFormatRulesPath()) throw new Error('当前项目已切换，请重新选择导入位置');
      if (project.skipped?.length) throw new Error('项目规则文件包含无效规则，请先修正项目规则文件');
      const { stat, meta, samples } = project;
      if (!stat || (stat.exists && !stat.hash)) throw new Error('无法确认项目规则文件状态');
      const opts = stat.exists ? { expectedHash: stat.hash, expectedSize: stat.size } : { createNew: true };
      const result = await platform.writeTextFile(projectPath, serializeFormatPack(rules, { meta, samples }), opts);
      if (result === false || result?.atomic === false) throw new Error('写入项目规则文件失败');
    } else if (addedCount) {
      await persistRules(rules);
      formatWizardState.rules = rules;
      editOfflineFormatRule(rules.length - 1);
    }
    toast.success(`已导入到${project ? '当前项目' : '全局'}：新增 ${addedCount} 条，跳过 ${duplicateCount} 条重复规则、${skippedCount} 条无效规则。`);
    return { ok: true, addedCount, duplicateCount, skippedCount, meta: imported.meta, samples: imported.samples };
  } catch (e) {
    toast.error(`导入规则失败：${e?.message || e}`);
    return { ok: false, error: e?.message || String(e) };
  }
}

export async function exportOfflineFormatPack(rules, { meta, includeSamples = false } = {}) {
  try {
    const rawText = documentsStore.active?.rawText;
    const samples = includeSamples && rawText
      ? Object.fromEntries(rules.flatMap((rule, index) => {
        const parsed = parseFormatAny(rawText, rule);
        if (parsed.errors.length || parsed.unmatched.length) return [];
        const lines = parsed.records.slice(0, 5).flatMap(({ source, target }) =>
          [source, target].map(hit => rawText.slice(hit.start, hit.end)));
        return [[String(index + 1), { ruleName: rule.name, lines }]];
      }))
      : undefined;
    const content = serializeFormatPack(rules, { meta, samples });
    const result = await platform.downloadTextWithDialog(content, 'format-pack.galweave.json');
    if (!result?.cancelled) toast.success(`已导出 ${rules.length} 条规则`);
    return !result?.cancelled;
  } catch (e) {
    toast.error(`导出规则包失败：${e?.message || e}`);
    return false;
  }
}

export function copyPresetToMyRules(preset, rawText = preset.sampleLines?.join('\n') || '') {
  const rule = normalizeFormat(preset);
  const draft = rule.version === 2 ? rule : migrateV1ToV2(rule);
  const names = formatWizardState.rules.map(rule => rule.name);
  let name = draft.name;
  for (let i = 2; names.includes(name); i++) {
    const suffix = ` (${i})`;
    name = draft.name.slice(0, 100 - suffix.length) + suffix;
  }
  formatWizardState.editingIndex = -1;
  formatWizardState.editor = stateFromRule({ ...draft, name });
  formatWizardState.step = 1;
  formatWizardState.previewResult = null;
  formatWizardState.testText = rawText;
  workspace.settingsSection = 'format';
  workspace.settingsOpen = true;
}

/** 导出指定离线格式规则为 JSON 文件 */
export async function exportOfflineFormatRule(index) {
  const rule = formatWizardState.rules[index];
  if (!rule) return false;
  try {
    const safeName = String(rule.name || 'offline-format')
      .trim()
      .replace(/[\\/:*?"<>|]+/g, '_')
      .replace(/^\.+/, '') || 'offline-format';
    const content = JSON.stringify(rule, null, 2);
    const filename = `${safeName}.galweave-format.json`;
    const res = await platform.downloadTextWithDialog(content, filename);
    if (!res?.cancelled) {
      toast.success(`已导出规则「${rule.name}」`);
      return true;
    }
    return false;
  } catch (e) {
    toast.error(`导出规则失败：${e?.message || e}`);
    return false;
  }
}

/** 唤醒只读格式识别（绝不开放无门禁原地写回，仅作标记统计预览） */
export async function detectFormatPreviewOnly(rawText, fileName = '') {
  const text = String(rawText || '');
  if (!text.trim()) return null;
  try {
    const profile = await recogDetect(text, fileName);
    return {
      openMark: profile?.marks?.open || '',
      closeMark: profile?.marks?.close || '',
      pairs: Number(profile?.marks?.pairs || profile?.formatProfile?.stats?.paired || 0),
      confidence: Number(profile?.marks?.confidence || 0),
      comments: Array.isArray(profile?.commentPrefixes) ? profile.commentPrefixes : [],
    };
  } catch (e) {
    return null;
  }
}

/** 从 RawSource 未规则化行携带脚本文本进入格式向导 */
export function openWizardWithRawSample(rawText = '', { newRule = false } = {}) {
  if (rawText) {
    if (newRule) startNewFormatRule();
    formatWizardState.testText = String(rawText);
    seedWizardFromActiveDoc();
  }
  workspace.settingsSection = 'format';
  workspace.settingsOpen = true;
}

/** 为指定离线规则追加忽略前缀并落盘 */
export async function addIgnorePrefixToOfflineRule(ruleName, prefix) {
  const cleanPrefix = String(prefix || '').trim();
  if (!ruleName || !cleanPrefix) return false;
  if (!formatWizardState.loaded) await loadOfflineFormatRules();
  const idx = formatWizardState.rules.findIndex((r) => String(r?.name || '').trim() === String(ruleName).trim());
  if (idx < 0) {
    toast.warning(`未在已保存规则中找到「${ruleName}」`);
    return false;
  }
  const target = formatWizardState.rules[idx];
  const existing = Array.isArray(target.ignore) ? target.ignore : [];
  if (existing.includes(cleanPrefix)) {
    toast.info(`忽略前缀「${cleanPrefix}」已存在`);
    return true;
  }
  const updated = { ...target, ignore: [...existing, cleanPrefix] };
  const next = formatWizardState.rules.slice();
  next[idx] = updated;
  await persistRules(next);
  formatWizardState.rules = next;
  if (formatWizardState.editingIndex === idx) {
    editOfflineFormatRule(idx);
  }
  toast.success(`已为「${ruleName}」添加忽略前缀「${cleanPrefix}」`);
  return true;
}
