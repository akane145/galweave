// src/state/toast.svelte.js — 非阻塞底部通知队列状态

let seq = 1;

export const toastState = $state({
  items: [],
});

export function pushToast(message, opts = {}) {
  const id = `toast-${seq++}`;
  const kind = opts.kind || 'info'; // 'info' | 'success' | 'warning' | 'error'
  const duration = Number.isFinite(opts.duration)
    ? opts.duration
    : kind === 'error'
      ? 6000
      : 2800;

  toastState.items = [...toastState.items.slice(-3), { id, message: String(message || ''), kind }];

  if (duration > 0 && typeof setTimeout === 'function') {
    setTimeout(() => dismissToast(id), duration);
  }
  return id;
}

export function dismissToast(id) {
  toastState.items = toastState.items.filter((t) => t.id !== id);
}

export const toast = {
  info: (msg, opts) => pushToast(msg, { ...opts, kind: 'info' }),
  success: (msg, opts) => pushToast(msg, { ...opts, kind: 'success' }),
  warning: (msg, opts) => pushToast(msg, { ...opts, kind: 'warning' }),
  error: (msg, opts) => pushToast(msg, { ...opts, kind: 'error' }),
};
