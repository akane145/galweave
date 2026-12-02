// src/state/contextmenu.svelte.js — 全局上下文菜单状态

export const contextMenuState = $state({
  open: false,
  x: 0,
  y: 0,
  items: [],
  onSelect: null,
});

export function openContextMenu({ x, y, items, onSelect }) {
  contextMenuState.open = true;
  contextMenuState.x = Math.max(8, x || 0);
  contextMenuState.y = Math.max(8, y || 0);
  contextMenuState.items = Array.isArray(items) ? items : [];
  contextMenuState.onSelect = onSelect || null;
}

export function closeContextMenu() {
  contextMenuState.open = false;
  contextMenuState.items = [];
  contextMenuState.onSelect = null;
}
