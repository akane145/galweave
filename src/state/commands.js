// src/state/commands.js — 声明式全局命令注册中心（零 DOM 依赖，可 node --test 单测）
//
// 取代旧版 palette.js 通过 document.getElementById(id).click() 触发命令的脆弱耦合：
// 顶栏按钮、右键菜单、快捷键监听、全局命令面板（Ctrl+K / Ctrl+Shift+P）共用唯一命令源。
// 无机翻构建（noMt: true）自动过滤所有 noMtHidden 命令，避免界面与快捷键残留。

import { defaultKeymap, eventToShortcut, formatShortcut, isPlainTextShortcut, normalizeShortcut, resolveKeymap } from '../core/keymap.js';

export { eventToShortcut, normalizeShortcut };

export function normalizeQuery(s) {
  return String(s ?? '').toLowerCase().replace(/\s+/g, '');
}

/** 子序列模糊打分（连续命中与词首命中加权），不匹配返回 -1 */
export function fuzzyScore(query, text) {
  const q = normalizeQuery(query);
  const t = normalizeQuery(text);
  if (!q) return 0;
  if (!t) return -1;

  let qi = 0;
  let score = 0;
  let streak = 0;
  for (let i = 0; i < t.length && qi < q.length; i++) {
    if (t[i] === q[qi]) {
      score += 1 + streak * 2;
      if (i === 0 || /[\s/・、，。（(:\-]/.test(t[i - 1])) score += 3;
      streak++;
      qi++;
    } else {
      streak = 0;
    }
  }
  return qi === q.length ? score : -1;
}

/**
 * 创建命令注册中心。
 * @param {{ noMt?: boolean }} [opts]
 */
export function createCommandRegistry(opts = {}) {
  const noMt = !!opts.noMt;
  /** @type {Map<string, object>} */
  const map = new Map();
  /** @type {string[]} */
  const order = [];
  const defaults = defaultKeymap();
  let lastConfig;
  let active;

  function activeKeymap() {
    const config = opts.getKeymap?.() ?? defaults;
    if (config !== lastConfig) {
      const resolved = resolveKeymap(map.values(), config);
      const committed = opts.getCommittedKeymap?.() ?? defaults;
      active = resolved.errors.length ? resolveKeymap(map.values(), committed) : resolved;
      if (active.errors.length) active = resolveKeymap(map.values(), defaults);
      lastConfig = config;
    }
    return active;
  }

  function isVisible(cmd, ctx) {
    if (!cmd) return false;
    if (noMt && cmd.noMtHidden) return false;
    if (typeof cmd.visible === 'function' && !cmd.visible(ctx)) return false;
    return true;
  }

  function isEnabled(cmd, ctx) {
    if (!isVisible(cmd, ctx)) return false;
    if (typeof cmd.when === 'function') return !!cmd.when(ctx);
    return true;
  }

  return {
    register(cmd) {
      if (!cmd || !cmd.id || !cmd.title) {
        throw new Error('命令必须包含 id 与 title');
      }
      const shortcuts = Array.isArray(cmd.shortcuts)
        ? cmd.shortcuts
        : cmd.shortcut
          ? [cmd.shortcut]
          : [];
      const entry = {
        ...cmd,
        group: cmd.group || '通用',
        scope: cmd.scope || 'global',
        shortcuts,
        normalizedShortcuts: shortcuts.map(normalizeShortcut).filter(Boolean),
        keywords: Array.isArray(cmd.keywords) ? cmd.keywords : [],
      };
      if (!map.has(entry.id)) order.push(entry.id);
      map.set(entry.id, entry);
      lastConfig = undefined;
      return entry;
    },

    registerMany(list) {
      for (const cmd of list || []) this.register(cmd);
    },

    get(id) {
      return map.get(id) || null;
    },

    definitions() {
      return [...map.values()];
    },

    resolveKeymap(config) {
      return resolveKeymap(map.values(), config);
    },

    shortcutLabel(id) {
      return noMt && map.get(id)?.noMtHidden ? '' : activeKeymap().shortcutLabel(id);
    },

    list(ctx = {}) {
      const keymap = activeKeymap();
      const out = [];
      for (const id of order) {
        const cmd = map.get(id);
        if (!isVisible(cmd, ctx)) continue;
        out.push({
          ...cmd,
          shortcuts: (keymap.bindings.get(id) || []).map(formatShortcut),
          enabled: (cmd.scope === 'global' || cmd.scope === ctx.scope) && isEnabled(cmd, ctx),
        });
      }
      return out;
    },

    search(query, ctx = {}) {
      const items = this.list(ctx);
      const q = normalizeQuery(query);
      const scored = [];
      items.forEach((cmd, idx) => {
        let best = 0;
        if (q) {
          const haystacks = [cmd.title, cmd.group, ...cmd.keywords, ...cmd.shortcuts];
          best = Math.max(...haystacks.map((text) => fuzzyScore(q, text)));
          if (best < 0) return;
        }
        const modeBoost = cmd.modes?.includes(ctx.mode) ? 2 : 0;
        scored.push({ ...cmd, _i: idx, score: best + modeBoost });
      });
      scored.sort((a, b) => b.score - a.score || a._i - b._i);
      return scored;
    },

    execute(id, ctx = {}) {
      const cmd = map.get(id);
      if (!isEnabled(cmd, ctx) || (cmd.scope !== 'global' && cmd.scope !== ctx.scope)) return { ok: false, reason: cmd ? 'disabled' : 'not_found' };
      if (typeof cmd.run !== 'function') return { ok: false, reason: 'no_handler' };
      const value = cmd.run(ctx);
      return { ok: true, value };
    },

    /** 查找与 KeyboardEvent 匹配的可用命令（已处理事件、连按重复、IME 组合态或未授权模态跳过） */
    matchEvent(event, ctx = {}) {
      if (!event || event.defaultPrevented) return null;
      const chord = eventToShortcut(event);
      const scope = ctx.scope || 'global';
      const { tables } = activeKeymap();
      if (!chord || !Object.hasOwn(tables, scope) ||
        (scope === 'global' && ctx.editableTarget && isPlainTextShortcut(chord))) return null;
      const id = tables[scope].get(chord);
      const cmd = map.get(id);
      if (!isEnabled(cmd, ctx) || (ctx.modalOpen && !cmd.allowInModal) || (event.repeat && !cmd.repeatable)) return null;
      return cmd;
    },
  };
}
