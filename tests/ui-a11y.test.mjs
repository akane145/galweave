// tests/ui-a11y.test.mjs — Design System 无障碍、字阶与焦点契约门禁

import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';

async function read(rel) {
  return readFile(new URL(`../${rel}`, import.meta.url), 'utf8');
}

test('核心无障碍 Token、焦点环与 reduced-motion 契约完整', async () => {
  const tokens = await read('src/ui/styles/tokens.css');
  const base = await read('src/ui/styles/base.css');

  assert.match(tokens, /--hit-min:\s*40px;/, '必须保留 --hit-min: 40px 契约');
  assert.match(tokens, /--fg-on-primary:\s*#/, '必须声明 --fg-on-primary');
  assert.doesNotMatch(tokens, /!important/, 'tokens.css 严禁使用 !important');
  assert.doesNotMatch(tokens, /--fs-[a-z0-9-]+:\s*(?:10|11)px;/i, '全应用字阶严禁出现 10px/11px');

  assert.match(base, /outline:\s*2px solid var\(--focus-ring\)/, '必须保留全局 2px 焦点环');
  assert.match(base, /prefers-reduced-motion:\s*reduce/, '必须全局尊重 prefers-reduced-motion');
});

test('应用壳体与对话框具备 skip-link、aria-modal 与焦点循环', async () => {
  const app = await read('src/App.svelte');
  const dialog = await read('src/ui/primitives/Dialog.svelte');

  assert.match(app, /class="skip-link"/, '必须提供跳到译稿的 skip-link');
  assert.match(dialog, /aria-modal="true"/, 'Dialog 必须声明 aria-modal="true"');
  assert.match(dialog, /e\.key === 'Tab'/, 'Dialog 必须实现 Tab 焦点循环');
  assert.match(dialog, /e\.key === 'Escape'/, 'Dialog 必须支持 Esc 关闭');
});
