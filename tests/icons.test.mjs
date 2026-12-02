// tests/icons.test.mjs — 校验所有组件引用的 Lucide 图标均已在 icons.js 注册

import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasIcon, ICON_PATHS } from '../src/ui/primitives/icons.js';

async function collectSvelte(dir) {
  const out = [];
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const url = new URL(ent.name + (ent.isDirectory() ? '/' : ''), dir);
    if (ent.isDirectory()) out.push(...(await collectSvelte(url)));
    else if (ent.name.endsWith('.svelte')) out.push(url);
  }
  return out;
}

test('所有 Svelte 组件中静态引用的 Icon name 均存在且非空', async () => {
  assert.ok(Object.keys(ICON_PATHS).length >= 25, '核心图标集已注册');
  const files = await collectSvelte(new URL('../src/', import.meta.url));
  const missing = [];

  for (const url of files) {
    const code = await readFile(url, 'utf8');
    for (const m of code.matchAll(/<Icon\s+[^>]*name="([a-z0-9-]+)"/g)) {
      if (!hasIcon(m[1])) {
        missing.push(`${url.pathname.split('/src/')[1]}: ${m[1]}`);
      }
    }
    for (const m of code.matchAll(/icon:\s*'([a-z0-9-]+)'/g)) {
      if (!hasIcon(m[1])) {
        missing.push(`${url.pathname.split('/src/')[1]}: ${m[1]}`);
      }
    }
  }

  assert.deepEqual(missing, [], `存在未注册图标: ${missing.join(', ')}`);
});
