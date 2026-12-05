// src/state/editor.svelte.js — 主编辑舞台运行时状态（查找命中、输入建议、跳行请求、术语/片段挂点）

import { closeDeliveryChecklist } from './workspace.svelte.js';

export const editorState = $state({
  // 本文件查找与替换
  findQuery: '',
  replaceQuery: '',
  findScope: 'all', // 'all' | 'orig' | 'trans' | 'name'
  matchCase: false,
  matches: [],
  matchIndex: -1,

  // 建议浮层是否展开（驱动底栏 Tab 提示在「下一行」与「采纳」之间联动）
  suggestOpen: false,

  // 跳行请求（序号递增 + 绑定目标文档 ID，仅消费一次，避免滚走或切文档重放）
  jumpSeq: 0,
  jumpDocId: '',
  jumpRowIndex: 0,
  jumpFocus: true,
  jumpCenter: true,

  // 当前文档可用的术语表与快捷片段（Phase 3 将由 glossary.store 实时同步）
  terms: {},
  names: {},
  snippets: {},

  // 角色专席纵向通读过滤（空串 = 全部）
  speakerFilter: '',
});

export function setSpeakerFilter(name = '') {
  editorState.speakerFilter = typeof name === 'string' ? name.trim() : '';
}

export function requestJumpToRow(rowIndex, opts = {}) {
  closeDeliveryChecklist();
  editorState.jumpDocId = typeof opts.docId === 'string' ? opts.docId : '';
  editorState.jumpRowIndex = Math.max(0, Math.floor(Number(rowIndex) || 0));
  editorState.jumpFocus = opts.focus !== false;
  editorState.jumpCenter = opts.center !== false;
  editorState.jumpSeq += 1;
}

let activeInsertHandler = null;

export function registerActiveInsertHandler(fn) {
  activeInsertHandler = typeof fn === 'function' ? fn : null;
  return () => {
    if (activeInsertHandler === fn) activeInsertHandler = null;
  };
}

export function insertTextIntoActiveRow(text, expectedDocId = null, expectedRowIndex = null, expectedGuard = null) {
  if (!text || typeof activeInsertHandler !== 'function') return false;
  return !!activeInsertHandler(String(text), expectedDocId, expectedRowIndex, expectedGuard);
}

export function clearFindState() {
  editorState.findQuery = '';
  editorState.matches = [];
  editorState.matchIndex = -1;
}
