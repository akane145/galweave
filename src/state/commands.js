// src/state/commands.js — 声明式全局命令注册中心（零 DOM 依赖，可 node --test 单测）
//
// 取代旧版 palette.js 通过 document.getElementById(id).click() 触发命令的脆弱耦合：
// 顶栏按钮、右键菜单、快捷键监听、全局命令面板（Ctrl+K / Ctrl+Shift+P）共用唯一命令源。
// 无机翻构建（noMt: true）自动过滤所有 noMtHidden 命令，避免界面与快捷键残留。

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

/** 将快捷键字符串标准化为 canonical chord，例如 "Ctrl+Shift+P" -> "ctrl+shift+p" */
export function normalizeShortcut(chord) {
  if (!chord) return '';
  const parts = String(chord)
    .split('+')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (!parts.length) return '';
  const mods = new Set();
  let key = '';
  for (const p of parts) {
    if (p === 'ctrl' || p === 'control' || p === 'cmd' || p === 'meta' || p === 'mod') mods.add('ctrl');
    else if (p === 'alt' || p === 'option') mods.add('alt');
    else if (p === 'shift') mods.add('shift');
    else key = p;
  }
  const ordered = [];
  if (mods.has('ctrl')) ordered.push('ctrl');
  if (mods.has('alt')) ordered.push('alt');
  if (mods.has('shift')) ordered.push('shift');
  if (key) ordered.push(key);
  return ordered.join('+');
}

/** 从 KeyboardEvent 提取标准化组合键（IME 组合期返回空串） */
export function eventToShortcut(e) {
  if (!e || e.isComposing || e.keyCode === 229) return '';
  const rawKey = String(e.key || '').toLowerCase();
  if (!rawKey || ['control', 'shift', 'alt', 'meta'].includes(rawKey)) return '';
  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push('ctrl');
  if (e.altKey) parts.push('alt');
  if (e.shiftKey) parts.push('shift');
  parts.push(rawKey === ' ' ? 'space' : rawKey);
  return parts.join('+');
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
        shortcuts,
        normalizedShortcuts: shortcuts.map(normalizeShortcut).filter(Boolean),
        keywords: Array.isArray(cmd.keywords) ? cmd.keywords : [],
      };
      if (!map.has(entry.id)) order.push(entry.id);
      map.set(entry.id, entry);
      return entry;
    },

    registerMany(list) {
      for (const cmd of list || []) this.register(cmd);
    },

    get(id) {
      return map.get(id) || null;
    },

    list(ctx = {}) {
      const out = [];
      for (const id of order) {
        const cmd = map.get(id);
        if (!isVisible(cmd, ctx)) continue;
        out.push({
          ...cmd,
          enabled: isEnabled(cmd, ctx),
        });
      }
      return out;
    },

    search(query, ctx = {}) {
      const items = this.list(ctx);
      const q = normalizeQuery(query);
      if (!q) return items.map((c, idx) => ({ ...c, _i: idx, score: 0 }));

      const scored = [];
      items.forEach((cmd, idx) => {
        const haystacks = [cmd.title, cmd.group, ...cmd.keywords];
        let best = -1;
        for (const h of haystacks) {
          const s = fuzzyScore(q, h);
          if (s > best) best = s;
        }
        if (best >= 0) scored.push({ ...cmd, _i: idx, score: best });
      });
      scored.sort((a, b) => b.score - a.score || a._i - b._i);
      return scored;
    },

    execute(id, ctx = {}) {
      const cmd = map.get(id);
      if (!isEnabled(cmd, ctx)) return { ok: false, reason: cmd ? 'disabled' : 'not_found' };
      if (typeof cmd.run !== 'function') return { ok: false, reason: 'no_handler' };
      const value = cmd.run(ctx);
      return { ok: true, value };
    },

    /** 查找与 KeyboardEvent 匹配的可用命令（已处理事件、连按重复、IME 组合态或未授权模态跳过） */
    matchEvent(event, ctx = {}) {
      if (!event || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 || event.getModifierState?.('AltGraph')) return null;
      const chord = eventToShortcut(event);
      if (!chord) return null;
      const modalOpen = !!ctx.modalOpen;
      for (const id of order) {
        const cmd = map.get(id);
        if (!isEnabled(cmd, ctx)) continue;
        if (modalOpen && !cmd.allowInModal) continue;
        if (cmd.normalizedShortcuts.includes(chord)) return cmd;
      }
      return null;
    },
  };
}
