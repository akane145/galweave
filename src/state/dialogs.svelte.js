// src/state/dialogs.svelte.js — 全局系统决策对话框状态（Confirm / Choice / Encoding / Export）
//
// 安全契约：
//   - choiceDialog 严格按选项数组顺序渲染，且 choices[0] 永远获得初始焦点
//     （保障 fileguard.conflictChoices() 的 SAVE_AS 永远第一并获默认焦点）；
//   - confirmDialog 危险操作默认焦点落在「取消」上。

export const dialogState = $state({
  mode: null, // 'confirm' | 'choice' | 'encoding' | 'export' | null
  title: '',
  message: '',
  confirmLabel: '确认',
  cancelLabel: '取消',
  danger: false,
  choices: [],
  resolver: null,
});

const pendingQueue = [];

function showItem(item) {
  dialogState.mode = item.mode;
  dialogState.title = item.title || '';
  dialogState.message = item.message || '';
  dialogState.confirmLabel = item.confirmLabel || '确认';
  dialogState.cancelLabel = item.cancelLabel || '取消';
  dialogState.danger = !!item.danger;
  dialogState.choices = item.choices || [];
  dialogState.resolver = item.resolver || null;
}

function pumpQueue() {
  if (dialogState.mode !== null) return;
  const next = pendingQueue.shift();
  if (next) showItem(next);
}

function enqueueDialog(item) {
  if (dialogState.mode === null) {
    showItem(item);
  } else {
    pendingQueue.push(item);
  }
}

function settle(result) {
  const fn = dialogState.resolver;
  dialogState.mode = null;
  dialogState.title = '';
  dialogState.message = '';
  dialogState.choices = [];
  dialogState.resolver = null;
  fn?.(result);
  pumpQueue();
}

export function confirmDialog(opts = {}) {
  return new Promise((resolve) => {
    enqueueDialog({
      mode: 'confirm',
      title: opts.title || '请确认',
      message: opts.message || '',
      confirmLabel: opts.confirmLabel || '确认',
      cancelLabel: opts.cancelLabel || '取消',
      danger: !!opts.danger,
      choices: [],
      resolver: resolve,
    });
  });
}

export function choiceDialog(opts = {}) {
  const validChoices = (Array.isArray(opts.choices) ? opts.choices : []).filter(
    (c) => c && typeof c.id === 'string' && c.id.length > 0,
  );
  return new Promise((resolve) => {
    enqueueDialog({
      mode: 'choice',
      title: opts.title || '请选择处理方式',
      message: opts.message || '',
      choices: validChoices,
      resolver: resolve,
    });
  });
}

export function openEncodingDialog() {
  enqueueDialog({
    mode: 'encoding',
    title: '编码与重新解码',
    message: '',
    choices: [],
    resolver: null,
  });
}

export function openExportDialog() {
  enqueueDialog({
    mode: 'export',
    title: '导出译文',
    message: '',
    choices: [],
    resolver: null,
  });
}

export function resolveDialog(value) {
  settle(value);
}

export function closeDialog() {
  if (dialogState.mode === 'confirm') settle(false);
  else settle(null);
}

export function isAnySystemDialogOpen() {
  return dialogState.mode !== null;
}
