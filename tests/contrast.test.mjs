// tests/contrast.test.mjs — 三主题（夜读 / 昼笺 / 墨影）WCAG 2.x 对比度自动化门禁

import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const tokensPath = new URL('../src/ui/styles/tokens.css', import.meta.url);

function parseHex(hex) {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return null;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relLuminance([r, g, b]) {
  const chan = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * chan[0] + 0.7152 * chan[1] + 0.0722 * chan[2];
}

function contrastRatio(fgHex, bgHex) {
  const a = parseHex(fgHex);
  const b = parseHex(bgHex);
  assert.ok(a, `非法十六进制色值: ${fgHex}`);
  assert.ok(b, `非法十六进制色值: ${bgHex}`);
  const l1 = relLuminance(a);
  const l2 = relLuminance(b);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function extractBlock(css, marker) {
  const idx = css.indexOf(marker);
  assert.ok(idx >= 0, `未找到主题块: ${marker}`);
  const open = css.indexOf('{', idx);
  const close = css.indexOf('}', open);
  const body = css.slice(open + 1, close);
  const vars = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[m[1]] = m[2].trim();
  }
  return vars;
}

test('tokens.css 三个主题块全部满足 WCAG AA/AAA 对比度门禁', async () => {
  const css = await readFile(tokensPath, 'utf8');
  const themes = {
    dark: extractBlock(css, ':root[data-theme="dark"]'),
    light: extractBlock(css, ':root[data-theme="light"]'),
    bw: extractBlock(css, ':root[data-theme="bw"]'),
  };

  for (const [name, t] of Object.entries(themes)) {
    // 主文字与译文在画布和面板上达标 AAA (>= 7.0)
    for (const fg of ['--ink-hi', '--ink', '--ink-trans']) {
      for (const bg of ['--surface-canvas', '--surface-panel']) {
        const ratio = contrastRatio(t[fg], t[bg]);
        assert.ok(
          ratio >= 7.0,
          `[${name}] ${fg}(${t[fg]}) on ${bg}(${t[bg]}) 对比度 ${ratio.toFixed(2)} < 7.0`,
        );
      }
    }

    // 次级文字、原文、说话人在基面和面板上达标 AA (>= 4.5)
    for (const fg of ['--ink-mid', '--ink-orig', '--ink-speaker']) {
      for (const bg of ['--surface-base', '--surface-panel']) {
        const ratio = contrastRatio(t[fg], t[bg]);
        assert.ok(
          ratio >= 4.5,
          `[${name}] ${fg}(${t[fg]}) on ${bg}(${t[bg]}) 对比度 ${ratio.toFixed(2)} < 4.5`,
        );
      }
    }

    // 弱说明文字在面板表面达标 AA (>= 4.5)
    const dimRatio = contrastRatio(t['--ink-dim'], t['--surface-panel']);
    assert.ok(
      dimRatio >= 4.5,
      `[${name}] --ink-dim(${t['--ink-dim']}) on --surface-panel(${t['--surface-panel']}) 对比度 ${dimRatio.toFixed(2)} < 4.5`,
    );

    // 强调色与状态反色前景配对达标 AA (>= 4.5)
    const pairs = [
      ['--fg-on-primary', '--accent-fill'],
      ['--fg-on-danger', '--st-issue'],
      ['--fg-on-warning', '--st-pending'],
      ['--fg-on-approved', '--st-approved'],
    ];
    for (const [fg, bg] of pairs) {
      const ratio = contrastRatio(t[fg], t[bg]);
      assert.ok(
        ratio >= 4.5,
        `[${name}] ${fg}(${t[fg]}) on ${bg}(${t[bg]}) 对比度 ${ratio.toFixed(2)} < 4.5`,
      );
    }
  }
});
