import { tokenizeInline } from './universal-parser.js';

const pairs = new Map([['「', '」'], ['『', '』'], ['（', '）'], ['【', '】']]);
const closers = new Set(pairs.values());

export function detectOuterBrackets(origText, profile) {
  const text = String(origText ?? '').trim();
  const open = text[0];
  const close = pairs.get(open);
  if (!close || open === '【') return null;

  const tokens = tokenizeInline(text, profile);
  while (tokens.length && (tokens.at(-1).protected || !tokens.at(-1).value.trim())) tokens.pop();
  // Ignore bracket characters inside protected control tokens.
  const visible = tokens.map((token) => token.protected ? ' ' : token.value).join('').trimEnd();
  if (!visible.endsWith(close)) return null;

  const stack = [];
  for (let i = 0; i < visible.length; i++) {
    const ch = visible[i];
    if (pairs.has(ch)) stack.push(pairs.get(ch));
    else if (closers.has(ch)) {
      if (stack.pop() !== ch || (!stack.length && i !== visible.length - 1)) return null;
    }
  }
  return stack.length ? null : { open, close };
}

// A null result leaves the key to the textarea's native editing behavior.
export function applyBracketKey(value, selStart, selEnd, key) {
  const collapsed = selStart === selEnd;
  const next = value[selStart];
  const close = pairs.get(key);
  if (close && (!collapsed || !next || /\s/u.test(next) || closers.has(next))) {
    return {
      value: value.slice(0, selStart) + key + value.slice(selStart, selEnd) + close + value.slice(selEnd),
      selStart: selStart + 1,
      selEnd: selEnd + 1,
    };
  }
  if (collapsed && closers.has(key) && next === key) {
    return { value, selStart: selStart + 1, selEnd: selStart + 1 };
  }
  if (collapsed && key === 'Backspace' && closers.has(next) && pairs.get(value[selStart - 1]) === next) {
    return {
      value: value.slice(0, selStart - 1) + value.slice(selStart + 1),
      selStart: selStart - 1,
      selEnd: selStart - 1,
    };
  }
  return null;
}

export function isUntouchedSeed(value, pair) {
  return !!pair && value === pair.open + pair.close;
}
