// Command chords and editor navigation shared by dispatch, settings, and shortcut hints.
export const SCOPES = ['global', 'row', 'name', 'annotation'];
export const KEYMAP_JSON_LIMIT = 64 * 1024;
export const SUGGEST_SHORTCUT = 'Tab';
const WORKSPACE_MODE_COMMANDS = new Set(['mode.translate', 'mode.review', 'mode.deliver']);
const MODIFIERS = {
  ctrl: 'ctrl', control: 'ctrl', cmd: 'ctrl', meta: 'ctrl', mod: 'ctrl',
  alt: 'alt', option: 'alt', shift: 'shift',
};
const NAMED_KEYS = Object.fromEntries([
  'Enter', 'Escape', 'Tab', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Plus',
].map((key) => [key.toLowerCase(), key]));
const CLIPBOARD = new Set(['ctrl+c', 'ctrl+v', 'ctrl+x', 'ctrl+a']);
const EDITOR_NAV_KEYS = new Set(['enter', 'shift+enter', 'ctrl+enter', 'tab', 'shift+tab']);
const CODE_KEYS = {
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
  Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
};

export function defaultKeymap() {
  return { version: 1, overrides: {}, navScheme: 'enter' };
}

export function navigationShortcuts(scheme) {
  return scheme === 'ctrl-enter'
    ? { next: 'Ctrl+Enter', newline: 'Enter' }
    : { next: 'Enter', newline: 'Shift+Enter' };
}

function isPrintable(key) {
  return key === 'space' || key === 'plus' || /^[^\p{Cc}\p{Cf}\p{Z}]$/u.test(key);
}

export function isPlainTextShortcut(chord) {
  const parts = chord.split('+');
  return !parts.includes('ctrl') && !parts.includes('alt') && isPrintable(parts.at(-1));
}

export function normalizeShortcut(chord) {
  if (typeof chord !== 'string' || chord.length > 64) return '';
  const parts = chord.trim().toLowerCase().split('+').map((part) => part.trim());
  const key = parts.pop();
  if (!key || Object.hasOwn(MODIFIERS, key)) return '';
  if (parts.some((part) => !Object.hasOwn(MODIFIERS, part))) return '';
  if (!isPrintable(key) && !Object.hasOwn(NAMED_KEYS, key) && !/^f(?:[1-9]|1[0-2])$/.test(key)) return '';
  const mods = new Set(parts.map((part) => MODIFIERS[part]));
  if (mods.size !== parts.length) return '';
  return [...['ctrl', 'alt', 'shift'].filter((mod) => mods.has(mod)), key].join('+');
}

export function formatShortcut(chord) {
  const normalized = normalizeShortcut(chord);
  if (!normalized) return '';
  return normalized.split('+').map((part) =>
    (Object.hasOwn(NAMED_KEYS, part) ? NAMED_KEYS[part] : null) || { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift' }[part] || part.toUpperCase(),
  ).join('+');
}

export function eventToShortcut(event) {
  if (!event || event.isComposing || event.keyCode === 229 || event.key === 'Process' ||
    event.getModifierState?.('AltGraph')) return '';
  let key = event.key;
  // Option changes printable key values on macOS, including turning some into dead keys.
  if (event.altKey && !/^[\x20-\x7e]$/.test(key) && !Object.hasOwn(NAMED_KEYS, key?.toLowerCase())) {
    const code = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(event.code);
    key = code?.[1] || code?.[2] || (Object.hasOwn(CODE_KEYS, event.code) ? CODE_KEYS[event.code] : key);
  }
  if (key === ' ') key = 'space';
  if (key === '+') key = 'plus';
  return normalizeShortcut([
    event.ctrlKey || event.metaKey ? 'ctrl' : '',
    event.altKey ? 'alt' : '',
    event.shiftKey ? 'shift' : '',
    key,
  ].filter(Boolean).join('+'));
}

function isRecord(value) {
  return !!value && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function validateShape(config) {
  if (!isRecord(config) || config.version !== 1 || !['enter', 'ctrl-enter'].includes(config.navScheme) ||
    !isRecord(config.overrides)) throw new Error('快捷键配置格式或版本无效');

  const entries = Object.entries(config.overrides);
  if (entries.length > 512) throw new Error('快捷键配置包含过多命令');
  const overrides = Object.fromEntries(entries.map(([id, chords]) => {
    if (!/^[\w.-]{1,100}$/.test(id) || ['__proto__', 'constructor', 'prototype'].includes(id) ||
      !Array.isArray(chords) || chords.length > 16) throw new Error('快捷键绑定格式无效');
    const normalized = Array.from(chords, normalizeShortcut);
    if (normalized.includes('')) throw new Error(`命令 ${id} 的组合键格式无效`);
    return [id, [...new Set(normalized)]];
  }));
  return { version: 1, overrides, navScheme: config.navScheme };
}

export function normalizeKeymapConfig(config) {
  try { return validateShape(config); } catch {
    return defaultKeymap();
  }
}

export function resolveKeymap(definitions, config = defaultKeymap()) {
  const tables = Object.fromEntries(SCOPES.map((scope) => [scope, new Map()]));
  const bindings = new Map();
  const errors = [];
  const warnings = [];
  const commands = new Map(Array.from(definitions, (cmd) => [cmd.id, cmd]));
  try { config = validateShape(config); } catch (error) {
    errors.push({ type: 'invalid', message: error.message });
    config = defaultKeymap();
  }
  for (const id of Object.keys(config.overrides)) {
    if (!commands.has(id)) errors.push({ type: 'unknown', message: `未知命令 ${id}`, commandIds: [id] });
  }
  const globalOverrides = new Set(Object.entries(config.overrides).flatMap(([id, chords]) => (
    commands.has(id) && (commands.get(id).scope || 'global') === 'global' ? chords : []
  )));
  for (const [id, cmd] of commands) {
    const scope = cmd.scope || 'global';
    const table = tables[scope];
    if (!SCOPES.includes(scope)) throw new Error(`Invalid command scope: ${scope}`);
    const hasOverride = Object.hasOwn(config.overrides, id);
    const isModeCommand = WORKSPACE_MODE_COMMANDS.has(id);
    const shortcuts = hasOverride
      ? config.overrides[id]
      : cmd.shortcuts ?? (cmd.shortcut ? [cmd.shortcut] : []);
    // New workspace defaults yield to customized global bindings from existing installations.
    const chords = [...new Set(shortcuts.map(normalizeShortcut).filter((chord) => (
      chord && (hasOverride || !isModeCommand || !globalOverrides.has(chord))
    )))];
    bindings.set(id, chords);
    for (const chord of chords) {
      const label = formatShortcut(chord);
      if (isModeCommand && chord === 'escape') {
        errors.push({ type: 'reserved', scope, chord, commandIds: [id], message: 'Escape 已保留用于退出禅意模式' });
        continue;
      }
      if (CLIPBOARD.has(chord) || (scope !== 'global' && isPlainTextShortcut(chord)) ||
        ((scope === 'row' || scope === 'name') && EDITOR_NAV_KEYS.has(chord))) {
        errors.push({ type: 'reserved', scope, chord, commandIds: [id], message: `${label} 已保留用于文本编辑或行间导航` });
        continue;
      }
      const owner = table.get(chord);
      if (owner) {
        errors.push({ type: 'conflict', scope, chord, commandIds: [owner, id], message: `${label} 在同一作用域内重复绑定` });
      } else {
        table.set(chord, id);
      }
    }
  }
  for (const scope of SCOPES.slice(1)) {
    for (const [chord, id] of tables[scope]) {
      const globalId = tables.global.get(chord);
      if (globalId) warnings.push({ type: 'shadow', scope, chord, commandIds: [id, globalId] });
    }
  }
  for (const chord of ['tab', 'shift+tab', 'enter', 'shift+enter', 'ctrl+enter']) {
    const id = tables.global.get(chord);
    if (id && (chord !== 'ctrl+enter' || config.navScheme === 'ctrl-enter')) {
      warnings.push({ type: 'navigation', scope: 'row', chord, commandIds: [id] });
    }
  }
  return {
    config, tables, bindings, errors, warnings,
    shortcutLabel: (id) => (bindings.get(id) || []).map(formatShortcut).join(' / '),
  };
}

function checkedKeymap(config, definitions) {
  const result = resolveKeymap(definitions, config);
  if (result.errors.length) throw new Error(result.errors[0].message);
  return result.config;
}

export function importKeymap(json, definitions) {
  if (typeof json !== 'string' || json.length > KEYMAP_JSON_LIMIT) throw new Error('快捷键配置文件过大或不可读取');
  return checkedKeymap(JSON.parse(json), definitions);
}

export function exportKeymap(config, definitions) {
  return JSON.stringify(checkedKeymap(config, definitions), null, 2) + '\n';
}
